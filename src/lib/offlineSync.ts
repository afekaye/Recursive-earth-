import type { OfflineMutation } from '../types/recursiveEarth';

const DB_NAME = 'recursive_earth_offline_v1';
const DB_VERSION = 1;
const STORE_SNAPSHOTS = 'snapshots';
const STORE_QUEUE = 'mutation_queue';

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

export function validateOfflineMutationAcknowledgements(
  mutations: readonly OfflineMutation[],
  results: unknown
): { valid: boolean; error?: string } {
  if (!Array.isArray(results)) {
    return { valid: false, error: 'The server returned no valid reconciliation result list. All queued changes were retained.' };
  }
  const expectedById = new Map<string, string>();
  const seenTransactionIds = new Set<string>();
  for (const mutation of mutations) {
    if (!mutation.id || expectedById.has(mutation.id)) {
      return { valid: false, error: 'The local queue contains missing or duplicate mutation IDs. No queue entries were cleared.' };
    }
    const transactionId = mutation.transaction_id?.trim() || mutation.id;
    if (seenTransactionIds.has(transactionId)) {
      return { valid: false, error: 'The local queue reuses a transaction ID across distinct entries. All colliding queue entries were retained for review.' };
    }
    seenTransactionIds.add(transactionId);
    expectedById.set(mutation.id, transactionId);
  }
  if (results.length !== expectedById.size) {
    return { valid: false, error: 'The server acknowledgement count does not match the submitted batch. All queued changes were retained.' };
  }

  const seen = new Set<string>();
  const allowedStatuses = new Set([
    'applied',
    'already_applied_idempotent',
    'conflict_review',
    'rejected_unauthorized',
    'error',
  ]);
  for (const result of results) {
    if (!result || typeof result !== 'object') {
      return { valid: false, error: 'The server returned a malformed mutation acknowledgement. All queued changes were retained.' };
    }
    const item = result as Record<string, unknown>;
    if (
      typeof item.id !== 'string' ||
      typeof item.transaction_id !== 'string' ||
      typeof item.status !== 'string' ||
      !allowedStatuses.has(item.status) ||
      typeof item.message !== 'string'
    ) {
      return { valid: false, error: 'The server returned an incomplete mutation acknowledgement. All queued changes were retained.' };
    }
    if (seen.has(item.id)) {
      return { valid: false, error: 'The server returned duplicate mutation acknowledgements. All queued changes were retained.' };
    }
    const expectedTransactionId = expectedById.get(item.id);
    if (expectedTransactionId === undefined || expectedTransactionId !== item.transaction_id) {
      return { valid: false, error: 'The server acknowledgement does not match the queued mutation identity. All queued changes were retained.' };
    }
    seen.add(item.id);
  }

  if (seen.size !== expectedById.size) {
    return { valid: false, error: 'The server omitted one or more mutation acknowledgements. All queued changes were retained.' };
  }
  return { valid: true };
}

export function requiresOfflineMutationReview(status: string): boolean {
  return status === 'conflict_review' || status === 'rejected_unauthorized';
}

export async function enqueueOfflineMutation(mutation: OfflineMutation): Promise<void> {
  if (typeof mutation.actor_id !== 'string' || !mutation.actor_id.trim()) {
    throw new Error('Offline mutations must be bound to the authenticated authoring account.');
  }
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
