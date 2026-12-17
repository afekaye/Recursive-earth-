import { createHash } from 'node:crypto';
import { types as utilTypes } from 'node:util';

export type OfflineOutboxStatus = 'queued_local' | 'awaiting_server' | 'conflict_review' | 'rejected' | 'confirmed';
export type OfflineOutboxEntry = {
  id: string; ownerUserId: string; transactionId: string;
  operation: 'descendant_create' | 'descendant_evolve' | 'recoin_transfer';
  endpoint: string; method: 'POST' | 'PATCH'; payload: Record<string, unknown>;
  payloadHash: string; idempotencyKeyHash: string; status: OfflineOutboxStatus; createdAt: string;
  financialIntent?: { unit: 'RECOIN'; amount: number; destinationWalletId: string; state: 'draft_only' | 'settled'; confirmedBalanceDelta: 0 };
  serverReceiptId?: string;
};
export type QuarantinedLegacyEntry = { id: string; sourceId: string | null; sourceRowId?: string; identityHash: string; reason: 'legacy_origin_unverifiable'; raw: unknown; quarantinedAt: string };
export type OfflineOutboxSnapshot = { schemaVersion: 1; entries: OfflineOutboxEntry[]; quarantinedLegacy: QuarantinedLegacyEntry[] };
export type OfflineOutboxRequest = { transactionId: string; operation: OfflineOutboxEntry['operation']; endpoint: string; method: OfflineOutboxEntry['method']; payload: Record<string, unknown> };
export type OfflineQueueResult =
  | { ok: true; entry: OfflineOutboxEntry; replay: boolean }
  | { ok: false; code: 'invalid_request' | 'idempotency_conflict' | 'actor_mismatch' | 'payload_tampered' | 'receipt_invalid'; message: string };
export type DurableOfflineServerReceipt = { receiptId: string; ownerUserId: string; transactionId: string; payloadHash: string; status: 'committed'; durable: true };

/** Canonicalize payload values for the established offline-outbox request hashing contract. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Payload numbers must be finite.');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`;
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new Error('Payload objects must be plain JSON objects.');
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  throw new Error('Payload must contain only JSON-compatible values.');
}

/**
 * Strict serializer for legacy quarantine records only. Descriptor inspection prevents ordinary
 * accessors from running and rejects own keys that JSON would silently discard. Kept separate
 * from request hashing to avoid changing the established offline-outbox payload contract.
 */
