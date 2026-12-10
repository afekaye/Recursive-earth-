import type { OfflineMutation } from '../types/recursiveEarth';

const DB_NAME = 'recursive_earth_offline_v1';
const DB_VERSION = 2;
const STORE_SNAPSHOTS = 'snapshots';
const STORE_QUEUE = 'mutation_queue';
const STORE_ACCOUNT_QUEUE = 'account_mutation_queue';

interface OfflineSnapshotRecord<T = unknown> {
  key: string;
  data: T;
  saved_at: string;
}

export type OfflineSnapshotReadResult<T> =
  | { status: 'found'; data: T; saved_at: string }
  | { status: 'missing' }
  | { status: 'unavailable'; message: string };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Browser storage is unavailable.';
}

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this environment.'));
      return;
    }

    const req = indexedDB.open(DB_NAME, DB_VERSION);
    let settled = false;

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
        db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_QUEUE)) {
        db.createObjectStore(STORE_QUEUE, { keyPath: 'id' });
      }
      // Keep legacy unscoped records intact; never infer or assign their owner.
      if (!db.objectStoreNames.contains(STORE_ACCOUNT_QUEUE)) {
        const accountQueue = db.createObjectStore(STORE_ACCOUNT_QUEUE, { keyPath: ['account_id', 'id'] });
        accountQueue.createIndex('by_account', 'account_id', { unique: false });
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      if (settled) {
        db.close();
        return;
      }
      settled = true;
      db.onversionchange = () => db.close();
      resolve(db);
    };

    req.onerror = () => {
      if (settled) return;
      settled = true;
      reject(req.error ?? new Error('Unable to open IndexedDB.'));
    };

    req.onblocked = () => {
      if (settled) return;
      settled = true;
      reject(new Error('Opening IndexedDB was blocked by another connection.'));
    };
  });
}

async function withOfflineDb<T>(work: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openOfflineDb();
  try {
    return await work(db);
  } finally {
    db.close();
  }
}

function readStoreValue<T>(
  db: IDBDatabase,
  storeName: string,
  createRequest: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const request = createRequest(tx.objectStore(storeName));
    let value!: T;
    let settled = false;

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error instanceof Error ? error : new Error('IndexedDB read failed.'));
    };

    request.onsuccess = () => {
      value = request.result;
    };
    request.onerror = () => fail(request.error);
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    tx.onerror = () => fail(tx.error);
    tx.onabort = () => fail(tx.error ?? new Error('IndexedDB read transaction aborted.'));
  });
}

function writeStore(
  db: IDBDatabase,
  storeName: string,
  write: (store: IDBObjectStore) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    let settled = false;

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error instanceof Error ? error : new Error('IndexedDB write failed.'));
    };

    try {
      write(tx.objectStore(storeName));
    } catch (error) {
      fail(error);
      try {
        tx.abort();
      } catch {
        // The transaction may already have completed or aborted.
      }
      return;
    }

    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    tx.onerror = () => fail(tx.error);
    tx.onabort = () => fail(tx.error ?? new Error('IndexedDB write transaction aborted.'));
  });
}

export async function saveOfflineSnapshot(key: string, data: unknown): Promise<boolean> {
  try {
    await withOfflineDb((db) =>
      writeStore(db, STORE_SNAPSHOTS, (store) => {
        store.put({ key, data, saved_at: new Date().toISOString() });
      })
    );
    return true;
  } catch {
    return false;
  }
}

export async function loadOfflineSnapshot<T>(key: string): Promise<OfflineSnapshotReadResult<T>> {
  try {
    const record = await withOfflineDb((db) =>
      readStoreValue<OfflineSnapshotRecord<T> | undefined>(
        db,
        STORE_SNAPSHOTS,
        (store) => store.get(key)
      )
    );

    if (!record) return { status: 'missing' };
    if (
      !Object.prototype.hasOwnProperty.call(record, 'data') ||
      typeof record.saved_at !== 'string'
    ) {
      return { status: 'unavailable', message: 'The stored offline snapshot is malformed.' };
    }

    return { status: 'found', data: record.data, saved_at: record.saved_at };
  } catch (error) {
    return { status: 'unavailable', message: errorMessage(error) };
  }
}

export async function enqueueOfflineMutation(mutation: OfflineMutation): Promise<void> {
  if (typeof mutation.account_id !== 'string' || !mutation.account_id.trim()) {
    throw new Error('An authenticated account_id is required for offline mutations.');
  }
  await withOfflineDb((db) =>
    writeStore(db, STORE_ACCOUNT_QUEUE, (store) => {
      store.put(mutation);
    })
  );
}

export function sortOfflineMutations(mutations: OfflineMutation[]): OfflineMutation[] {
  return [...mutations].sort(
    (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
  );
}

export async function listOfflineMutations(accountId: string): Promise<OfflineMutation[] | null> {
  if (typeof accountId !== 'string' || !accountId.trim()) return null;
  try {
    const mutations = await withOfflineDb((db) =>
      readStoreValue<OfflineMutation[]>(db, STORE_ACCOUNT_QUEUE, (store) => store.index('by_account').getAll(accountId))
    );
    return sortOfflineMutations(mutations ?? []);
  } catch {
    return null;
  }
}

export async function countLegacyOfflineMutations(): Promise<number | null> {
  try {
    return await withOfflineDb((db) => readStoreValue<number>(db, STORE_QUEUE, (store) => store.count()));
  } catch {
    return null;
  }
}

export async function clearOfflineMutation(accountId: string, id: string): Promise<void> {
  if (!accountId.trim() || !id.trim()) throw new Error('Account and mutation IDs are required.');
  await withOfflineDb((db) =>
    writeStore(db, STORE_ACCOUNT_QUEUE, (store) => { store.delete([accountId, id]); })
  );
}

export async function updateOfflineMutation(accountId: string, mutation: OfflineMutation): Promise<void> {
  if (!accountId.trim() || mutation.account_id !== accountId) {
    throw new Error('Offline mutation account scope mismatch.');
  }
  await withOfflineDb((db) =>
    writeStore(db, STORE_ACCOUNT_QUEUE, (store) => { store.put(mutation); })
  );
}
