import assert from 'node:assert/strict';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import test from 'node:test';
import { createReadStream } from 'node:fs';
import { open as openFile, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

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
      if (!request || typeof request.transaction_id !== 'string' || !request.transaction_id.trim()) {
        throw new Error('INVALID_TRANSACTION_ID');
      }
      if (typeof request.actor_id !== 'string' || !request.actor_id.trim()) {
        throw new Error('INVALID_ACTOR_ID');
      }
      if (!request.mutation || typeof request.mutation !== 'object' ||
          typeof request.mutation.id !== 'string' || !request.mutation.id.trim() ||
          typeof request.mutation.actor_id !== 'string' ||
          request.mutation.actor_id !== request.actor_id ||
          !Number.isFinite(request.mutation.amount) ||
          typeof request.mutation.description !== 'string' || !request.mutation.description.trim()) {
        throw new Error('INVALID_BUSINESS_MUTATION');
      }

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

function rebuildArchiveAtomically(
  current: AuthorityState,
  checkpoint: Checkpoint,
  events: CommitEvent[],
  expectedFinalSequence: number,
): AuthorityState {
  try {
    const candidate = rebuildLocalArchive(checkpoint, events);
    assert.equal(candidate.sequence, expectedFinalSequence, 'reconstruction must reach the authoritative target sequence');
    return candidate;
  } catch {
    return clone(current);
  }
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

  const result = rebuildArchiveAtomically(currentLocalArchive, checkpoint, incompleteEvents, db.snapshot().sequence);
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


type DurableTombstone = {
  transaction_id: string;
  actor_id: string;
  fingerprint: string;
  committed_sequence: number;
};

type RetryResolution = 'new' | 'already_committed' | 'already_committed_receipt_expired' | 'conflict' | 'indeterminate';

/**
 * Synthetic authoritative idempotency index. Receipt payloads may expire,
 * but transaction identity tombstones do not. An incomplete index fails
 * closed: absence is not proof that an identifier was never committed.
 */
class SyntheticDurableIdempotencyLedger {
  private tombstones = new Map<string, DurableTombstone>();
  private receipts = new Map<string, Receipt>();

  constructor(private indexIsComplete = true) {}

  record(receipt: Receipt): void {
    const tombstone: DurableTombstone = {
      transaction_id: receipt.transaction_id,
      actor_id: receipt.actor_id,
      fingerprint: receipt.fingerprint,
      committed_sequence: receipt.sequence,
    };
    const prior = this.tombstones.get(receipt.transaction_id);
    if (prior && (prior.actor_id !== tombstone.actor_id || prior.fingerprint !== tombstone.fingerprint)) {
      throw new Error('TRANSACTION_ID_CONFLICT');
    }
    this.tombstones.set(receipt.transaction_id, tombstone);
    this.receipts.set(receipt.transaction_id, clone(receipt));
  }

  expireReceipt(transactionId: string): void {
    this.receipts.delete(transactionId);
  }

  resolve(request: CommitRequest): RetryResolution {
    const tombstone = this.tombstones.get(request.transaction_id);
    if (!tombstone) return this.indexIsComplete ? 'new' : 'indeterminate';
    if (tombstone.actor_id !== request.actor_id || tombstone.fingerprint !== fingerprint(request)) return 'conflict';
    return this.receipts.has(request.transaction_id) ? 'already_committed' : 'already_committed_receipt_expired';
  }

  compactReceiptPayloads(transactionIds: string[]): void {
    for (const id of transactionIds) this.expireReceipt(id);
    // Tombstones intentionally remain in the authoritative uniqueness index.
  }

  restoreTombstoneForTest(tombstone: DurableTombstone): void {
    const prior = this.tombstones.get(tombstone.transaction_id);
    if (prior && (prior.actor_id !== tombstone.actor_id || prior.fingerprint !== tombstone.fingerprint)) {
      throw new Error('TRANSACTION_ID_CONFLICT');
    }
    this.tombstones.set(tombstone.transaction_id, clone(tombstone));
  }

  snapshotTombstones(): DurableTombstone[] {
    return clone([...this.tombstones.values()]);
  }
}

type SignedCheckpoint = {
  checkpoint: Checkpoint;
  signature: string;
};

function signCheckpoint(checkpoint: Checkpoint, authorityKey: string): SignedCheckpoint {
  return {
    checkpoint: clone(checkpoint),
    signature: createHmac('sha256', authorityKey).update(checkpoint.digest).digest('hex'),
  };
}

function verifySignedCheckpoint(signed: SignedCheckpoint, authorityKey: string): boolean {
  const { digest, ...unsigned } = signed.checkpoint;
  if (checkpointDigest(unsigned) !== digest) return false;
  const expected = createHmac('sha256', authorityKey).update(digest).digest();
  let supplied: Buffer;
  try { supplied = Buffer.from(signed.signature, 'hex'); } catch { return false; }
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

test('DA-011: expired receipt payloads cannot make a committed transaction ID executable again', async () => {
  const db = new SyntheticDatabaseAuthority();
  const originalRequest = requestFor('receipt-expired-id', 41);
  const originalCommit = await db.commit(originalRequest);
  const ledger = new SyntheticDurableIdempotencyLedger();
  ledger.record(originalCommit.receipt);

  ledger.compactReceiptPayloads([originalRequest.transaction_id]);
  assert.equal(ledger.resolve(originalRequest), 'already_committed_receipt_expired');

  const sameIdDifferentAmount = requestFor('receipt-expired-id', 999);
  assert.equal(ledger.resolve(sameIdDifferentAmount), 'conflict');

  const sameIdDifferentActor = requestFor('receipt-expired-id', 41, 'actor-B');
  assert.equal(ledger.resolve(sameIdDifferentActor), 'conflict');

  // Simulated process restart: a fresh resolver is reconstructed from the
  // durable tombstone index, not from the expired receipt payload archive.
  const restartedLedger = new SyntheticDurableIdempotencyLedger();
  for (const tombstone of ledger.snapshotTombstones()) {
    restartedLedger.restoreTombstoneForTest(tombstone);
  }
  assert.equal(restartedLedger.resolve(originalRequest), 'already_committed_receipt_expired');
  assert.equal(restartedLedger.snapshotTombstones().length, 1);
  assert.deepEqual(db.snapshot().business, [originalCommit.receipt.result]);
});

test('DA-012: an incomplete idempotency index treats missing transaction IDs as indeterminate, not new', () => {
  const incompleteLedger = new SyntheticDurableIdempotencyLedger(false);
  assert.equal(incompleteLedger.resolve(requestFor('possibly-previously-committed')), 'indeterminate');
});

test('DA-013: signed checkpoints reject altered content and signatures from another authority', async () => {
  const db = new SyntheticDatabaseAuthority();
  await db.commit(requestFor('signed-checkpoint-seed'));
  const checkpoint = db.authoritativeCheckpoint();
  const signed = signCheckpoint(checkpoint, 'synthetic-authority-key-A');

  assert.equal(verifySignedCheckpoint(signed, 'synthetic-authority-key-A'), true);
  assert.equal(verifySignedCheckpoint(signed, 'synthetic-authority-key-B'), false);

  const alteredSnapshot = clone(signed);
  alteredSnapshot.checkpoint.snapshot.business[0].amount += 1;
  assert.equal(verifySignedCheckpoint(alteredSnapshot, 'synthetic-authority-key-A'), false);

  const alteredSequence = clone(signed);
  alteredSequence.checkpoint.sequence += 1;
  assert.equal(verifySignedCheckpoint(alteredSequence, 'synthetic-authority-key-A'), false);

  const malformedSignature = { ...signed, signature: 'not-a-valid-signature' };
  assert.equal(verifySignedCheckpoint(malformedSignature, 'synthetic-authority-key-A'), false);
});

test('DA-014: every interrupted reconstruction prefix preserves the prior archive; only the complete stream publishes', async () => {
  const db = new SyntheticDatabaseAuthority();
  await db.commit(requestFor('crash-recovery-seed'));
  const checkpoint = db.authoritativeCheckpoint();
  for (let index = 0; index < 12; index += 1) {
    await db.commit(requestFor(`crash-recovery-${index}`, index + 1));
  }
  const completeStream = db.authoritativeEventsAfter(checkpoint.sequence);
  const lastKnownGood: AuthorityState = {
    sequence: 900,
    business: [{ id: 'preserved', actor_id: 'local', amount: 7, description: 'last known good' }],
    receipts: [],
    audit: [],
  };

  // A verified checkpoint with no tail is itself a complete recovery point.
  const checkpointOnly = rebuildArchiveAtomically(lastKnownGood, checkpoint, [], checkpoint.sequence);
  assert.deepEqual(checkpointOnly, checkpoint.snapshot);

  // Every non-empty but incomplete tail must fail closed and preserve the
  // previously published archive rather than publish a partial replay.
  for (let cut = 1; cut < completeStream.length; cut += 1) {
    const interrupted = rebuildArchiveAtomically(lastKnownGood, checkpoint, completeStream.slice(0, cut), db.snapshot().sequence);
    assert.deepEqual(interrupted, lastKnownGood, `crash after ${cut} events must not publish a partial archive`);
  }

  const completed = rebuildArchiveAtomically(lastKnownGood, checkpoint, completeStream, db.snapshot().sequence);
  assert.deepEqual(completed, db.snapshot(), 'complete validated stream may be atomically published');
});

test('DA-015: transaction and business actor identities are validated before any candidate state is published', async () => {
  const db = new SyntheticDatabaseAuthority();
  const valid = requestFor('identity-guard-valid');

  const invalidRequests: Array<[string, CommitRequest]> = [
    ['empty transaction identity', { ...valid, transaction_id: '   ' }],
    ['empty request actor', { ...valid, actor_id: '   ' }],
    ['mismatched business actor', { ...valid, mutation: { ...valid.mutation, actor_id: 'actor-B' } }],
    ['empty business identity', { ...valid, mutation: { ...valid.mutation, id: ' ' } }],
    ['non-finite amount', { ...valid, mutation: { ...valid.mutation, amount: Number.NaN } }],
    ['empty description', { ...valid, mutation: { ...valid.mutation, description: ' ' } }],
  ];

  for (const [label, request] of invalidRequests) {
    await assert.rejects(db.commit(request), /INVALID_/ , label);
    assert.deepEqual(
      db.snapshot(),
      { sequence: 0, business: [], receipts: [], audit: [] },
      `invalid request (${label}) must not publish business, receipt, or audit state`,
    );
    assert.deepEqual(db.authoritativeEventsAfter(0), [], `invalid request (${label}) must not append a commit event`);
  }
});

test('DA-016: a failed serialized commit releases the queue for a later valid transaction', async () => {
  const db = new SyntheticDatabaseAuthority();
  const failedRequest = requestFor('lock-release-failed');
  const nextRequest = requestFor('lock-release-next');

  const failed = db.commit(failedRequest, { failAt: 'audit' });
  const following = db.commit(nextRequest);

  await assert.rejects(failed, /INJECTED_AUDIT_FAILURE/);
  const committed = await following;

  assert.equal(committed.status, 'committed');
  assert.equal(db.snapshot().sequence, 1);
  assert.deepEqual(db.snapshot().business, [nextRequest.mutation]);
  assert.deepEqual(db.snapshot().receipts.map((item) => item.transaction_id), [nextRequest.transaction_id]);
  assert.deepEqual(db.snapshot().audit.map((item) => item.transaction_id), [nextRequest.transaction_id]);
});

test('DA-017: compacting receipt payloads beyond the local 2,000-entry window never reopens old transaction IDs', () => {
  const ledger = new SyntheticDurableIdempotencyLedger();
  const requests: CommitRequest[] = [];

  // The local implementation currently truncates processed transaction IDs
  // and receipt payloads to 2,000 entries. The authority index must retain
  // identity tombstones independently of that bounded payload window.
  for (let index = 0; index < 2_050; index += 1) {
    const request = requestFor(`retention-window-${index}`, index + 1);
    requests.push(request);
    ledger.record({
      transaction_id: request.transaction_id,
      actor_id: request.actor_id,
      fingerprint: fingerprint(request),
      status: 'committed',
      sequence: index + 1,
      result: clone(request.mutation),
    });
  }

  ledger.compactReceiptPayloads(requests.map((request) => request.transaction_id));
  const restartedLedger = new SyntheticDurableIdempotencyLedger();
  const durableTombstones = ledger.snapshotTombstones();
  assert.equal(durableTombstones.length, 2_050);
  for (const tombstone of durableTombstones) restartedLedger.restoreTombstoneForTest(tombstone);

  for (const request of requests) {
    assert.equal(
      restartedLedger.resolve(request),
      'already_committed_receipt_expired',
      `transaction ${request.transaction_id} must remain non-executable after payload compaction and restart`,
    );
  }
  assert.equal(restartedLedger.resolve(requestFor('retention-window-0', 999)), 'conflict');
});

test('DA-021: concurrent appends serialize without losing tombstones or corrupting the manifest', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 're-identity-concurrent-'));
  const journalPath = path.join(directory, 'identities.jsonl');
  try {
    const journal = new SyntheticFileIdentityJournal(journalPath);
    await journal.initialize();
    const requests = Array.from({ length: 24 }, (_, index) => requestFor(`journal-race-${index}`, index + 1));
    await Promise.all(requests.map((request, index) => journal.append({
      transaction_id: request.transaction_id,
      actor_id: request.actor_id,
      fingerprint: fingerprint(request),
      committed_sequence: index + 1,
    })));
    const restarted = new SyntheticFileIdentityJournal(journalPath);
    for (const request of requests) {
      assert.equal(await restarted.resolve(request), 'already_committed_receipt_expired');
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

type IdentityManifest = { version: 1; bytes: number; records: number; digest: string };

/**
 * Isolated test-only append-only tombstone journal. Lookup and integrity
 * verification stream the file; memory is bounded by one record and stream
 * buffers. The deliberately simple O(N) lookup is a correctness baseline.
 */
class SyntheticFileIdentityJournal {
  private readonly manifestPath: string;
  private readonly maxRecordBytes = 16_384;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly journalPath: string) {
    this.manifestPath = `${journalPath}.manifest.json`;
  }

  private async scan(): Promise<{ bytes: number; records: number; digest: string }> {
    const hash = createHash('sha256');
    let bytes = 0;
    let records = 0;
    let pending = Buffer.alloc(0);
    for await (const chunk of createReadStream(this.journalPath)) {
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += part.length;
      hash.update(part);
      pending = Buffer.concat([pending, part]);
      let newline = pending.indexOf(10);
      while (newline >= 0) {
        const line = pending.subarray(0, newline);
        if (!line.length || line.length > this.maxRecordBytes) throw new Error('INVALID_IDENTITY_RECORD');
        JSON.parse(line.toString('utf8'));
        records += 1;
        pending = pending.subarray(newline + 1);
        newline = pending.indexOf(10);
      }
      if (pending.length > this.maxRecordBytes) throw new Error('IDENTITY_RECORD_TOO_LARGE');
    }
    if (pending.length) throw new Error('INCOMPLETE_IDENTITY_JOURNAL_TAIL');
    return { bytes, records, digest: hash.digest('hex') };
  }

  private async verify(): Promise<void> {
    const manifest = JSON.parse(await readFile(this.manifestPath, 'utf8')) as IdentityManifest;
    if (manifest.version !== 1 || !Number.isSafeInteger(manifest.bytes) ||
        !Number.isSafeInteger(manifest.records) || !/^[a-f0-9]{64}$/.test(manifest.digest)) {
      throw new Error('INVALID_IDENTITY_MANIFEST');
    }
    const actual = await this.scan();
    if (actual.bytes !== manifest.bytes || actual.records !== manifest.records || actual.digest !== manifest.digest) {
      throw new Error('IDENTITY_MANIFEST_MISMATCH');
    }
  }

  async initialize(): Promise<void> {
    await writeFile(this.journalPath, '', { flag: 'wx' });
    const state = await this.scan();
    await writeFile(this.manifestPath, JSON.stringify({ version: 1, ...state }), { flag: 'wx' });
  }

  private async find(transactionId: string): Promise<DurableTombstone | null> {
    await this.verify();
    let found: DurableTombstone | null = null;
    let pending = Buffer.alloc(0);
    for await (const chunk of createReadStream(this.journalPath)) {
      pending = Buffer.concat([pending, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
      let newline = pending.indexOf(10);
      while (newline >= 0) {
        const item = JSON.parse(pending.subarray(0, newline).toString('utf8')) as DurableTombstone;
        pending = pending.subarray(newline + 1);
        if (item.transaction_id === transactionId) {
          if (found && (found.actor_id !== item.actor_id || found.fingerprint !== item.fingerprint)) {
            throw new Error('DUPLICATE_IDENTITY_CONFLICT');
          }
          found = item;
        }
        newline = pending.indexOf(10);
      }
    }
    if (pending.length) throw new Error('INCOMPLETE_IDENTITY_JOURNAL_TAIL');
    return found;
  }

  async resolve(request: CommitRequest): Promise<RetryResolution> {
    try {
      const found = await this.find(request.transaction_id);
      if (!found) return 'new';
      if (found.actor_id !== request.actor_id || found.fingerprint !== fingerprint(request)) return 'conflict';
      return 'already_committed_receipt_expired';
    } catch {
      return 'indeterminate';
    }
  }

  async append(item: DurableTombstone): Promise<void> {
    const operation = this.queue.then(() => this.appendOne(item));
    this.queue = operation.then(() => undefined, () => undefined);
    await operation;
  }

  private async appendOne(item: DurableTombstone): Promise<void> {
    if (!item.transaction_id.trim() || !item.actor_id.trim() ||
        !/^[a-f0-9]{64}$/.test(item.fingerprint) ||
        !Number.isSafeInteger(item.committed_sequence) || item.committed_sequence < 1) {
      throw new Error('INVALID_IDENTITY_TOMBSTONE');
    }
    const prior = await this.find(item.transaction_id);
    if (prior) {
      if (prior.actor_id !== item.actor_id || prior.fingerprint !== item.fingerprint) {
        throw new Error('TRANSACTION_ID_CONFLICT');
      }
      return;
    }
    const handle = await openFile(this.journalPath, 'a');
    try {
      await handle.writeFile(JSON.stringify(item) + '\\n', 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    const state = await this.scan();
    const temporary = `${this.manifestPath}.tmp`;
    const manifest = await openFile(temporary, 'w');
    try {
      await manifest.writeFile(JSON.stringify({ version: 1, ...state }));
      await manifest.sync();
    } finally {
      await manifest.close();
    }
    await rename(temporary, this.manifestPath);
    try {
      const directory = await openFile(path.dirname(this.manifestPath), 'r');
      try { await directory.sync(); } finally { await directory.close(); }
    } catch { /* Directory fsync is not supported on every platform. */ }
  }
}

test('DA-018: file-backed identity tombstones survive restart and stream exact lookups', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 're-identity-index-'));
  const file = path.join(dir, 'identities.jsonl');
  try {
    const journal = new SyntheticFileIdentityJournal(file);
    await journal.initialize();
    const requests = Array.from({ length: 128 }, (_, i) => requestFor(`disk-id-${i}`, i + 1));
    for (let i = 0; i < requests.length; i++) {
      const request = requests[i];
      await journal.append({ transaction_id: request.transaction_id, actor_id: request.actor_id,
        fingerprint: fingerprint(request), committed_sequence: i + 1 });
    }
    const restarted = new SyntheticFileIdentityJournal(file);
    assert.equal(await restarted.resolve(requests[0]), 'already_committed_receipt_expired');
    assert.equal(await restarted.resolve(requests[127]), 'already_committed_receipt_expired');
    assert.equal(await restarted.resolve(requestFor('disk-id-0', 999)), 'conflict');
    assert.equal(await restarted.resolve(requestFor('never-seen-on-disk')), 'new');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('DA-019: identical appends are idempotent and conflicting ID reuse is rejected', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 're-identity-duplicate-'));
  const file = path.join(dir, 'identities.jsonl');
  try {
    const journal = new SyntheticFileIdentityJournal(file);
    await journal.initialize();
    const request = requestFor('disk-duplicate');
    const item = { transaction_id: request.transaction_id, actor_id: request.actor_id,
      fingerprint: fingerprint(request), committed_sequence: 1 };
    await journal.append(item);
    await journal.append(item);
    await assert.rejects(journal.append({ ...item, fingerprint: fingerprint(requestFor('disk-duplicate', 88)) }),
      /TRANSACTION_ID_CONFLICT/);
    assert.equal(await journal.resolve(request), 'already_committed_receipt_expired');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('DA-020: torn tails and manifest mismatch fail closed as indeterminate', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 're-identity-corrupt-'));
  const file = path.join(dir, 'identities.jsonl');
  try {
    const journal = new SyntheticFileIdentityJournal(file);
    await journal.initialize();
    const request = requestFor('disk-torn');
    await writeFile(file, JSON.stringify({ transaction_id: request.transaction_id }).slice(0, 24));
    assert.equal(await journal.resolve(request), 'indeterminate');
    await writeFile(file, '');
    await rm(`${file}.manifest.json`, { force: true });
    assert.equal(await journal.resolve(request), 'indeterminate');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('DA-021: concurrent appends through one journal instance retain every identity', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 're-identity-race-'));
  const file = path.join(dir, 'identities.jsonl');
  try {
    const journal = new SyntheticFileIdentityJournal(file);
    await journal.initialize();
    const requests = Array.from({ length: 24 }, (_, i) => requestFor(`disk-race-${i}`, i + 1));
    await Promise.all(requests.map((request, i) => journal.append({
      transaction_id: request.transaction_id, actor_id: request.actor_id,
      fingerprint: fingerprint(request), committed_sequence: i + 1,
    })));
    const restarted = new SyntheticFileIdentityJournal(file);
    for (const request of requests) assert.equal(await restarted.resolve(request), 'already_committed_receipt_expired');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