function canonicalLegacyRawJson(value: unknown, seen = new Set<object>()): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) throw new Error('Legacy raw numbers must be finite JSON numbers and not negative zero.');
    return JSON.stringify(value);
  }
  if (typeof value !== 'object') throw new Error('Legacy raw data must contain only JSON-compatible values.');
  if (utilTypes.isProxy(value)) throw new Error('Legacy raw data must not contain Proxy objects.');
  if (seen.has(value)) throw new Error('Legacy raw data must not contain cycles or shared references.');
  seen.add(value);

  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) throw new Error('Legacy raw arrays must use the standard array prototype.');
    const keys = Reflect.ownKeys(value);
    if (keys.length !== value.length + 1) throw new Error('Legacy raw arrays must be dense and contain no extra properties.');
    const expected = new Set<PropertyKey>(['length']);
    const items: string[] = [];
    for (let index = 0; index < value.length; index++) {
      const key = String(index);
      expected.add(key);
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !descriptor.enumerable || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
        throw new Error('Legacy raw arrays must be dense data-property arrays.');
      }
      items.push(canonicalLegacyRawJson(descriptor.value, seen));
    }
    if (keys.length !== expected.size || keys.some(key => !expected.has(key))) {
      throw new Error('Legacy raw arrays must not contain symbol or extra properties.');
    }
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
    if (!lengthDescriptor || lengthDescriptor.value !== value.length) throw new Error('Legacy raw array length is invalid.');
    return `[${items.join(',')}]`;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new Error('Legacy raw objects must be plain JSON objects.');
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== 'string')) throw new Error('Legacy raw objects must not contain symbol keys.');
  const fields = (keys as string[]).sort().map(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
      throw new Error('Legacy raw objects must contain enumerable data properties only.');
    }
    return `${JSON.stringify(key)}:${canonicalLegacyRawJson(descriptor.value, seen)}`;
  });
  return `{${fields.join(',')}}`;
}
/** Copy a caller-supplied array without invoking Proxy traps or accessor properties. */
function readDenseDataArray(value: unknown, errorCode: string): unknown[] {
  if (typeof value !== 'object' || value === null || utilTypes.isProxy(value) || !Array.isArray(value)) {
    throw new Error(errorCode);
  }
  if (Object.getPrototypeOf(value) !== Array.prototype) throw new Error(errorCode);
  const keys = Reflect.ownKeys(value);
  if (keys.length !== value.length + 1) throw new Error(errorCode);
  const values: unknown[] = [];
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
      throw new Error(errorCode);
    }
    values.push(descriptor.value);
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
  if (!lengthDescriptor || lengthDescriptor.value !== value.length) throw new Error(errorCode);
  return values;
}
function sha256(value: string): string { return createHash('sha256').update(value, 'utf8').digest('hex'); }
function payloadHashFor(ownerUserId: string, request: OfflineOutboxRequest): string {
  return sha256(canonicalJson({ ownerUserId, transactionId: request.transactionId, operation: request.operation, endpoint: request.endpoint, method: request.method, payload: request.payload }));
}
function idempotencyHashFor(ownerUserId: string, transactionId: string): string {
  return sha256(canonicalJson({ ownerUserId, operation: 'offline_mutation', transactionId }));
}
function cloneEntry(entry: OfflineOutboxEntry): OfflineOutboxEntry {
  return JSON.parse(JSON.stringify(entry)) as OfflineOutboxEntry;
}
function isAllowedOfflineOperation(request: OfflineOutboxRequest): boolean {
  if (request.operation === 'descendant_create') return request.endpoint === '/api/descendants' && request.method === 'POST';
  if (request.operation === 'descendant_evolve') {
    const prefix = '/api/descendants/';
    const suffix = '/evolve';
    const targetId = request.endpoint.startsWith(prefix) && request.endpoint.endsWith(suffix)
      ? request.endpoint.slice(prefix.length, -suffix.length)
      : '';
    return /^[a-zA-Z0-9-]+$/.test(targetId) && request.method === 'POST';
  }
  if (request.operation === 'recoin_transfer') return request.endpoint === '/api/economy/transfer' && request.method === 'POST';
  return false;
}
function cloneValidatedOfflineOutboxSnapshot(snapshot: unknown): OfflineOutboxSnapshot {
  let copied: unknown;
  try {
    copied = JSON.parse(canonicalLegacyRawJson(snapshot)) as unknown;
  } catch {
    throw new Error('offline_snapshot_invalid');
  }
  const invalid = (): never => { throw new Error('offline_snapshot_invalid'); };
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  const hasOnlyKeys = (value: Record<string, unknown>, required: string[], optional: string[] = []): boolean => {
    const keys = Object.keys(value);
    return required.every(key => Object.prototype.hasOwnProperty.call(value, key)) &&
      keys.every(key => required.includes(key) || optional.includes(key));
  };
  const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
  const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (!isRecord(copied) || !hasOnlyKeys(copied, ['schemaVersion', 'entries', 'quarantinedLegacy']) ||
      copied.schemaVersion !== 1 || !Array.isArray(copied.entries) || !Array.isArray(copied.quarantinedLegacy)) invalid();

  const entryIds = new Set<string>();
  const idempotencyKeys = new Set<string>();
  const receiptIds = new Set<string>();
  for (const item of (copied as Record<string, unknown>).entries as unknown[]) {
    if (!isRecord(item) || !hasOnlyKeys(item,
      ['id', 'ownerUserId', 'transactionId', 'operation', 'endpoint', 'method', 'payload', 'payloadHash', 'idempotencyKeyHash', 'status', 'createdAt'],
      ['financialIntent', 'serverReceiptId'])) invalid();
    const value = item as Record<string, unknown>;
    const entryIdValue = value.id;
    if (typeof entryIdValue === 'string' && entryIdValue.trim()) {
      if (entryIds.has(entryIdValue)) invalid();
      entryIds.add(entryIdValue);
    }
    const idempotencyHashValue = value.idempotencyKeyHash;
    if (typeof idempotencyHashValue === 'string' && idempotencyHashValue.trim()) {
      if (idempotencyKeys.has(idempotencyHashValue)) invalid();
      idempotencyKeys.add(idempotencyHashValue);
    }
    if (Object.prototype.hasOwnProperty.call(value, 'serverReceiptId')) {
      const receiptId = value.serverReceiptId;
      if (typeof receiptId !== 'string' || !receiptId.trim() || receiptIds.has(receiptId)) invalid();
      receiptIds.add(receiptId as string);
    }
    if (!nonEmptyString(value.id) || !nonEmptyString(value.ownerUserId) || !nonEmptyString(value.transactionId) ||
        !['descendant_create', 'descendant_evolve', 'recoin_transfer'].includes(String(value.operation)) ||
        !nonEmptyString(value.endpoint) || !['POST', 'PATCH'].includes(String(value.method)) ||
        !isRecord(value.payload) || !hash(value.payloadHash) || !hash(value.idempotencyKeyHash) ||
        !['queued_local', 'awaiting_server', 'conflict_review', 'rejected', 'confirmed'].includes(String(value.status)) ||
        !nonEmptyString(value.createdAt)) invalid();
    const payload = value.payload as Record<string, unknown>;
    const request = {
      transactionId: value.transactionId as string,
      operation: value.operation as OfflineOutboxEntry['operation'],
      endpoint: value.endpoint as string,
      method: value.method as OfflineOutboxEntry['method'],
      payload,
    };
    if (!isAllowedOfflineOperation(request) ||
        value.payloadHash !== payloadHashFor(value.ownerUserId as string, request) ||
        value.idempotencyKeyHash !== idempotencyHashFor(value.ownerUserId as string, value.transactionId as string) ||
        value.id !== `outbox:${value.idempotencyKeyHash}`) invalid();
    const hasServerReceipt = Object.prototype.hasOwnProperty.call(value, 'serverReceiptId');
    if (hasServerReceipt !== (value.status === 'confirmed')) invalid();
    if (Object.prototype.hasOwnProperty.call(value, 'financialIntent')) {
      const intentValue = value.financialIntent;
      if (!isRecord(intentValue) || !hasOnlyKeys(intentValue,
        ['unit', 'amount', 'destinationWalletId', 'state', 'confirmedBalanceDelta'])) invalid();
      const intent = intentValue as Record<string, unknown>;
      const expectedAmount = Number(payload.amount);
      const expectedDestination = String(payload.to_wallet_id || '');
      if (value.operation !== 'recoin_transfer' || intent.unit !== 'RECOIN' ||
          !Number.isSafeInteger(intent.amount) || Number(intent.amount) <= 0 ||
          intent.amount !== expectedAmount || !nonEmptyString(intent.destinationWalletId) ||
          intent.destinationWalletId !== expectedDestination ||
          !['draft_only', 'settled'].includes(String(intent.state)) || intent.confirmedBalanceDelta !== 0 ||
          (intent.state === 'settled') !== (value.status === 'confirmed')) invalid();
    }
  }

  const quarantineIds = new Set<string>();
  const quarantineIdentityHashes = new Set<string>();
  for (const item of (copied as Record<string, unknown>).quarantinedLegacy as unknown[]) {
    if (!isRecord(item) || !hasOnlyKeys(item,
      ['id', 'sourceId', 'identityHash', 'reason', 'raw', 'quarantinedAt'], ['sourceRowId'])) invalid();
    const value = item as Record<string, unknown>;
    if (nonEmptyString(value.id) && quarantineIds.has(value.id)) invalid();
    if (nonEmptyString(value.id)) quarantineIds.add(value.id);
    const identityHashValue = value.identityHash;
    if (typeof identityHashValue === 'string' && /^[a-f0-9]{64}$/.test(identityHashValue)) {
      if (quarantineIdentityHashes.has(identityHashValue)) invalid();
      quarantineIdentityHashes.add(identityHashValue);
    }
    if (!nonEmptyString(value.id) || !(value.sourceId === null || nonEmptyString(value.sourceId)) ||
        (Object.prototype.hasOwnProperty.call(value, 'sourceRowId') && !nonEmptyString(value.sourceRowId)) ||
        !hash(value.identityHash) || value.reason !== 'legacy_origin_unverifiable' ||
        !nonEmptyString(value.quarantinedAt)) invalid();
    let rawFingerprint: string;
    try { rawFingerprint = sha256(canonicalLegacyRawJson(value.raw)); } catch { return invalid(); }
    const rawRecord = isRecord(value.raw) ? value.raw : undefined;
    const rawSourceId = rawRecord && nonEmptyString(rawRecord.id) ? rawRecord.id : null;
    if (value.sourceId !== rawSourceId) invalid();
    const identityMaterial = value.sourceRowId !== undefined
      ? `stable-row-id:${value.sourceRowId}`
      : `content-row:v1:${rawSourceId ?? 'unidentified'}:${rawFingerprint}`;
    if (value.identityHash !== sha256(identityMaterial) || value.id !== `legacy:${value.identityHash}`) invalid();
  }
  return copied as unknown as OfflineOutboxSnapshot;
}
function cloneValidatedDurableOfflineServerReceipt(receipt: unknown): DurableOfflineServerReceipt | null {
  let copied: unknown;
  try {
    copied = JSON.parse(canonicalLegacyRawJson(receipt)) as unknown;
  } catch {
    return null;
  }
  if (copied === null || typeof copied !== 'object' || Array.isArray(copied)) return null;
  const value = copied as Record<string, unknown>;
  const keys = Object.keys(value);
  const expected = ['receiptId', 'ownerUserId', 'transactionId', 'payloadHash', 'status', 'durable'];
  if (keys.length !== expected.length || keys.some(key => !expected.includes(key)) ||
      expected.some(key => !Object.prototype.hasOwnProperty.call(value, key)) ||
      typeof value.receiptId !== 'string' || !value.receiptId.trim() ||
      typeof value.ownerUserId !== 'string' || !value.ownerUserId.trim() ||
      typeof value.transactionId !== 'string' || !value.transactionId.trim() ||
      typeof value.payloadHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.payloadHash) ||
      value.status !== 'committed' || value.durable !== true) return null;
  return copied as DurableOfflineServerReceipt;
}

