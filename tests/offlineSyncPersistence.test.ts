import assert from 'node:assert/strict';
import test from 'node:test';
import { listOfflineMutations, loadOfflineSnapshot, requiresOfflineMutationReview, saveOfflineSnapshot, sortOfflineMutations, validateOfflineMutationAcknowledgements } from '../src/lib/offlineSync';
import type { OfflineMutation } from '../src/types/recursiveEarth';

test('offline snapshot persistence reports unavailable browser storage instead of claiming success', async () => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');

  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: undefined,
  });

  try {
    const saved = await saveOfflineSnapshot('snapshot-storage-unavailable', { value: 'preserve' });
    assert.equal(saved, false, 'storage failure must be visible to the caller');

    const loaded = await loadOfflineSnapshot('snapshot-storage-unavailable');
    assert.equal(loaded.status, 'unavailable', 'unavailable storage must be distinguishable from a missing snapshot');

    const queued = await listOfflineMutations();
    assert.equal(queued, null, 'an unreadable queue must not be mistaken for a genuinely empty queue');
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(globalThis, 'indexedDB', originalDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'indexedDB');
    }
  }
});

test('offline queue entries are replayed in creation order, not random IndexedDB key order', () => {
  const queued = [
    {
      id: 'later',
      endpoint: '/api/descendants',
      method: 'POST',
      payload: {},
      created_at: '2026-01-01T00:00:02.000Z',
      label: 'later',
    },
    {
      id: 'earlier',
      endpoint: '/api/descendants',
      method: 'POST',
      payload: {},
      created_at: '2026-01-01T00:00:01.000Z',
      label: 'earlier',
    },
  ] as OfflineMutation[];

  assert.deepEqual(sortOfflineMutations(queued).map((item) => item.id), ['earlier', 'later']);
});


test('offline reconciliation accepts only a complete, exact acknowledgement batch', () => {
  const queued = [
    {
      id: 'mutation-a',
      transaction_id: 'transaction-a',
      endpoint: '/api/descendants',
      method: 'POST',
      payload: {},
      created_at: '2026-01-01T00:00:01.000Z',
      label: 'first',
    },
    {
      id: 'mutation-b',
      transaction_id: 'transaction-b',
      endpoint: '/api/descendants',
      method: 'POST',
      payload: {},
      created_at: '2026-01-01T00:00:02.000Z',
      label: 'second',
    },
  ] as OfflineMutation[];
  const acknowledgements = [
    { id: 'mutation-b', transaction_id: 'transaction-b', status: 'applied', message: 'saved' },
    { id: 'mutation-a', transaction_id: 'transaction-a', status: 'already_applied_idempotent', message: 'already saved' },
  ];

  assert.deepEqual(validateOfflineMutationAcknowledgements(queued, acknowledgements), { valid: true });
});

test('offline reconciliation rejects missing, extra, duplicate, malformed and mismatched acknowledgements', () => {
  const queued = [
    {
      id: 'mutation-a',
      transaction_id: 'transaction-a',
      endpoint: '/api/descendants',
      method: 'POST',
      payload: {},
      created_at: '2026-01-01T00:00:01.000Z',
      label: 'first',
    },
  ] as OfflineMutation[];
  const valid = [{ id: 'mutation-a', transaction_id: 'transaction-a', status: 'applied', message: 'saved' }];

  assert.equal(validateOfflineMutationAcknowledgements(queued, null).valid, false);
  assert.equal(validateOfflineMutationAcknowledgements(queued, []).valid, false);
  assert.equal(validateOfflineMutationAcknowledgements(queued, [...valid, ...valid]).valid, false);
  assert.equal(
    validateOfflineMutationAcknowledgements(queued, [{ ...valid[0], transaction_id: 'wrong-transaction' }]).valid,
    false
  );
  assert.equal(validateOfflineMutationAcknowledgements(queued, [{ ...valid[0], id: 'unknown-id' }]).valid, false);
  assert.equal(validateOfflineMutationAcknowledgements(queued, [{ id: 'mutation-a' }]).valid, false);
  assert.equal(validateOfflineMutationAcknowledgements(queued, ['not-an-object']).valid, false);
});

test('offline reconciliation rejects duplicate queued IDs and transaction IDs', () => {
  const base = {
    endpoint: '/api/descendants',
    method: 'POST' as const,
    payload: {},
    created_at: '2026-01-01T00:00:01.000Z',
    label: 'queued',
  };
  const duplicateIds = [
    { ...base, id: 'same', transaction_id: 'tx-a' },
    { ...base, id: 'same', transaction_id: 'tx-b' },
  ] as OfflineMutation[];
  const duplicateTransactions = [
    { ...base, id: 'one', transaction_id: 'same-tx' },
    { ...base, id: 'two', transaction_id: 'same-tx' },
  ] as OfflineMutation[];

  assert.equal(validateOfflineMutationAcknowledgements(duplicateIds, []).valid, false);
  assert.equal(validateOfflineMutationAcknowledgements(duplicateTransactions, []).valid, false);
});

test('unauthorized offline acknowledgements require manual review', () => {
  assert.equal(requiresOfflineMutationReview('conflict_review'), true);
  assert.equal(requiresOfflineMutationReview('rejected_unauthorized'), true);
  assert.equal(requiresOfflineMutationReview('error'), false);
  assert.equal(requiresOfflineMutationReview('applied'), false);
});
