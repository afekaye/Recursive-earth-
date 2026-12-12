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

export type OfflineReconcileStatus =
  | 'applied'
  | 'already_applied_idempotent'
  | 'conflict_review'
  | 'rejected_unauthorized'
  | 'error';

export interface OfflineReconcileResult {
  id: string;
  transaction_id: string;
  status: OfflineReconcileStatus;
  message: string;
  current_revision: number;
}

export function isValidOfflineRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export type OfflineReconcileValidation =
  | { ok: true; results: OfflineReconcileResult[] }
  | { ok: false; reason: string };

/**
 * Validate the complete server acknowledgement before any local queue item is
 * removed. Partial, duplicate, unexpected, or malformed results fail closed.
 */
export function validateOfflineReconcileResults(
  queued: OfflineMutation[],
  results: unknown
): OfflineReconcileValidation {
  if (!Array.isArray(results)) {
    return { ok: false, reason: 'Server response did not contain a results array.' };
  }

  const expectedIds = new Set<string>();
  const expectedTransactions = new Map<string, string>();
  for (const mutation of queued) {
    if (!mutation || typeof mutation !== 'object' || Array.isArray(mutation) ||
        typeof mutation.id !== 'string' || !mutation.id.trim() || mutation.id !== mutation.id.trim() ||
        expectedIds.has(mutation.id) ||
        (mutation.transaction_id !== undefined &&
          (typeof mutation.transaction_id !== 'string' || !mutation.transaction_id.trim() ||
           mutation.transaction_id !== mutation.transaction_id.trim()))) {
      return { ok: false, reason: 'Local queue contains a malformed, missing, or duplicate mutation identity.' };
    }
    expectedIds.add(mutation.id);
    expectedTransactions.set(mutation.id, mutation.transaction_id ?? mutation.id);
  }

  if (results.length !== expectedIds.size) {
    return { ok: false, reason: 'Server acknowledgement count does not match the queued mutation count.' };
  }

  const seen = new Set<string>();
  const allowedStatuses: readonly OfflineReconcileStatus[] = [
    'applied',
    'already_applied_idempotent',
    'conflict_review',
    'rejected_unauthorized',
    'error',
  ];

  for (const raw of results) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, reason: 'Server returned a malformed mutation acknowledgement.' };
    }
    const item = raw as Record<string, unknown>;
    if (
      typeof item.id !== 'string' ||
      !expectedIds.has(item.id) ||
      seen.has(item.id) ||
      typeof item.transaction_id !== 'string' ||
      item.transaction_id !== expectedTransactions.get(item.id) ||
      typeof item.status !== 'string' ||
      !allowedStatuses.includes(item.status as OfflineReconcileStatus) ||
      typeof item.message !== 'string' ||
      !isValidOfflineRevision(item.current_revision)
    ) {
      return { ok: false, reason: 'Server returned an unknown, duplicate, or malformed mutation acknowledgement.' };
    }
    seen.add(item.id);
  }

  if (seen.size !== expectedIds.size) {
    return { ok: false, reason: 'Server acknowledgement omitted one or more queued mutations.' };
  }

  return { ok: true, results: results as OfflineReconcileResult[] };
}


export interface OfflineAcknowledgementStorage {
  clear(id: string): Promise<void>;
  update(mutation: OfflineMutation): Promise<void>;
}

export type OfflineAcknowledgementPersistence =
  | { ok: true; completedIds: string[]; remainingIds: [] }
  | { ok: false; completedIds: string[]; remainingIds: string[]; failedId: string; message: string };

/**
 * Apply validated acknowledgements sequentially. Each IndexedDB operation is
 * its own durable transaction; if one fails, report exactly which queue items
 * were processed and leave the rest available for idempotent server replay.
 */
export async function persistOfflineAcknowledgements(
  queued: OfflineMutation[],
  results: OfflineReconcileResult[],
  storage: OfflineAcknowledgementStorage
): Promise<OfflineAcknowledgementPersistence> {
  const byId = new Map(queued.map((mutation) => [mutation.id, mutation]));
  const completedIds: string[] = [];
  for (const item of results) {
    const original = byId.get(item.id);
    if (!original) {
      return {
        ok: false,
        completedIds,
        remainingIds: queued.filter((mutation) => !completedIds.includes(mutation.id)).map((mutation) => mutation.id),
        failedId: item.id,
        message: 'Acknowledgement no longer matches a queued mutation.',
      };
    }
    try {
      if (item.status === 'applied' || item.status === 'already_applied_idempotent') {
        await storage.clear(item.id);
      } else if (item.status === 'conflict_review') {
        await storage.update({ ...original, status: 'conflict_review', last_error: item.message });
      } else {
        await storage.update({
          ...original,
          retry_count: (original.retry_count || 0) + 1,
          status: 'retry_required',
          last_error: item.message,
        });
      }
      completedIds.push(item.id);
    } catch (error) {
      return {
        ok: false,
        completedIds,
        remainingIds: queued.filter((mutation) => !completedIds.includes(mutation.id)).map((mutation) => mutation.id),
        failedId: item.id,
        message: error instanceof Error ? error.message : 'IndexedDB acknowledgement cleanup failed.',
      };
    }
  }
  return { ok: true, completedIds, remainingIds: [] };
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
