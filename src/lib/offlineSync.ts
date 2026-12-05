import type { OfflineMutation } from '../types/recursiveEarth';

const DB_NAME = 'recursive_earth_offline_v1';
const DB_VERSION = 1;
const STORE_SNAPSHOTS = 'snapshots';
const STORE_QUEUE = 'mutation_queue';

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
        db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_QUEUE)) {
        db.createObjectStore(STORE_QUEUE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveOfflineSnapshot(key: string, data: unknown): Promise<boolean> {
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
      tx.objectStore(STORE_SNAPSHOTS).put({
        key,
        data,
        saved_at: new Date().toISOString(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch {
    // Report persistence failure so the application does not imply that an offline copy exists.
    return false;
  }
}

export type OfflineSnapshotReadResult<T> =
  | { status: 'loaded'; data: T; saved_at: string }
  | { status: 'missing' }
  | { status: 'unavailable'; message: string };

export async function readOfflineSnapshot<T>(key: string): Promise<OfflineSnapshotReadResult<T>> {
  if (typeof indexedDB === 'undefined') {
    return { status: 'unavailable', message: 'IndexedDB is not available in this environment.' };
  }

  try {
    const db = await openOfflineDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readonly');
      const req = tx.objectStore(STORE_SNAPSHOTS).get(key);
      req.onsuccess = () => {
        if (req.result) {
          resolve({
            status: 'loaded',
            data: req.result.data as T,
            saved_at: req.result.saved_at as string,
          });
        } else {
          resolve({ status: 'missing' });
        }
      };
      req.onerror = () => reject(req.error);
      tx.onerror = () => reject(tx.error);
    });
  } catch (error) {
    return {
      status: 'unavailable',
      message: error instanceof Error ? error.message : 'IndexedDB snapshot storage is unavailable.',
    };
  }
}

// Backward-compatible nullable reader for existing callers. New recovery-sensitive
// callers should use readOfflineSnapshot so missing data is distinguishable from
// unavailable storage and cannot accidentally trigger an empty overwrite.
export async function loadOfflineSnapshot<T>(key: string): Promise<{ data: T; saved_at: string } | null> {
  const result = await readOfflineSnapshot<T>(key);
  return result.status === 'loaded'
    ? { data: result.data, saved_at: result.saved_at }
    : null;
}

export async function enqueueOfflineMutation(mutation: OfflineMutation): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_QUEUE, 'readwrite');
    tx.objectStore(STORE_QUEUE).put(mutation);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function sortOfflineMutations(mutations: OfflineMutation[]): OfflineMutation[] {
  return [...mutations].sort(
    (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
  );
}

export async function listOfflineMutations(): Promise<OfflineMutation[] | null> {
  try {
    const db = await openOfflineDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_QUEUE, 'readonly');
      const req = tx.objectStore(STORE_QUEUE).getAll();
      req.onsuccess = () => resolve(sortOfflineMutations((req.result as OfflineMutation[]) || []));
      req.onerror = () => reject(req.error);
    });
  } catch {
    // null distinguishes an unreadable queue from a genuinely empty queue.
    return null;
  }
}

export async function clearOfflineMutation(id: string): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_QUEUE, 'readwrite');
    tx.objectStore(STORE_QUEUE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function updateOfflineMutation(mutation: OfflineMutation): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_QUEUE, 'readwrite');
    tx.objectStore(STORE_QUEUE).put(mutation);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