export function createOfflineOutboxSnapshot(): OfflineOutboxSnapshot {
  return { schemaVersion: 1, entries: [], quarantinedLegacy: [] };
}

/**
 * Legacy rows have no trustworthy account grant. A caller may provide stable source-row
 * identities when available. Without them, identity is derived from source ID + canonical
 * row content; an exact duplicate/replay is rejected as ambiguous rather than guessed.
 */
export function quarantineLegacyOfflineEntries(
  snapshot: OfflineOutboxSnapshot,
  legacyRows: unknown[],
  now = new Date().toISOString(),
  stableRowIds?: string[],
): OfflineOutboxSnapshot {
  const safeLegacyRows = readDenseDataArray(legacyRows, 'legacy_rows_invalid');
  const safeStableRowIds = stableRowIds === undefined
    ? undefined
    : readDenseDataArray(stableRowIds, 'legacy_row_identity_invalid');
  if (safeStableRowIds !== undefined && (
    safeStableRowIds.length !== safeLegacyRows.length ||
    safeStableRowIds.some(id => typeof id !== 'string' || !id.trim()) ||
    new Set(safeStableRowIds).size !== safeStableRowIds.length
  )) throw new Error('legacy_row_identity_invalid');

  const prepared = safeLegacyRows.map((raw, index) => {
    let rawFingerprint: string;
    let rawCopy: unknown;
    try {
      const canonicalRaw = canonicalLegacyRawJson(raw);
      rawFingerprint = sha256(canonicalRaw);
      rawCopy = JSON.parse(canonicalRaw) as unknown;
    } catch {
      throw new Error(`legacy_raw_unsupported_at_index_${index}`);
    }
    const candidate = rawCopy && typeof rawCopy === 'object' && !Array.isArray(rawCopy)
      ? rawCopy as Record<string, unknown>
      : {};
    const sourceId = typeof candidate.id === 'string' && candidate.id.trim()
      ? candidate.id
      : null;
    const stableId = safeStableRowIds?.[index] as string | undefined;
    const identityMaterial = stableId !== undefined
      ? `stable-row-id:${stableId}`
      : `content-row:v1:${sourceId ?? 'unidentified'}:${rawFingerprint}`;
    return { rawCopy, rawFingerprint, sourceId, stableId, identityHash: sha256(identityMaterial) };
  });

  const identityCounts = new Map<string, number>();
  for (const row of prepared) identityCounts.set(row.identityHash, (identityCounts.get(row.identityHash) ?? 0) + 1);
  if (!stableRowIds && [...identityCounts.values()].some(count => count > 1)) {
    throw new Error('legacy_duplicate_identity_ambiguous: provide stable source-row IDs');
  }

  const next = cloneValidatedOfflineOutboxSnapshot(snapshot);
  for (const row of prepared) {
    const id = `legacy:${row.identityHash}`;
    const sameRawExisting = next.quarantinedLegacy.find(item =>
      item.sourceId === row.sourceId && sha256(canonicalLegacyRawJson(item.raw)) === row.rawFingerprint
    );
    if (sameRawExisting) {
      if (!row.stableId || sameRawExisting.sourceRowId !== row.stableId) {
        if (!row.stableId || sameRawExisting.sourceRowId === undefined) {
          throw new Error('legacy_replay_ambiguous: stable source-row ID required to prove replay');
        }
      }
    }
    const existing = next.quarantinedLegacy.find(item => item.id === id);
    if (existing) {
      const existingFingerprint = sha256(canonicalJson(existing.raw));
      if (existing.identityHash !== row.identityHash || existingFingerprint !== row.rawFingerprint || existing.sourceId !== row.sourceId || existing.sourceRowId !== row.stableId) {
        throw new Error('legacy_quarantine_identity_collision');
      }
      continue;
    }
    next.quarantinedLegacy.push({
      id,
      sourceId: row.sourceId,
      ...(row.stableId ? { sourceRowId: row.stableId } : {}),
      identityHash: row.identityHash,
      reason: 'legacy_origin_unverifiable',
      raw: row.rawCopy,
      quarantinedAt: now,
    });
  }
  return next;
}

