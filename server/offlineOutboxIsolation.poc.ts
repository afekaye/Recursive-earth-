import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export type OfflineOutboxStatus = 'queued_local' | 'awaiting_server' | 'conflict_review' | 'rejected' | 'confirmed';
export type OfflineOutboxEntry = {
  id: string; ownerUserId: string; transactionId: string;
  operation: 'descendant_create' | 'descendant_evolve' | 'recoin_transfer';
  endpoint: string; method: 'POST' | 'PATCH'; payload: Record<string, unknown>;
  payloadHash: string; idempotencyKeyHash: string; status: OfflineOutboxStatus; createdAt: string;
  financialIntent?: { unit: 'RECOIN'; amount: number; destinationWalletId: string; state: 'draft_only' | 'settled'; confirmedBalanceDelta: 0 };
  serverReceiptId?: string;
};
export type QuarantinedLegacyEntry = { id: string; reason: 'legacy_origin_unverifiable'; raw: unknown; quarantinedAt: string };
export type OfflineOutboxSnapshot = { schemaVersion: 1; entries: OfflineOutboxEntry[]; quarantinedLegacy: QuarantinedLegacyEntry[] };
export type OfflineOutboxRequest = { transactionId: string; operation: OfflineOutboxEntry['operation']; endpoint: string; method: OfflineOutboxEntry['method']; payload: Record<string, unknown> };
export type OfflineQueueResult =
  | { ok: true; entry: OfflineOutboxEntry; replay: boolean }
  | { ok: false; code: 'invalid_request' | 'idempotency_conflict' | 'actor_mismatch' | 'payload_tampered' | 'receipt_invalid'; message: string };
export type DurableOfflineServerReceipt = { receiptId: string; ownerUserId: string; transactionId: string; payloadHash: string; status: 'committed'; durable: true };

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
function cloneSnapshot(snapshot: OfflineOutboxSnapshot): OfflineOutboxSnapshot {
  return structuredClone(snapshot);
}
export function createOfflineOutboxSnapshot(): OfflineOutboxSnapshot {
  return { schemaVersion: 1, entries: [], quarantinedLegacy: [] };
}

/** Legacy browser-global queue rows have no verifiable origin grant. Preserve every row in quarantine. */
export function quarantineLegacyOfflineEntries(snapshot: OfflineOutboxSnapshot, legacyRows: unknown[], now = new Date().toISOString()): OfflineOutboxSnapshot {
  const next = cloneSnapshot(snapshot);
  const occurrenceByBaseId = new Map<string, number>();
  const entriesById = new Map<string, QuarantinedLegacyEntry[]>();
  for (const item of next.quarantinedLegacy) {
    const existing = entriesById.get(item.id);
    if (existing) existing.push(item);
    else entriesById.set(item.id, [item]);
  }
  for (let index = 0; index < legacyRows.length; index++) {
    const raw = legacyRows[index];
    const candidate = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const baseId = typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id : `legacy-unidentified-${index}`;
    const occurrence = (occurrenceByBaseId.get(baseId) || 0) + 1;
    occurrenceByBaseId.set(baseId, occurrence);
    const preferredId = occurrence === 1 ? baseId : `${baseId}#duplicate-${occurrence}`;
    let rawCopy: unknown;
    try {
      rawCopy = structuredClone(raw);
    } catch {
      throw new Error(`Legacy row ${index} is not structured-cloneable; migration aborted without modifying the source snapshot.`);
    }

    let id = preferredId;
    const existingPreferred = entriesById.get(preferredId)?.[0];
    if (existingPreferred) {
      if (isDeepStrictEqual(existingPreferred.raw, rawCopy)) continue;
      let collision = 2;
      while (true) {
        const candidateId = `${preferredId}#collision-${collision++}`;
        const existingCollision = entriesById.get(candidateId)?.[0];
        if (!existingCollision) {
          id = candidateId;
          break;
        }
        if (isDeepStrictEqual(existingCollision.raw, rawCopy)) {
          id = candidateId;
          break;
        }
      }
      const existingExact = entriesById.get(id)?.[0];
      if (existingExact && isDeepStrictEqual(existingExact.raw, rawCopy)) continue;
    }

    const quarantined: QuarantinedLegacyEntry = { id, reason: 'legacy_origin_unverifiable', raw: rawCopy, quarantinedAt: now };
    next.quarantinedLegacy.push(quarantined);
    const indexed = entriesById.get(id);
    if (indexed) indexed.push(quarantined);
    else entriesById.set(id, [quarantined]);
  }
  return next;
}

