import assert from 'node:assert/strict';
import test from 'node:test';
import {
  listOfflineMutations,
  loadOfflineSnapshot,
  saveOfflineSnapshot,
  sortOfflineMutations,
  validateOfflineReconcileResults,
} from '../src/lib/offlineSync';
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


test('offline reconciliation accepts only a complete one-to-one acknowledgement set', () => {
  const queued = [
    { id: 'mutation-1', endpoint: '/api/descendants', method: 'POST', payload: {}, created_at: '2026-01-01T00:00:00.000Z', label: 'one' },
    { id: 'mutation-2', endpoint: '/api/descendants', method: 'PATCH', payload: {}, created_at: '2026-01-01T00:00:01.000Z', label: 'two' },
  ] as OfflineMutation[];
  const valid = validateOfflineReconcileResults(queued, [
    { id: 'mutation-1', transaction_id: 'mutation-1', status: 'applied', message: 'Applied', current_revision: 8 },
    { id: 'mutation-2', transaction_id: 'mutation-2', status: 'already_applied_idempotent', message: 'Already applied', current_revision: 9 },
  ]);
  assert.equal(valid.ok, true);
});

test('offline reconciliation rejects incomplete, duplicate, extra, and malformed acknowledgements', () => {
  const queued = [
    { id: 'mutation-1', endpoint: '/api/descendants', method: 'POST', payload: {}, created_at: '2026-01-01T00:00:00.000Z', label: 'one' },
    { id: 'mutation-2', endpoint: '/api/descendants', method: 'PATCH', payload: {}, created_at: '2026-01-01T00:00:01.000Z', label: 'two' },
  ] as OfflineMutation[];

  assert.equal(validateOfflineReconcileResults(queued, [
    { id: 'mutation-1', transaction_id: 'mutation-1', status: 'applied', message: 'Applied', current_revision: 8 },
  ]).ok, false);

  assert.equal(validateOfflineReconcileResults(queued, [
    { id: 'mutation-1', status: 'applied', message: 'Applied' },
    { id: 'mutation-1', transaction_id: 'mutation-1', status: 'applied', message: 'Duplicate', current_revision: 8 },
  ]).ok, false);

  assert.equal(validateOfflineReconcileResults(queued, [
    { id: 'mutation-1', status: 'applied', message: 'Applied' },
    { id: 'unexpected', transaction_id: 'unexpected', status: 'applied', message: 'Unexpected', current_revision: 8 },
  ]).ok, false);

  assert.equal(validateOfflineReconcileResults(queued, [
    { id: 'mutation-1', transaction_id: 'mutation-1', status: 'unknown', message: 'Invalid status', current_revision: 8 },
    { id: 'mutation-2', transaction_id: 'mutation-2', status: 'applied', message: 'Applied', current_revision: 9 },
  ]).ok, false);
});

test('offline acknowledgement rejects missing or mismatched transaction identities', () => {
  const queued = [{ id: 'local-id', transaction_id: 'server-tx-1', endpoint: '/api/descendants', method: 'POST', payload: {}, created_at: '2026-01-01T00:00:00.000Z', label: 'one' }] as OfflineMutation[];
  assert.equal(validateOfflineReconcileResults(queued, [
    { id: 'local-id', status: 'applied', message: 'missing tx', current_revision: 1 },
  ]).ok, false);
  assert.equal(validateOfflineReconcileResults(queued, [
    { id: 'local-id', transaction_id: 'other-tx', status: 'applied', message: 'wrong tx', current_revision: 1 },
  ]).ok, false);
  assert.equal(validateOfflineReconcileResults(queued, [
    { id: 'local-id', transaction_id: 'server-tx-1', status: 'applied', message: 'correct tx', current_revision: 1 },
  ]).ok, true);
});

test('offline acknowledgement rejects malformed revisions and whitespace identities', () => {
  const queued = [{ id: 'local-id', endpoint: '/api/descendants', method: 'POST', payload: {}, created_at: '2026-01-01T00:00:00.000Z', label: 'one' }] as OfflineMutation[];
  for (const revision of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '2']) {
    assert.equal(validateOfflineReconcileResults(queued, [
      { id: 'local-id', transaction_id: 'local-id', status: 'applied', message: 'bad revision', current_revision: revision },
    ]).ok, false);
  }
  assert.equal(validateOfflineReconcileResults([{ ...queued[0], id: ' local-id ' }], [
    { id: ' local-id ', transaction_id: ' local-id ', status: 'applied', message: 'bad id', current_revision: 1 },
  ]).ok, false);
});
