import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';

function openDatabase(name: string, version: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed.'));
    request.onblocked = () => reject(new Error('IndexedDB upgrade was unexpectedly blocked.'));
    request.onsuccess = () => resolve(request.result);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('mutation_queue')) {
        db.createObjectStore('mutation_queue', { keyPath: 'id' });
      }
      if (version >= 2 && !db.objectStoreNames.contains('account_mutation_queue')) {
        const scoped = db.createObjectStore('account_mutation_queue', {
          keyPath: ['account_id', 'id'],
        });
        scoped.createIndex('by_account', 'account_id', { unique: false });
      }
    };
  });
}

function requestValue<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted.'));
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
  });
}

test('IndexedDB harness preserves legacy queue records through a version upgrade and reopen', async () => {
  const name = `recursive-earth-upgrade-${crypto.randomUUID()}`;
  const v1 = await openDatabase(name, 1);
  const legacy = {
    id: 'legacy-entry-1',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'legacy, do not reassign' },
    created_at: '2026-12-10T00:00:00.000Z',
  };
  const write = v1.transaction('mutation_queue', 'readwrite');
  write.objectStore('mutation_queue').put(legacy);
  await transactionDone(write);
  v1.close();

  const v2 = await openDatabase(name, 2);
  assert.equal(v2.objectStoreNames.contains('mutation_queue'), true);
  assert.equal(v2.objectStoreNames.contains('account_mutation_queue'), true);
  const read = v2.transaction('mutation_queue', 'readonly');
  assert.deepEqual(await requestValue(read.objectStore('mutation_queue').get(legacy.id)), legacy);
  await transactionDone(read);
  v2.close();

  const reopened = await openDatabase(name, 2);
  const verify = reopened.transaction('mutation_queue', 'readonly');
  assert.deepEqual(await requestValue(verify.objectStore('mutation_queue').get(legacy.id)), legacy);
  await transactionDone(verify);
  reopened.close();
  await requestValue(indexedDB.deleteDatabase(name));
});

test('IndexedDB harness supports account-scoped compound keys and account index isolation', async () => {
  const name = `recursive-earth-account-queue-${crypto.randomUUID()}`;
  const db = await openDatabase(name, 2);
  const tx = db.transaction('account_mutation_queue', 'readwrite');
  const queue = tx.objectStore('account_mutation_queue');
  queue.put({ account_id: 'account-A', id: 'same-id', label: 'A entry' });
  queue.put({ account_id: 'account-B', id: 'same-id', label: 'B entry' });
  await transactionDone(tx);

  const read = db.transaction('account_mutation_queue', 'readonly');
  const byAccount = read.objectStore('account_mutation_queue').index('by_account');
  const accountA = await requestValue(byAccount.getAll('account-A'));
  const accountB = await requestValue(byAccount.getAll('account-B'));
  assert.deepEqual(accountA.map((entry) => entry.label), ['A entry']);
  assert.deepEqual(accountB.map((entry) => entry.label), ['B entry']);
  await transactionDone(read);
  db.close();
  await requestValue(indexedDB.deleteDatabase(name));
});