export function enqueueForAuthenticatedActor(snapshot: OfflineOutboxSnapshot, authenticatedActorId: string, request: OfflineOutboxRequest, now = new Date().toISOString()): OfflineQueueResult & { snapshot?: OfflineOutboxSnapshot } {
  const safeSnapshot = cloneValidatedOfflineOutboxSnapshot(snapshot);
  if (
    typeof authenticatedActorId !== 'string' || !authenticatedActorId.trim() ||
    typeof request?.transactionId !== 'string' || !request.transactionId.trim() ||
    typeof request.endpoint !== 'string' || !request.endpoint.startsWith('/api/') || !isAllowedOfflineOperation(request) ||
    (request.method !== 'POST' && request.method !== 'PATCH') ||
    !request.payload || typeof request.payload !== 'object' || Array.isArray(request.payload)
  ) return { ok: false, code: 'invalid_request', message: 'Authenticated actor and a valid offline operation are required.' };
  let payloadHash: string;
  try { payloadHash = payloadHashFor(authenticatedActorId, request); }
  catch { return { ok: false, code: 'invalid_request', message: 'Offline operation payload is not canonical JSON.' }; }
  const idempotencyKeyHash = idempotencyHashFor(authenticatedActorId, request.transactionId);
  const existing = safeSnapshot.entries.find(entry => entry.ownerUserId === authenticatedActorId && entry.idempotencyKeyHash === idempotencyKeyHash);
  if (existing) {
    if (existing.payloadHash !== payloadHash) return { ok: false, code: 'idempotency_conflict', message: 'This actor-scoped transaction ID was reused with a different payload.' };
    return { ok: true, entry: cloneEntry(existing), replay: true, snapshot: safeSnapshot };
  }
  const financialIntent = request.operation === 'recoin_transfer'
    ? { unit: 'RECOIN' as const, amount: Number(request.payload.amount), destinationWalletId: String(request.payload.to_wallet_id || ''), state: 'draft_only' as const, confirmedBalanceDelta: 0 as const }
    : undefined;
  if (financialIntent && (!Number.isSafeInteger(financialIntent.amount) || financialIntent.amount <= 0 || !financialIntent.destinationWalletId)) {
    return { ok: false, code: 'invalid_request', message: 'RECOIN offline intents must contain a positive safe-integer amount and destination wallet.' };
  }
  const entry: OfflineOutboxEntry = {
    id: `outbox:${idempotencyKeyHash}`, ownerUserId: authenticatedActorId, transactionId: request.transactionId,
    operation: request.operation, endpoint: request.endpoint, method: request.method,
    payload: JSON.parse(JSON.stringify(request.payload)) as Record<string, unknown>, payloadHash, idempotencyKeyHash,
    status: 'queued_local', createdAt: now, ...(financialIntent ? { financialIntent } : {}),
  };
  const next = safeSnapshot; next.entries.push(entry);
  return { ok: true, entry: cloneEntry(entry), replay: false, snapshot: next };
}

