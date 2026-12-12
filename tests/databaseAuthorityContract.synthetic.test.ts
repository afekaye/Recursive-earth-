import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

/**
 * Test-only database-authority model.
 *
 * This deliberately does not import the production store, Supabase client,
 * SQL migrations, or route handlers. It specifies the authority boundary in
 * memory so failures and races can be tested without external side effects.
 */
type BusinessMutation = {
  id: string;
  actor_id: string;
  amount: number;
  description: string;
};

type CommitRequest = {
  transaction_id: string;
  actor_id: string;
  mutation: BusinessMutation;
};

type Receipt = {
  transaction_id: string;
  actor_id: string;
  fingerprint: string;
  status: 'committed';
  sequence: number;
  result: BusinessMutation;
};

type AuditRecord = {
  transaction_id: string;
  actor_id: string;
  event: 'BUSINESS_TRANSACTION_COMMITTED';
  sequence: number;
};

type CommitEvent = {
  sequence: number;
  transaction_id: string;
  actor_id: string;
  fingerprint: string;
  mutation: BusinessMutation;
  receipt: Receipt;
  audit: AuditRecord;
  previous_digest: string;
  digest: string;
};

type AuthorityState = {
  sequence: number;
  business: BusinessMutation[];
  receipts: Receipt[];
  audit: AuditRecord[];
};

type Checkpoint = {
  sequence: number;
  snapshot: AuthorityState;
  lastEventDigest: string;
  digest: string;
};

