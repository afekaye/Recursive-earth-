import type { OfflineMutation } from '../types/recursiveEarth';

const DB_NAME = 'recursive_earth_offline_v1';
const DB_VERSION = 1;
const STORE_SNAPSHOTS = 'snapshots';
const STORE_QUEUE = 'mutation_queue';
const DRAFT_KEY_PREFIX = 'draft:v1:';
const MAX_DRAFT_BYTES = 2 * 1024 * 1024;

interface SnapshotRecord<T = unknown> {
  key: string;
  data: T;
  saved_at: string;
  schema_version?: number;
}

export type OfflineSnapshotReadResult<T> =
  | { status: 'found'; data: T; saved_at: string }
  | { status: 'missing' }
  | { status: 'unavailable'; message: string };

export type OfflineDraftReadResult<T> =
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
      readStoreValue<SnapshotRecord<T> | undefined>(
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
  await withOfflineDb((db) =>
    writeStore(db, STORE_QUEUE, (store) => {
      store.put(mutation);
    })
  );
}

export function sortOfflineMutations(mutations: OfflineMutation[]): OfflineMutation[] {
  return [...mutations].sort(
    (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
  );
}

export async function listOfflineMutations(): Promise<OfflineMutation[] | null> {
  try {
    const mutations = await withOfflineDb((db) =>
      readStoreValue<OfflineMutation[]>(db, STORE_QUEUE, (store) => store.getAll())
    );
    return sortOfflineMutations(mutations ?? []);
  } catch {
    return null;
  }
}

export async function clearOfflineMutation(id: string): Promise<void> {
  await withOfflineDb((db) =>
    writeStore(db, STORE_QUEUE, (store) => {
      store.delete(id);
    })
  );
}

export async function updateOfflineMutation(mutation: OfflineMutation): Promise<void> {
  await withOfflineDb((db) =>
    writeStore(db, STORE_QUEUE, (store) => {
      store.put(mutation);
    })
  );
}

/**
 * Draft snapshots are separate from the mutation queue: saving a draft never
 * means an operation is authorized, submitted or synchronized. A conservative
 * UTF-8 byte cap limits storage growth.
 */
export async function saveOfflineDraft(
  key: string,
  data: unknown
): Promise<{ ok: boolean; saved_at: string }> {
  const saved_at = new Date().toISOString();
  try {
    const serialized = JSON.stringify(data);
    if (new TextEncoder().encode(serialized).byteLength > MAX_DRAFT_BYTES) {
      return { ok: false, saved_at };
    }
    await withOfflineDb((db) =>
      writeStore(db, STORE_SNAPSHOTS, (store) => {
        store.put({
          key: DRAFT_KEY_PREFIX + key,
          data,
          saved_at,
          schema_version: 1,
        });
      })
    );
    return { ok: true, saved_at };
  } catch {
    return { ok: false, saved_at };
  }
}

export async function loadOfflineDraft<T>(key: string): Promise<OfflineDraftReadResult<T>> {
  try {
    const record = await withOfflineDb((db) =>
      readStoreValue<SnapshotRecord<T> | undefined>(
        db,
        STORE_SNAPSHOTS,
        (store) => store.get(DRAFT_KEY_PREFIX + key)
      )
    );
    if (!record) return { status: 'missing' };
    if (
      record.schema_version !== 1 ||
      !Object.prototype.hasOwnProperty.call(record, 'data') ||
      typeof record.saved_at !== 'string'
    ) {
      return { status: 'unavailable', message: 'The stored draft is malformed or uses an unsupported schema.' };
    }
    return { status: 'found', data: record.data, saved_at: record.saved_at };
  } catch (error) {
    return { status: 'unavailable', message: errorMessage(error) };
  }
}

export async function deleteOfflineDraft(key: string): Promise<void> {
  await withOfflineDb((db) =>
    writeStore(db, STORE_SNAPSHOTS, (store) => {
      store.delete(DRAFT_KEY_PREFIX + key);
    })
  );
}