export function listOfflineOutboxForActor(snapshot: OfflineOutboxSnapshot, authenticatedActorId: string): OfflineOutboxEntry[] {
  const safeSnapshot = cloneValidatedOfflineOutboxSnapshot(snapshot);
  return safeSnapshot.entries.filter(entry => entry.ownerUserId === authenticatedActorId).map(cloneEntry);
}

export function prepareOfflineReplay(snapshot: OfflineOutboxSnapshot, entryId: string, authenticatedActorId: string): OfflineQueueResult & { snapshot?: OfflineOutboxSnapshot } {
  const safeSnapshot = cloneValidatedOfflineOutboxSnapshot(snapshot);
  const entry = safeSnapshot.entries.find(item => item.id === entryId);
  if (!entry) return { ok: false, code: 'invalid_request', message: 'Offline queue entry was not found for this account.' };
  if (entry.ownerUserId !== authenticatedActorId) return { ok: false, code: 'actor_mismatch', message: 'Offline queue entry belongs to another account and cannot be replayed.' };
  let actualHash: string;
  try { actualHash = payloadHashFor(authenticatedActorId, { transactionId: entry.transactionId, operation: entry.operation, endpoint: entry.endpoint, method: entry.method, payload: entry.payload }); }
  catch { return { ok: false, code: 'payload_tampered', message: 'Offline queue payload failed canonical validation.' }; }
  if (actualHash !== entry.payloadHash) return { ok: false, code: 'payload_tampered', message: 'Offline queue payload hash does not match its stored receipt.' };
  if (entry.status === 'confirmed' || entry.status === 'rejected' || entry.status === 'conflict_review') return { ok: false, code: 'invalid_request', message: `Offline queue entry is not replayable in status ${entry.status}.` };
  const next = safeSnapshot; const nextEntry = next.entries.find(item => item.id === entryId)!; nextEntry.status = 'awaiting_server';
  return { ok: true, entry: cloneEntry(nextEntry), replay: false, snapshot: next };
}

