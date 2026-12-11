/**
 * Synthetic crash-window tests for a transactional outbox.
 *
 * This models only the protocol: state mutation and outbox enqueue commit
 * together; delivery is retried with a stable idempotency key; acknowledgement
 * removes the pending entry in a later durable commit. It is not production code.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

type Effect = { id: string; payload: string };
type Snapshot = {
  revision: number;
  balance: number;
  pending: Effect[];
};

class DurableOutboxModel {
  private durable = new Map<number, Snapshot>();
  private pointer = 0;
  private nextRevision = 0;
  readonly receiverAccepted = new Set<string>();
  readonly receiverPayloads: string[] = [];
  failAckCommit = false;

  constructor() {
    this.durable.set(0, { revision: 0, balance: 10, pending: [] });
  }

  get state(): Snapshot {
    return structuredClone(this.durable.get(this.pointer)!);
  }

  commitMutation(balanceDelta: number, effectPayload: string): void {
    const current = this.state;
    const revision = ++this.nextRevision;
    const candidate: Snapshot = {
      revision,
      balance: current.balance + balanceDelta,
      pending: [
        ...current.pending,
        { id: `effect-${revision}`, payload: effectPayload },
      ],
    };
    // The snapshot and outbox entry are one durable generation. The pointer
    // is advanced only after the complete candidate is stored.
    this.durable.set(revision, structuredClone(candidate));
    this.pointer = revision;
  }

  deliverPending(options: { failAckAfterAccept?: boolean } = {}): void {
    const pending = this.state.pending[0];
    if (!pending) return;

    // Receiver-side idempotency is essential for the ambiguous-ack window.
    if (!this.receiverAccepted.has(pending.id)) {
      this.receiverAccepted.add(pending.id);
      this.receiverPayloads.push(pending.payload);
    }

    if (options.failAckAfterAccept || this.failAckCommit) {
      throw new Error('ack-commit-failed');
    }

    const current = this.state;
    const revision = ++this.nextRevision;
    const candidate: Snapshot = {
      ...current,
      revision,
      pending: current.pending.filter((item) => item.id !== pending.id),
    };
    this.durable.set(revision, structuredClone(candidate));
    this.pointer = revision;
  }

  crashAndRestart(): void {
    // The durable pointer and generations survive; process memory does not.
    const committed = this.durable.get(this.pointer);
    if (!committed) throw new Error('outbox-recovery-unavailable');
    this.nextRevision = Math.max(this.nextRevision, committed.revision);
  }
}

test('mutation and outbox enqueue recover together after a crash before delivery', () => {
  const model = new DurableOutboxModel();
  model.commitMutation(-3, 'profile-sync');
  assert.equal(model.state.balance, 7);
  assert.equal(model.state.pending.length, 1);

  model.crashAndRestart();
  model.deliverPending();

  assert.equal(model.state.balance, 7);
  assert.equal(model.state.pending.length, 0);
  assert.deepEqual(model.receiverPayloads, ['profile-sync']);
});

test('ambiguous delivery acknowledgement retries with the same idempotency key', () => {
  const model = new DurableOutboxModel();
  model.commitMutation(-2, 'audit-sync');

  assert.throws(
    () => model.deliverPending({ failAckAfterAccept: true }),
    /ack-commit-failed/,
  );
  assert.equal(model.state.pending.length, 1);
  assert.deepEqual(model.receiverPayloads, ['audit-sync']);

  model.crashAndRestart();
  model.deliverPending();

  assert.equal(model.state.pending.length, 0);
  assert.deepEqual(model.receiverPayloads, ['audit-sync']);
  assert.equal(model.receiverAccepted.size, 1);
});

test('failed acknowledgement commit leaves a retryable outbox record', () => {
  const model = new DurableOutboxModel();
  model.commitMutation(0, 'supabase-audit');
  model.failAckCommit = true;

  assert.throws(() => model.deliverPending(), /ack-commit-failed/);
  assert.equal(model.state.pending.length, 1);
  assert.deepEqual(model.receiverPayloads, ['supabase-audit']);

  model.failAckCommit = false;
  model.deliverPending();
  assert.equal(model.state.pending.length, 0);
  assert.deepEqual(model.receiverPayloads, ['supabase-audit']);
});
