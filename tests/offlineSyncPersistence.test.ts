import assert from 'node:assert/strict';
import test from 'node:test';
import { getOfflineQueueReadStatus, listOfflineMutations, loadOfflineSnapshot, saveOfflineSnapshot, sortOfflineMutations } from '../src/lib/offlineSync';
import type { OfflineMutation } from '../src/types/recursiveEarth';

test('offline queue read status distinguishes unavailable storage from an empty queue', () => {
  assert.equal(getOfflineQueueReadStatus(null), 'unavailable');
  assert.equal(getOfflineQueueReadStatus([]), 'empty');
  assert.equal(getOfflineQueueReadStatus([{
    id: 'pending', endpoint: '/api/descendants', method: 'POST', payload: {},
    created_at: '2026-01-01T00:00:00.000Z', label: 'pending',
  } as OfflineMutation]), 'pending');
  assert.equal(getOfflineQueueReadStatus([{
    id: 'conflict', endpoint: '/api/descendants', method: 'POST', payload: {},
    created_at: '2026-01-01T00:00:00.000Z', label: 'conflict', status: 'conflict_review',
  } as OfflineMutation]), 'conflict_review');
  assert.equal(getOfflineQueueReadStatus([{
    id: 'retry', endpoint: '/api/descendants', method: 'POST', payload: {},
    created_at: '2026-01-01T00:00:00.000Z', label: 'retry', status: 'retry_required',
  } as OfflineMutation]), 'retry_required');
});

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