export function applyDurableOfflineServerReceipt(snapshot: OfflineOutboxSnapshot, entryId: string, authenticatedActorId: string, receipt: DurableOfflineServerReceipt): OfflineQueueResult & { snapshot?: OfflineOutboxSnapshot } {
  const safeReceipt = cloneValidatedDurableOfflineServerReceipt(receipt);
  if (!safeReceipt) return { ok: false, code: 'receipt_invalid', message: 'Server receipt has an invalid or unsafe structure.' };
  const safeSnapshot = cloneValidatedOfflineOutboxSnapshot(snapshot);
  const entry = safeSnapshot.entries.find(item => item.id === entryId);
  if (!entry || entry.ownerUserId !== authenticatedActorId) return { ok: false, code: 'actor_mismatch', message: 'No matching account-owned queue entry exists for this receipt.' };
  if (safeReceipt.ownerUserId !== authenticatedActorId || safeReceipt.transactionId !== entry.transactionId || safeReceipt.payloadHash !== entry.payloadHash ||
      safeSnapshot.entries.some(item => item.id !== entryId && item.serverReceiptId === safeReceipt.receiptId) ||
      (entry.serverReceiptId !== undefined && entry.serverReceiptId !== safeReceipt.receiptId)) {
    return { ok: false, code: 'receipt_invalid', message: 'Server receipt is already bound elsewhere or does not match the account, transaction and payload.' };
  }
  if (entry.status === 'confirmed' && entry.serverReceiptId === safeReceipt.receiptId) {
    return { ok: true, entry: cloneEntry(entry), replay: false, snapshot: safeSnapshot };
  }
  if (entry.status !== 'awaiting_server') {
    return { ok: false, code: 'receipt_invalid', message: 'A durable receipt can confirm only an entry awaiting server replay.' };
  }
  const next = safeSnapshot; const nextEntry = next.entries.find(item => item.id === entryId)!;
  nextEntry.status = 'confirmed'; nextEntry.serverReceiptId = safeReceipt.receiptId;
  if (nextEntry.financialIntent) nextEntry.financialIntent = { ...nextEntry.financialIntent, state: 'settled', confirmedBalanceDelta: 0 };
  return { ok: true, entry: { ...nextEntry }, replay: false, snapshot: next };
}


