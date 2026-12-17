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

export type OfflineReconciliationStatus =
  | 'applied'
  | 'already_applied_idempotent'
  | 'conflict_review'
  | 'rejected_unauthorized'
  | 'error';

export interface OfflineReconciliationResult {
  id: string;
  transaction_id: string;
  status: OfflineReconciliationStatus;
  message: string;
  current_revision: number;
}

export interface OfflineReconciliationResponse {
  results: OfflineReconciliationResult[];
  current_revision: number;
}

/**
 * Validate the cached ecosystem envelope before any of its state is restored.
 * The user ID is checked against the authenticated session; malformed required
 * collections or malformed optional collection groups fail closed.
 */
export function validateCachedEcosystemSnapshot(value: unknown, expectedUserId: string): boolean {
  if (typeof expectedUserId !== 'string' || !expectedUserId.trim()) return false;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const snapshot = value as Record<string, unknown>;
  const isRecord = (candidate: unknown): candidate is Record<string, unknown> =>
    candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate);
  const requiredArrays = [
    'sectors', 'descendants', 'quantum_experiments', 'hardware_profiles',
    'reverse_engineering_cases', 'audit_logs',
  ];
  if (!isRecord(snapshot.user) || snapshot.user.id !== expectedUserId) return false;
  if (!isRecord(snapshot.policies)) return false;
  if (requiredArrays.some((key) => !Array.isArray(snapshot[key]))) return false;

  const optionalArrays = [
    'connection_channels', 'sandbox_simulations', 'balance_reports',
    'ecosystem_checkpoints', 'will_sessions', 'game_modules', 'game_sessions',
    'os_profiles', 'social_communities', 'social_messages', 'sponsorship_records',
    'negative_challenges',
  ];
  if (optionalArrays.some((key) => snapshot[key] !== undefined && !Array.isArray(snapshot[key]))) return false;
  const optionalObjects = [
    'desktop_preferences', 'telemetry', 'ecosystem_configs', 'launch_governance',
  ];
  if (optionalObjects.some((key) => snapshot[key] !== undefined && !isRecord(snapshot[key]))) return false;
  if (snapshot.desktop_preferences !== undefined) {
    const preferences = snapshot.desktop_preferences as Record<string, unknown>;
    const stringArrays = ['pinned_app_ids', 'desktop_shortcut_ids', 'recent_app_ids', 'favorite_app_ids'];
    if (stringArrays.some((key) => !Array.isArray(preferences[key]) ||
        (preferences[key] as unknown[]).some((item) => typeof item !== 'string'))) return false;
    if (typeof preferences.theme !== 'string' || !preferences.theme.trim() ||
        typeof preferences.compact_dock !== 'boolean' ||
        typeof preferences.show_desktop_clock_widget !== 'boolean' ||
        typeof preferences.updated_at !== 'string' || !preferences.updated_at.trim()) return false;
  }
  if (snapshot.sync_revision !== undefined &&
      (!Number.isSafeInteger(snapshot.sync_revision) || (snapshot.sync_revision as number) < 0)) return false;

  if (snapshot.recoin_state !== undefined) {
    const state = snapshot.recoin_state;
    if (!isRecord(state) || !isRecord(state.policy) || !Array.isArray(state.ledger) || !isRecord(state.balances)) return false;
  }
  if (snapshot.economy_overview !== undefined) {
    const economy = snapshot.economy_overview;
    if (!isRecord(economy) || !isRecord(economy.recoin_state) ||
        !isRecord(economy.recoin_state.policy) || !Array.isArray(economy.recoin_state.ledger) ||
        !isRecord(economy.recoin_state.balances) || !Array.isArray(economy.wallets) ||
        !Array.isArray(economy.love_contributions) || !Array.isArray(economy.value_registry) ||
        !Array.isArray(economy.ulvees_exchanges) || !isRecord(economy.intelligence)) return false;
  }
  if (snapshot.atomic_overview !== undefined) {
    const atomic = snapshot.atomic_overview;
    if (!isRecord(atomic) || !Array.isArray(atomic.projects) ||
        !Array.isArray(atomic.digital_twins) || !Array.isArray(atomic.reinvestments) ||
        typeof atomic.capability_notice !== 'string') return false;
  }
  return true;
}

/**
 * Validate the complete server response before the caller acknowledges or deletes
 * any local queue item. A partial, duplicate, unknown-ID or malformed response must
 * leave the submitted queue intact for a safe retry.
 */
