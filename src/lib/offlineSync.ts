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

export async function saveOfflineSnapshot(key: string, data: unknown): Promise<void> {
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
  } catch {
    // IndexedDB unavailable in restricted environments
  }
}

export async function loadOfflineSnapshot<T>(key: string): Promise<{ data: T; saved_at: string } | null> {
  try {
    const db = await openOfflineDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readonly');
      const req = tx.objectStore(STORE_SNAPSHOTS).get(key);
      req.onsuccess = () => {
        if (req.result) {
          resolve({ data: req.result.data as T, saved_at: req.result.saved_at as string });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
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

export async function listOfflineMutations(): Promise<OfflineMutation[]> {
  try {
    const db = await openOfflineDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_QUEUE, 'readonly');
      const req = tx.objectStore(STORE_QUEUE).getAll();
      req.onsuccess = () => resolve((req.result as OfflineMutation[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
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


/**
 * Draft snapshots are intentionally separate from the mutation queue: saving a
 * draft never means that an operation is authorized, submitted or synchronized.
 * A conservative size cap avoids exhausting browser storage with large payloads.
 */
const DRAFT_KEY_PREFIX = 'draft:v1:';
const MAX_DRAFT_BYTES = 2 * 1024 * 1024;

export async function saveOfflineDraft(
  key: string,
  data: unknown
): Promise<{ ok: boolean; saved_at: string }> {
  const saved_at = new Date().toISOString();
  try {
    const serialized = JSON.stringify(data);
    if (serialized.length > MAX_DRAFT_BYTES) return { ok: false, saved_at };
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
      tx.objectStore(STORE_SNAPSHOTS).put({
        key: DRAFT_KEY_PREFIX + key,
        data,
        saved_at,
        schema_version: 1,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Draft persistence aborted.'));
    });
    return { ok: true, saved_at };
  } catch {
    return { ok: false, saved_at };
  }
}

export async function loadOfflineDraft<T>(
  key: string
): Promise<{ data: T; saved_at: string } | null> {
  try {
    const db = await openOfflineDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readonly');
      const req = tx.objectStore(STORE_SNAPSHOTS).get(DRAFT_KEY_PREFIX + key);
      req.onsuccess = () => {
        if (req.result && req.result.schema_version === 1) {
          resolve({ data: req.result.data as T, saved_at: req.result.saved_at as string });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function deleteOfflineDraft(key: string): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
    tx.objectStore(STORE_SNAPSHOTS).delete(DRAFT_KEY_PREFIX + key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Draft deletion aborted.'));
  });
}

/**
 * Draft snapshots are separate from the mutation queue: saving a draft never
 * means an operation is authorized, submitted or synchronized.
 * A conservative size cap avoids exhausting browser storage with large payloads.
 */
const DRAFT_KEY_PREFIX = 'draft:v1:';
const MAX_DRAFT_BYTES = 2 * 1024 * 1024;

export async function saveOfflineDraft(
  key: string,
  data: unknown
): Promise<{ ok: boolean; saved_at: string }> {
  const saved_at = new Date().toISOString();
  try {
    const serialized = JSON.stringify(data);
    if (serialized.length > MAX_DRAFT_BYTES) return { ok: false, saved_at };
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
      tx.objectStore(STORE_SNAPSHOTS).put({
        key: DRAFT_KEY_PREFIX + key,
        data,
        saved_at,
        schema_version: 1,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Draft persistence aborted.'));
    });
    return { ok: true, saved_at };
  } catch {
    return { ok: false, saved_at };
  }
}

export async function loadOfflineDraft<T>(
  key: string
): Promise<{ data: T; saved_at: string } | null> {
  try {
    const db = await openOfflineDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readonly');
      const req = tx.objectStore(STORE_SNAPSHOTS).get(DRAFT_KEY_PREFIX + key);
      req.onsuccess = () => {
        if (req.result && req.result.schema_version === 1) {
          resolve({ data: req.result.data as T, saved_at: req.result.saved_at as string });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function deleteOfflineDraft(key: string): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
    tx.objectStore(STORE_SNAPSHOTS).delete(DRAFT_KEY_PREFIX + key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Draft deletion aborted.'));
  });
}
