import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDurableOfflineServerReceipt,
  createOfflineOutboxSnapshot,
  enqueueForAuthenticatedActor,
  listOfflineOutboxForActor,
  prepareOfflineReplay,
  quarantineLegacyOfflineEntries,
  validateOfflineOutboxSnapshot,
} from '../server/offlineOutboxIsolation.poc';

test('offline outbox runtime validation rejects tampered snapshots before read or mutation', () => {
  const queued = enqueueForAuthenticatedActor(createOfflineOutboxSnapshot(), 'user-A', {
    transactionId: 'snapshot-validation-001',
    operation: 'descendant_create',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'preserved' },
  });
  assert.ok(queued.ok);
  if (!queued.ok || !queued.snapshot) throw new Error('Expected a valid synthetic queue entry.');
  assert.equal(validateOfflineOutboxSnapshot(queued.snapshot), true);

  const tampered = JSON.parse(JSON.stringify(queued.snapshot)) as typeof queued.snapshot;
  tampered.entries[0].payload.name = 'modified-without-rehash';
  assert.equal(validateOfflineOutboxSnapshot(tampered), false);
  assert.throws(() => listOfflineOutboxForActor(tampered, 'user-A'), /invalid/);

  const enqueue = enqueueForAuthenticatedActor(tampered, 'user-A', {
    transactionId: 'snapshot-validation-002',
    operation: 'descendant_create',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'new' },
  });
  assert.equal(enqueue.ok, false);
  if (enqueue.ok) throw new Error('Invalid persisted state must not accept another write.');

  const replay = prepareOfflineReplay(tampered, queued.entry.id, 'user-A');
  assert.equal(replay.ok, false);
  if (replay.ok) throw new Error('Invalid persisted state must not be replayed.');
  else assert.equal(replay.code, 'payload_tampered');

  const receipt = applyDurableOfflineServerReceipt(tampered, queued.entry.id, 'user-A', {
    receiptId: 'receipt-test',
    ownerUserId: 'user-A',
    transactionId: queued.entry.transactionId,
    payloadHash: queued.entry.payloadHash,
    status: 'committed',
    durable: true,
    signature: 'test-signature',
  }, () => true);
  assert.equal(receipt.ok, false);
  if (receipt.ok) throw new Error('Invalid persisted state must not be settled.');
  else assert.equal(receipt.code, 'payload_tampered');
});

test('offline outbox validator rejects duplicate identities and inconsistent financial intents', () => {
  const queued = enqueueForAuthenticatedActor(createOfflineOutboxSnapshot(), 'user-A', {
    transactionId: 'snapshot-validation-duplicate-001',
    operation: 'descendant_create',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'one' },
  });
  assert.ok(queued.ok);
  if (!queued.ok || !queued.snapshot) throw new Error('Expected a valid synthetic queue entry.');

  const duplicate = JSON.parse(JSON.stringify(queued.snapshot)) as typeof queued.snapshot;
  duplicate.entries.push({ ...duplicate.entries[0] });
  assert.equal(validateOfflineOutboxSnapshot(duplicate), false);

  const inconsistent = JSON.parse(JSON.stringify(queued.snapshot)) as typeof queued.snapshot;
  inconsistent.entries[0].status = 'confirmed';
  inconsistent.entries[0].serverReceiptId = undefined;
  assert.equal(validateOfflineOutboxSnapshot(inconsistent), false);
});

test('offline RECOIN outbox rejects string amounts instead of coercing financial values', () => {
  const result = enqueueForAuthenticatedActor(createOfflineOutboxSnapshot(), 'user-A', {
    transactionId: 'snapshot-validation-recoin-001',
    operation: 'recoin_transfer',
    endpoint: '/api/economy/transfer',
    method: 'POST',
    payload: { to_wallet_id: 'wallet-treasury', amount: '25', note: 'must be numeric' } as unknown as Record<string, unknown>,
  });
  assert.equal(result.ok, false);
  if (result.ok) throw new Error('String-valued RECOIN amount must fail closed.');
});

test('offline outbox canonical JSON rejects sparse arrays and preserves quarantine validation', () => {
  const sparse: unknown[] = [];
  sparse.length = 2;
  sparse[1] = 'value';
  const invalidArray = enqueueForAuthenticatedActor(createOfflineOutboxSnapshot(), 'user-A', {
    transactionId: 'snapshot-validation-sparse-001',
    operation: 'descendant_create',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { items: sparse },
  });
  assert.equal(invalidArray.ok, false);

  const quarantined = quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), [
    { id: 'legacy-row-1', payload: { safe: true } },
  ], '2026-12-10T00:00:00.000Z');
  assert.equal(validateOfflineOutboxSnapshot(quarantined), true);
  const corruptQuarantine = JSON.parse(JSON.stringify(quarantined)) as typeof quarantined;
  corruptQuarantine.quarantinedLegacy[0].reason = 'not-a-valid-reason' as never;
  assert.equal(validateOfflineOutboxSnapshot(corruptQuarantine), false);
  assert.throws(() => quarantineLegacyOfflineEntries(corruptQuarantine, []), /invalid/);
});