export function validateOfflineReconciliationResponse(
  value: unknown,
  submitted: readonly OfflineMutation[]
): OfflineReconciliationResponse | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const response = value as Record<string, unknown>;
  if (
    !Array.isArray(response.results) ||
    !Number.isSafeInteger(response.current_revision) ||
    (response.current_revision as number) < 0
  ) return null;

  const expected = new Map<string, string>();
  for (const mutation of submitted) {
    if (
      !mutation ||
      typeof mutation.id !== 'string' ||
      !mutation.id.trim() ||
      expected.has(mutation.id)
    ) return null;
    const transactionId = String(mutation.transaction_id || mutation.id).trim();
    if (!transactionId || transactionId.length > 200) return null;
    expected.set(mutation.id, transactionId);
  }

  if (response.results.length !== expected.size) return null;
  const seen = new Set<string>();
  const results: OfflineReconciliationResult[] = [];
  const allowedStatuses = new Set<OfflineReconciliationStatus>([
    'applied',
    'already_applied_idempotent',
    'conflict_review',
    'rejected_unauthorized',
    'error',
  ]);

  for (const candidate of response.results) {
    if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
    const item = candidate as Record<string, unknown>;
    if (
      typeof item.id !== 'string' ||
      !expected.has(item.id) ||
      seen.has(item.id) ||
      typeof item.transaction_id !== 'string' ||
      item.transaction_id !== expected.get(item.id) ||
      typeof item.status !== 'string' ||
      !allowedStatuses.has(item.status as OfflineReconciliationStatus) ||
      typeof item.message !== 'string' ||
      !Number.isSafeInteger(item.current_revision) ||
      (item.current_revision as number) < 0
    ) return null;

    seen.add(item.id);
    results.push({
      id: item.id,
      transaction_id: item.transaction_id,
      status: item.status as OfflineReconciliationStatus,
      message: item.message,
      current_revision: item.current_revision as number,
    });
  }

  if (seen.size !== expected.size) return null;
  return {
    results,
    current_revision: response.current_revision as number,
  };
}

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
  if (
    !mutation ||
    typeof mutation.owner_user_id !== 'string' ||
    !mutation.owner_user_id.trim()
  ) {
    throw new Error('Offline mutations must be bound to the authenticated account before they can be queued.');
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

export interface OfflineMutationQueueReadResult {
  mutations: OfflineMutation[];
  blockedLegacyCount: number;
}

/**
 * Partition persisted queue rows by the currently authenticated account.
 * Legacy rows without an owner binding are retained locally but never replayed.
 */
export function partitionOfflineMutationsForActor(
  value: unknown,
  ownerUserId: string
): OfflineMutationQueueReadResult | null {
  if (!ownerUserId.trim() || !Array.isArray(value)) return null;

  const mutations: OfflineMutation[] = [];
  let blockedLegacyCount = 0;
  const allowedStatuses = new Set(['pending', 'retry_required', 'conflict_review']);

  for (const candidate of value) {
    if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
    const record = candidate as Record<string, unknown>;
    if (typeof record.owner_user_id !== 'string' || !record.owner_user_id.trim()) {
      blockedLegacyCount++;
      continue;
    }
    if (record.owner_user_id !== ownerUserId) continue;

    if (
      typeof record.id !== 'string' || !record.id.trim() ||
      typeof record.endpoint !== 'string' || !record.endpoint.startsWith('/api/') ||
      !['POST', 'PATCH', 'DELETE'].includes(String(record.method)) ||
      record.payload === null || typeof record.payload !== 'object' || Array.isArray(record.payload) ||
      typeof record.created_at !== 'string' || !record.created_at.trim() ||
      typeof record.label !== 'string' || !record.label.trim() ||
      (record.transaction_id !== undefined && (typeof record.transaction_id !== 'string' || !record.transaction_id.trim())) ||
      (record.base_revision !== undefined && (!Number.isSafeInteger(record.base_revision) || (record.base_revision as number) < 0)) ||
      (record.retry_count !== undefined && (!Number.isSafeInteger(record.retry_count) || (record.retry_count as number) < 0)) ||
      (record.last_error !== undefined && record.last_error !== null && typeof record.last_error !== 'string') ||
      (record.status !== undefined && !allowedStatuses.has(String(record.status)))
    ) return null;

    mutations.push(record as unknown as OfflineMutation);
  }

  return {
    mutations: sortOfflineMutations(mutations),
    blockedLegacyCount,
  };
}

export async function listOfflineMutations(ownerUserId: string): Promise<OfflineMutationQueueReadResult | null> {
  try {
    if (typeof ownerUserId !== 'string' || !ownerUserId.trim()) return null;
    const persisted = await withOfflineDb((db) =>
      readStoreValue<unknown[]>(db, STORE_QUEUE, (store) => store.getAll())
    );
    return partitionOfflineMutationsForActor(persisted ?? [], ownerUserId);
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
