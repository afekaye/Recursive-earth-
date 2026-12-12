import assert from 'node:assert/strict';
import test from 'node:test';
import 'fake-indexeddb/auto';
import { clearOfflineMutation, countLegacyOfflineMutations, enqueueOfflineMutation, listOfflineMutations, loadOfflineSnapshot, saveOfflineSnapshot, sortOfflineMutations, updateOfflineMutation } from '../src/lib/offlineSync';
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

    const queued = await listOfflineMutations('account-test');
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
      account_id: 'account-test',
      id: 'later',
      endpoint: '/api/descendants',
      method: 'POST',
      payload: {},
      created_at: '2026-01-01T00:00:02.000Z',
      label: 'later',
    },
    {
      account_id: 'account-test',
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


test('account-scoped queue isolates same IDs and preserves unscoped legacy records', async () => {
  const dbName = 'recursive_earth_offline_v1';
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(dbName);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Test database deletion was blocked.'));
  });

  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(dbName, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('snapshots', { keyPath: 'key' });
      db.createObjectStore('mutation_queue', { keyPath: 'id' });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('mutation_queue', 'readwrite');
      tx.objectStore('mutation_queue').put({
        id: 'legacy-unscoped',
        endpoint: '/api/descendants',
        method: 'POST',
        payload: { name: 'do-not-reassign' },
        created_at: '2026-01-01T00:00:00.000Z',
        label: 'legacy',
      });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  });

  const makeMutation = (account_id: string): OfflineMutation => ({
    account_id,
    id: 'shared-mutation-id',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { account_id },
    created_at: '2026-01-02T00:00:00.000Z',
    label: account_id,
    status: 'pending',
  });

  await enqueueOfflineMutation(makeMutation('account-A'));
  await enqueueOfflineMutation(makeMutation('account-B'));

  assert.equal(await countLegacyOfflineMutations(), 1, 'legacy queue must remain held and unchanged');
  const legacyRecord = await new Promise<{ id: string; payload: unknown }>((resolve, reject) => {
    const request = indexedDB.open(dbName);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('mutation_queue', 'readonly');
      const get = tx.objectStore('mutation_queue').get('legacy-unscoped');
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
      tx.oncomplete = () => db.close();
      tx.onerror = () => reject(tx.error);
    };
  });
  assert.deepEqual(legacyRecord, {
    id: 'legacy-unscoped',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'do-not-reassign' },
    created_at: '2026-01-01T00:00:00.000Z',
    label: 'legacy',
  }, 'legacy record must remain unchanged');
  assert.deepEqual((await listOfflineMutations('account-A'))?.map((item) => item.account_id), ['account-A']);
  assert.deepEqual((await listOfflineMutations('account-B'))?.map((item) => item.account_id), ['account-B']);

  await updateOfflineMutation('account-A', { ...makeMutation('account-A'), status: 'retry_required' });
  assert.equal((await listOfflineMutations('account-A'))?.[0].status, 'retry_required');
  assert.equal((await listOfflineMutations('account-B'))?.[0].status, 'pending');

  await clearOfflineMutation('account-A', 'shared-mutation-id');
  assert.deepEqual(await listOfflineMutations('account-A'), []);
  assert.equal((await listOfflineMutations('account-B'))?.length, 1, 'clearing A must not clear B with the same mutation ID');
  assert.equal(await countLegacyOfflineMutations(), 1, 'legacy queue remains untouched after account operations');

  // Reopening through the public API proves records survive connection closure.
  assert.equal((await listOfflineMutations('account-B'))?.[0].account_id, 'account-B');
});