class AmbiguousAcknowledgementError extends Error {
  constructor() {
    super('Commit may have succeeded; acknowledgement was lost.');
    this.name = 'AmbiguousAcknowledgementError';
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stable(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function hash(value: unknown): string {
  return createHash('sha256').update(stable(value)).digest('hex');
}

function fingerprint(request: CommitRequest): string {
  return hash({
    actor_id: request.actor_id,
    mutation: request.mutation,
  });
}

function eventDigest(event: Omit<CommitEvent, 'digest'>): string {
  return hash(event);
}

const GENESIS_DIGEST = hash('RECURSIVE_EARTH_SYNTHETIC_AUDIT_GENESIS');

function checkpointDigest(checkpoint: Omit<Checkpoint, 'digest'>): string {
  return hash({ sequence: checkpoint.sequence, snapshot: checkpoint.snapshot, lastEventDigest: checkpoint.lastEventDigest });
}

class SyntheticDatabaseAuthority {
  private state: AuthorityState = {
    sequence: 0,
    business: [],
    receipts: [],
    audit: [],
  };
  private commitLog: CommitEvent[] = [];
  private lastEventDigest = GENESIS_DIGEST;
  private lock: Promise<void> = Promise.resolve();

  private async serialized<T>(work: () => T | Promise<T>): Promise<T> {
    const previous = this.lock;
    let release!: () => void;
    this.lock = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }

  async commit(
    request: CommitRequest,
    options: { failAt?: 'business' | 'receipt' | 'audit' | 'publish'; loseAcknowledgement?: boolean } = {},
  ): Promise<{ status: 'committed' | 'already_committed'; receipt: Receipt }> {
    return this.serialized(() => {
      const requestFingerprint = fingerprint(request);
      const prior = this.state.receipts.find((entry) => entry.transaction_id === request.transaction_id);
      if (prior) {
        if (prior.actor_id !== request.actor_id || prior.fingerprint !== requestFingerprint) {
          throw new Error('TRANSACTION_ID_CONFLICT');
        }
        return { status: 'already_committed', receipt: clone(prior) };
      }

      // Stage every related record in a private candidate. No public state
      // changes until the single publish point below.
      const candidate = clone(this.state);
      const sequence = candidate.sequence + 1;
      const mutation = clone(request.mutation);
      if (options.failAt === 'business') throw new Error('INJECTED_BUSINESS_FAILURE');
      candidate.business.push(mutation);

      const receipt: Receipt = {
        transaction_id: request.transaction_id,
        actor_id: request.actor_id,
        fingerprint: requestFingerprint,
        status: 'committed',
        sequence,
        result: clone(mutation),
      };
      if (options.failAt === 'receipt') throw new Error('INJECTED_RECEIPT_FAILURE');
      candidate.receipts.push(receipt);

      const audit: AuditRecord = {
        transaction_id: request.transaction_id,
        actor_id: request.actor_id,
        event: 'BUSINESS_TRANSACTION_COMMITTED',
        sequence,
      };
      if (options.failAt === 'audit') throw new Error('INJECTED_AUDIT_FAILURE');
      candidate.audit.push(audit);
      candidate.sequence = sequence;

      const unsignedEvent = {
        sequence,
        transaction_id: request.transaction_id,
        actor_id: request.actor_id,
        fingerprint: requestFingerprint,
        mutation: clone(mutation),
        receipt: clone(receipt),
        audit: clone(audit),
        previous_digest: this.lastEventDigest,
      };
      const event: CommitEvent = { ...unsignedEvent, digest: eventDigest(unsignedEvent) };
      if (options.failAt === 'publish') throw new Error('INJECTED_PUBLISH_FAILURE');

      // This assignment models one atomic database transaction commit.
      this.state = candidate;
      this.commitLog.push(event);
      this.lastEventDigest = event.digest;

      if (options.loseAcknowledgement) throw new AmbiguousAcknowledgementError();
      return { status: 'committed', receipt: clone(receipt) };
    });
  }

  snapshot(): AuthorityState {
    return clone(this.state);
  }

  checkpoint(): Checkpoint {
    const snapshot = this.snapshot();
    const unsigned = { sequence: snapshot.sequence, snapshot, lastEventDigest: this.lastEventDigest };
    return { ...unsigned, digest: checkpointDigest(unsigned) };
  }

  authoritativeEventsAfter(sequence: number): CommitEvent[] {
    return clone(this.commitLog.filter((event) => event.sequence > sequence));
  }

  authoritativeCheckpoint(): Checkpoint {
    return this.checkpoint();
  }
}

function rebuildLocalArchive(checkpoint: Checkpoint, events: CommitEvent[]): AuthorityState {
  assert.equal(checkpoint.sequence, checkpoint.snapshot.sequence, 'checkpoint sequence must match snapshot');
  const { digest: checkpointHash, ...unsignedCheckpoint } = checkpoint;
  assert.equal(checkpointDigest(unsignedCheckpoint), checkpointHash, 'checkpoint digest must verify');
  const rebuilt = clone(checkpoint.snapshot);
  const ordered = [...events];
  let expectedSequence = checkpoint.sequence + 1;
  let previousDigest = checkpoint.lastEventDigest;

  for (const event of ordered) {
    assert.equal(event.sequence, expectedSequence, 'authoritative commit sequence must be contiguous');
    assert.equal(event.previous_digest, previousDigest, 'authoritative audit chain must be continuous');
    const { digest, ...unsigned } = event;
    assert.equal(eventDigest(unsigned), digest, 'commit event digest must verify');
    assert.equal(event.receipt.transaction_id, event.transaction_id, 'receipt transaction ID must match event');
    assert.equal(event.receipt.actor_id, event.actor_id, 'receipt actor must match event');
    assert.equal(event.receipt.fingerprint, event.fingerprint, 'receipt fingerprint must match event');
    assert.equal(event.receipt.sequence, event.sequence, 'receipt sequence must match event');
    assert.equal(event.receipt.status, 'committed', 'only committed receipts may be archived');
    assert.deepEqual(event.receipt.result, event.mutation, 'receipt result must match business mutation');
    assert.equal(event.audit.transaction_id, event.transaction_id, 'audit transaction ID must match event');
    assert.equal(event.audit.actor_id, event.actor_id, 'audit actor must match event');
    assert.equal(event.audit.sequence, event.sequence, 'audit sequence must match event');
    rebuilt.business.push(clone(event.mutation));
    rebuilt.receipts.push(clone(event.receipt));
    rebuilt.audit.push(clone(event.audit));
    rebuilt.sequence = event.sequence;
    expectedSequence += 1;
    previousDigest = event.digest;
  }
  return rebuilt;
}

function rebuildArchiveAtomically(current: AuthorityState, checkpoint: Checkpoint, events: CommitEvent[]): AuthorityState {
  try { return rebuildLocalArchive(checkpoint, events); }
  catch { return clone(current); }
}

function compactArchive(checkpoint: Checkpoint, events: CommitEvent[]): { checkpoint: Checkpoint; retainedEvents: CommitEvent[] } {
  rebuildLocalArchive(checkpoint, events);
  return { checkpoint: clone(checkpoint), retainedEvents: clone(events.filter((event) => event.sequence > checkpoint.sequence)) };
}

type OfflineReceipt = {
  transaction_id: string;
  actor_id: string;
  fingerprint: string;
  status: 'pending' | 'applied' | 'completed';
};

function visibleTransactionStatus(
  offline: OfflineReceipt,
  authoritative: AuthorityState,
): 'pending_authority' | 'completed' | 'conflict_review' {
  const receipt = authoritative.receipts.find((entry) => entry.transaction_id === offline.transaction_id);
  if (!receipt) return 'pending_authority';
  if (receipt.actor_id !== offline.actor_id || receipt.fingerprint !== offline.fingerprint) return 'conflict_review';
  return 'completed';
}

function requestFor(transactionId: string, amount = 25, actorId = 'actor-A'): CommitRequest {
  const mutation: BusinessMutation = {
    id: `business-${transactionId}`,
    actor_id: actorId,
    amount,
    description: `synthetic transaction ${transactionId}`,
  };
  return { transaction_id: transactionId, actor_id: actorId, mutation };
}

test('DA-001: receipt, audit, and business state publish atomically or not at all', async (t) => {
  for (const failAt of ['business', 'receipt', 'audit', 'publish'] as const) {
    await t.test(`failure at ${failAt} stage leaves no partial commit`, async () => {
      const db = new SyntheticDatabaseAuthority();
      const request = requestFor(`atomic-${failAt}`);
      await assert.rejects(db.commit(request, { failAt }), new RegExp(`INJECTED_${failAt.toUpperCase()}_FAILURE`));
      assert.deepEqual(db.snapshot(), { sequence: 0, business: [], receipts: [], audit: [] });
      assert.deepEqual(db.authoritativeEventsAfter(0), []);
    });
  }

  const db = new SyntheticDatabaseAuthority();
  const request = requestFor('atomic-success');
  const committed = await db.commit(request);
  const state = db.snapshot();
  assert.equal(committed.status, 'committed');
  assert.equal(state.sequence, 1);
  assert.equal(state.business.length, 1);
  assert.equal(state.receipts.length, 1);
  assert.equal(state.audit.length, 1);
  assert.equal(state.receipts[0].sequence, state.audit[0].sequence);
  assert.equal(state.receipts[0].transaction_id, state.audit[0].transaction_id);
});

test('DA-002: retry after ambiguous commit acknowledgement returns the original durable receipt', async () => {
  const db = new SyntheticDatabaseAuthority();
  const request = requestFor('ambiguous-ack');
  await assert.rejects(db.commit(request, { loseAcknowledgement: true }), AmbiguousAcknowledgementError);
  const afterLostAck = db.snapshot();
  assert.equal(afterLostAck.sequence, 1);
  assert.equal(afterLostAck.business.length, 1);
  assert.equal(afterLostAck.receipts.length, 1);
  assert.equal(afterLostAck.audit.length, 1);

  const retry = await db.commit(request);
  assert.equal(retry.status, 'already_committed');
  assert.deepEqual(retry.receipt, afterLostAck.receipts[0]);
  assert.deepEqual(db.snapshot(), afterLostAck, 'retry must not duplicate business, receipt, audit, or sequence');
});

test('DA-003: concurrent duplicate submissions produce one business commit and one receipt', async () => {
  const db = new SyntheticDatabaseAuthority();
  const request = requestFor('concurrent-duplicate');
  const outcomes = await Promise.all(Array.from({ length: 32 }, () => db.commit(request)));
  const state = db.snapshot();
  assert.equal(outcomes.filter((item) => item.status === 'committed').length, 1);
  assert.equal(outcomes.filter((item) => item.status === 'already_committed').length, 31);
  assert.equal(state.sequence, 1);
  assert.equal(state.business.length, 1);
  assert.equal(state.receipts.length, 1);
  assert.equal(state.audit.length, 1);

  await assert.rejects(
    db.commit(requestFor('concurrent-duplicate', 999)),
    /TRANSACTION_ID_CONFLICT/,
    'same transaction ID with changed payload must not be treated as a duplicate',
  );
  await assert.rejects(
    db.commit(requestFor('concurrent-duplicate', 25, 'actor-B')),
    /TRANSACTION_ID_CONFLICT/,
    'a different actor must not receive or reuse another actor receipt',
  );
});

test('DA-004: local archive rebuilds from a verified authoritative checkpoint plus later committed events', async () => {
  const db = new SyntheticDatabaseAuthority();
  await db.commit(requestFor('before-checkpoint', 10));
  const checkpoint = db.authoritativeCheckpoint();
  await db.commit(requestFor('after-checkpoint-1', 20));
  await db.commit(requestFor('after-checkpoint-2', 30));

  const rebuilt = rebuildLocalArchive(checkpoint, db.authoritativeEventsAfter(checkpoint.sequence));
  assert.deepEqual(rebuilt, db.snapshot(), 'rebuild must reproduce exact authoritative state');
  assert.equal(rebuilt.business.length, 3);
  assert.equal(rebuilt.receipts.length, 3);
  assert.equal(rebuilt.audit.length, 3);

  const corruptedCheckpoint = clone(checkpoint);
  corruptedCheckpoint.snapshot.business[0].amount = 9999;
  assert.throws(
    () => rebuildLocalArchive(corruptedCheckpoint, db.authoritativeEventsAfter(checkpoint.sequence)),
    /checkpoint digest must verify/,
  );

  const corruptedEvent = db.authoritativeEventsAfter(checkpoint.sequence);
  corruptedEvent[0].mutation.amount = 7777;
  assert.throws(
    () => rebuildLocalArchive(checkpoint, corruptedEvent),
    /commit event digest must verify/,
  );
});

test('DA-005: offline pending or client-forged receipts never display as completed without authority evidence', async () => {
  const db = new SyntheticDatabaseAuthority();
  const request = requestFor('offline-uncommitted');
  const pending: OfflineReceipt = {
    transaction_id: request.transaction_id,
    actor_id: request.actor_id,
    fingerprint: fingerprint(request),
    status: 'pending',
  };
  const forgedLocalReceipt: OfflineReceipt = { ...pending, status: 'completed' };

  assert.equal(visibleTransactionStatus(pending, db.snapshot()), 'pending_authority');
  assert.equal(
    visibleTransactionStatus(forgedLocalReceipt, db.snapshot()),
    'pending_authority',
    'client-side status labels cannot establish database commit authority',
  );

  await db.commit(request);
  assert.equal(visibleTransactionStatus(pending, db.snapshot()), 'completed');
  assert.equal(visibleTransactionStatus({ ...pending, actor_id: 'actor-B' }, db.snapshot()), 'conflict_review');
});


test('DA-006: checkpoint metadata cannot claim a different sequence from its snapshot', async () => {
  const db = new SyntheticDatabaseAuthority();
  await db.commit(requestFor('checkpoint-sequence-1'));
  const checkpoint = db.authoritativeCheckpoint();
  const inconsistent = { ...checkpoint, sequence: checkpoint.sequence + 1 };
  assert.throws(
    () => rebuildLocalArchive(inconsistent, []),
    /checkpoint sequence must match snapshot/,
  );
});

test('DA-007: missing, duplicated, reordered, or tampered audit events stop archive reconstruction', async () => {
  const db = new SyntheticDatabaseAuthority();
  await db.commit(requestFor('chain-1'));
  const checkpoint = db.authoritativeCheckpoint();
  await db.commit(requestFor('chain-2'));
  await db.commit(requestFor('chain-3'));
  const events = db.authoritativeEventsAfter(checkpoint.sequence);

  assert.throws(
    () => rebuildLocalArchive(checkpoint, [events[1]]),
    /sequence must be contiguous/,
    'missing event must not be silently skipped',
  );
  assert.throws(
    () => rebuildLocalArchive(checkpoint, [events[0], events[0], events[1]]),
    /sequence must be contiguous/,
    'duplicate event must not be applied twice',
  );
  assert.throws(
    () => rebuildLocalArchive(checkpoint, [...events].reverse()),
    /sequence must be contiguous/,
    'reordered events must not be accepted as a complete stream',
  );

  const tamperedChain = clone(events);
  tamperedChain[1].previous_digest = GENESIS_DIGEST;
  assert.throws(
    () => rebuildLocalArchive(checkpoint, tamperedChain),
    /audit chain must be continuous/,
    'a broken previous-event link must fail closed',
  );

  const tamperedReceipt = clone(events);
  tamperedReceipt[0].receipt.actor_id = 'actor-forged';
  {
    const { digest: _oldDigest, ...unsigned } = tamperedReceipt[0];
    tamperedReceipt[0].digest = eventDigest(unsigned);
  }
  assert.throws(
    () => rebuildLocalArchive(checkpoint, tamperedReceipt),
    /receipt actor must match event/,
  );
  const tamperedAudit = clone(events);
  tamperedAudit[0].audit.sequence = 999;
  {
    const { digest: _oldDigest, ...unsigned } = tamperedAudit[0];
    tamperedAudit[0].digest = eventDigest(unsigned);
  }
  assert.throws(
    () => rebuildLocalArchive(checkpoint, tamperedAudit),
    /audit sequence must match event/,
  );
});

test('DA-008: checkpoints taken around concurrent commits are consistent recovery boundaries', async () => {
  const db = new SyntheticDatabaseAuthority();
  await db.commit(requestFor('concurrent-checkpoint-seed'));

  const checkpointBefore = db.authoritativeCheckpoint();
  const submissions = Array.from({ length: 24 }, (_, index) =>
    db.commit(requestFor(`checkpoint-race-${index}`, index + 1)),
  );
  const checkpointDuring = db.authoritativeCheckpoint();
  await Promise.all(submissions);
  const checkpointAfter = db.authoritativeCheckpoint();

  assert.equal(checkpointBefore.sequence, 1);
  assert.equal(checkpointDuring.sequence, 1, 'synchronous checkpoint capture is a single consistent snapshot');
  assert.equal(checkpointAfter.sequence, 25);

  const fromBefore = rebuildLocalArchive(checkpointBefore, db.authoritativeEventsAfter(checkpointBefore.sequence));
  const fromDuring = rebuildLocalArchive(checkpointDuring, db.authoritativeEventsAfter(checkpointDuring.sequence));
  const fromAfter = rebuildLocalArchive(checkpointAfter, db.authoritativeEventsAfter(checkpointAfter.sequence));
  assert.deepEqual(fromBefore, db.snapshot());
  assert.deepEqual(fromDuring, db.snapshot());
  assert.deepEqual(fromAfter, db.snapshot());
});

test('DA-009: interrupted archive reconstruction preserves the last known-good local archive', async () => {
  const db = new SyntheticDatabaseAuthority();
  await db.commit(requestFor('archive-seed'));
  const checkpoint = db.authoritativeCheckpoint();
  await db.commit(requestFor('archive-next-1'));
  await db.commit(requestFor('archive-next-2'));
  const currentLocalArchive: AuthorityState = {
    sequence: 77,
    business: [{ id: 'local-known-good', actor_id: 'local', amount: 1, description: 'preserve me' }],
    receipts: [],
    audit: [],
  };
  const incompleteEvents = db.authoritativeEventsAfter(checkpoint.sequence).slice(1);

  const result = rebuildArchiveAtomically(currentLocalArchive, checkpoint, incompleteEvents);
  assert.deepEqual(result, currentLocalArchive, 'failed rebuild must not publish a partial candidate');
  assert.deepEqual(currentLocalArchive.business[0], {
    id: 'local-known-good', actor_id: 'local', amount: 1, description: 'preserve me',
  });
});

test('DA-010: checkpoint compaction retains historical receipt identity across simulated restart', async () => {
  const db = new SyntheticDatabaseAuthority();
  const historicalRequest = requestFor('historical-id-before-compaction', 11);
  await db.commit(historicalRequest);
  const checkpoint = db.authoritativeCheckpoint();
  await db.commit(requestFor('after-compaction-1', 22));
  await db.commit(requestFor('after-compaction-2', 33));

  const tail = db.authoritativeEventsAfter(checkpoint.sequence);
  const compacted = compactArchive(checkpoint, tail);

  // Simulated process restart: discard the in-memory local archive and rebuild
  // solely from the compacted authoritative checkpoint and its retained tail.
  const restartedArchive = rebuildLocalArchive(compacted.checkpoint, compacted.retainedEvents);
  assert.deepEqual(restartedArchive, db.snapshot());
  assert.ok(
    restartedArchive.receipts.some((receipt) => receipt.transaction_id === historicalRequest.transaction_id),
    'compaction must retain historical transaction identity in the checkpoint receipt index',
  );
  assert.equal(
    restartedArchive.receipts.filter((receipt) => receipt.transaction_id === historicalRequest.transaction_id).length,
    1,
    'historical transaction ID must not be duplicated after restart',
  );
  assert.equal(compacted.retainedEvents.length, 2);
});
