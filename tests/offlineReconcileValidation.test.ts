import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OFFLINE_RECONCILE_LIMITS,
  validateOfflineReconcileBatch,
} from '../server/offlineReconcileValidation';

function mutation(overrides: Record<string, unknown> = {}) {
  return {
    id: 'mutation-1',
    transaction_id: 'transaction-1',
    endpoint: '/api/descendants',
    method: 'POST',
    base_revision: 1,
    payload: { name: 'Offline Node', purpose: 'Bounded test fixture' },
    created_at: '2026-12-11T00:00:00.000Z',
    label: 'Create offline node',
    ...overrides,
  };
}

test('accepts a valid bounded reconciliation batch', () => {
  const result = validateOfflineReconcileBatch([mutation()]);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.mutations.length, 1);
    assert.ok(result.batchBytes > 0);
    assert.ok(result.batchBytes <= OFFLINE_RECONCILE_LIMITS.maxBatchBytes);
  }
});

test('rejects empty, non-array, and over-count batches before store invocation', () => {
  assert.equal(validateOfflineReconcileBatch(null).ok, false);
  assert.equal(validateOfflineReconcileBatch([]).ok, false);
  const tooMany = Array.from({ length: OFFLINE_RECONCILE_LIMITS.maxMutations + 1 }, (_, i) =>
    mutation({ id: `id-${i}`, transaction_id: `tx-${i}` }),
  );
  const result = validateOfflineReconcileBatch(tooMany);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'BATCH_TOO_LARGE');
});

test('rejects duplicate mutation IDs and transaction IDs atomically', () => {
  const duplicateId = validateOfflineReconcileBatch([
    mutation(),
    mutation({ transaction_id: 'transaction-2' }),
  ]);
  assert.equal(duplicateId.ok, false);

  const duplicateTransaction = validateOfflineReconcileBatch([
    mutation(),
    mutation({ id: 'mutation-2' }),
  ]);
  assert.equal(duplicateTransaction.ok, false);
});

test('rejects unsupported endpoint, method, malformed payload, and invalid revision', () => {
  for (const item of [
    mutation({ endpoint: '/api/owner/users' }),
    mutation({ method: 'DELETE' }),
    mutation({ payload: [] }),
    mutation({ payload: null }),
    mutation({ base_revision: -1 }),
    mutation({ base_revision: Number.MAX_SAFE_INTEGER + 1 }),
  ]) {
    assert.equal(validateOfflineReconcileBatch([item]).ok, false);
  }
});

test('rejects an oversized individual mutation', () => {
  const result = validateOfflineReconcileBatch([
    mutation({ payload: { description: 'x'.repeat(OFFLINE_RECONCILE_LIMITS.maxMutationBytes) } }),
  ]);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'MUTATION_TOO_LARGE');
});

test('rejects aggregate payload over the batch byte budget before returning any mutations', () => {
  const payload = 'x'.repeat(100 * 1024);
  const items = Array.from({ length: 11 }, (_, i) =>
    mutation({
      id: `id-${i}`,
      transaction_id: `tx-${i}`,
      payload: { description: payload },
    }),
  );
  const result = validateOfflineReconcileBatch(items);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'BATCH_TOO_LARGE');
});

test('accepts the maximum-count boundary when payload sizes fit', () => {
  const items = Array.from({ length: OFFLINE_RECONCILE_LIMITS.maxMutations }, (_, i) =>
    mutation({ id: `id-${i}`, transaction_id: `tx-${i}` }),
  );
  const result = validateOfflineReconcileBatch(items);
  assert.equal(result.ok, true);
});