import {
  verifyTrustedOfflineReceipt,
  type TrustedOfflineReceiptKey,
} from './offlineReceiptAuth';

/**
 * Bridge a signed authoritative receipt into the isolated offline outbox.
 * The expected audience comes from trusted server configuration, never the envelope.
 * Confirmation requires signature verification and an exact match to the authenticated
 * actor and queued request, plus a matching authoritative durable server record.
 */
export async function applyVerifiedDurableOfflineServerReceipt(
  snapshot: OfflineOutboxSnapshot,
  entryId: string,
  authenticatedActorId: string,
  envelope: unknown,
  expectedAudience: string,
  trustedKeys: ReadonlyMap<string, TrustedOfflineReceiptKey>,
  lookup: (receiptId: string) => Promise<unknown>,
): Promise<OfflineQueueResult & { snapshot?: OfflineOutboxSnapshot }> {
  const ownedEntries = listOfflineOutboxForActor(snapshot, authenticatedActorId);
  const entry = ownedEntries.find(item => item.id === entryId);
  if (!entry) {
    return { ok: false, code: 'actor_mismatch', message: 'No matching account-owned queue entry exists for this receipt.' };
  }

  const verified = await verifyTrustedOfflineReceipt(envelope, {
    actor_id: authenticatedActorId,
    transaction_id: entry.transactionId,
    request_fingerprint: entry.payloadHash,
    operation: entry.operation,
    endpoint: entry.endpoint,
    method: entry.method,
    audience: expectedAudience,
  }, trustedKeys, lookup);

  if (!verified.ok) {
    return { ok: false, code: 'receipt_invalid', message: 'Trusted server receipt rejected: ' + verified.reason + '.' };
  }

  const receipt: DurableOfflineServerReceipt = {
    receiptId: verified.receipt.receipt_id,
    ownerUserId: verified.receipt.owner_user_id,
    transactionId: verified.receipt.transaction_id,
    payloadHash: verified.receipt.request_fingerprint,
    status: 'committed',
    durable: true,
  };
  return applyDurableOfflineServerReceipt(snapshot, entryId, authenticatedActorId, receipt);
}