export function enqueueForAuthenticatedActor(snapshot: OfflineOutboxSnapshot, authenticatedActorId: string, request: OfflineOutboxRequest, now = new Date().toISOString()): OfflineQueueResult & { snapshot?: OfflineOutboxSnapshot } {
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
  const existing = snapshot.entries.find(entry => entry.ownerUserId === authenticatedActorId && entry.idempotencyKeyHash === idempotencyKeyHash);
  if (existing) {
    if (existing.payloadHash !== payloadHash) return { ok: false, code: 'idempotency_conflict', message: 'This actor-scoped transaction ID was reused with a different payload.' };
    return { ok: true, entry: cloneEntry(existing), replay: true, snapshot: cloneSnapshot(snapshot) };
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
  const next = cloneSnapshot(snapshot); next.entries.push(entry);
  return { ok: true, entry: cloneEntry(entry), replay: false, snapshot: next };
}

export function listOfflineOutboxForActor(snapshot: OfflineOutboxSnapshot, authenticatedActorId: string): OfflineOutboxEntry[] {
  return snapshot.entries.filter(entry => entry.ownerUserId === authenticatedActorId).map(cloneEntry);
}

export function prepareOfflineReplay(snapshot: OfflineOutboxSnapshot, entryId: string, authenticatedActorId: string): OfflineQueueResult & { snapshot?: OfflineOutboxSnapshot } {
  const entry = snapshot.entries.find(item => item.id === entryId);
  if (!entry) return { ok: false, code: 'invalid_request', message: 'Offline queue entry was not found for this account.' };
  if (entry.ownerUserId !== authenticatedActorId) return { ok: false, code: 'actor_mismatch', message: 'Offline queue entry belongs to another account and cannot be replayed.' };
  let actualHash: string;
  try { actualHash = payloadHashFor(authenticatedActorId, { transactionId: entry.transactionId, operation: entry.operation, endpoint: entry.endpoint, method: entry.method, payload: entry.payload }); }
  catch { return { ok: false, code: 'payload_tampered', message: 'Offline queue payload failed canonical validation.' }; }
  if (actualHash !== entry.payloadHash) return { ok: false, code: 'payload_tampered', message: 'Offline queue payload hash does not match its stored receipt.' };
  if (entry.status === 'confirmed' || entry.status === 'rejected' || entry.status === 'conflict_review') return { ok: false, code: 'invalid_request', message: `Offline queue entry is not replayable in status ${entry.status}.` };
  const next = cloneSnapshot(snapshot); const nextEntry = next.entries.find(item => item.id === entryId)!; nextEntry.status = 'awaiting_server';
  return { ok: true, entry: cloneEntry(nextEntry), replay: false, snapshot: next };
}

export function applyDurableOfflineServerReceipt(snapshot: OfflineOutboxSnapshot, entryId: string, authenticatedActorId: string, receipt: DurableOfflineServerReceipt): OfflineQueueResult & { snapshot?: OfflineOutboxSnapshot } {
  const entry = snapshot.entries.find(item => item.id === entryId);
  if (!entry || entry.ownerUserId !== authenticatedActorId) return { ok: false, code: 'actor_mismatch', message: 'No matching account-owned queue entry exists for this receipt.' };
  if (receipt?.durable !== true || receipt.status !== 'committed' || receipt.ownerUserId !== authenticatedActorId || receipt.transactionId !== entry.transactionId || receipt.payloadHash !== entry.payloadHash || typeof receipt.receiptId !== 'string' || !receipt.receiptId.trim()) {
    return { ok: false, code: 'receipt_invalid', message: 'Server receipt is not durable or does not match the account, transaction and payload.' };
  }
  const next = cloneSnapshot(snapshot); const nextEntry = next.entries.find(item => item.id === entryId)!;
  nextEntry.status = 'confirmed'; nextEntry.serverReceiptId = receipt.receiptId;
  if (nextEntry.financialIntent) nextEntry.financialIntent = { ...nextEntry.financialIntent, state: 'settled', confirmedBalanceDelta: 0 };
  return { ok: true, entry: { ...nextEntry }, replay: false, snapshot: next };
}
