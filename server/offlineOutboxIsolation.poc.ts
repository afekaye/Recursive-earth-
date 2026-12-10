import { createHash } from 'node:crypto';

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
export type DurableOfflineServerReceipt = { receiptId: string; ownerUserId: string; transactionId: string; payloadHash: string; status: 'committed'; durable: true; signature: string };
export type DurableOfflineReceiptVerifier = (receipt: DurableOfflineServerReceipt, expected: { ownerUserId: string; transactionId: string; payloadHash: string }) => boolean;

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Payload numbers must be finite.');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (let index = 0; index < value.length; index++) {
      if (!Object.prototype.hasOwnProperty.call(value, index)) throw new Error('Sparse arrays are not valid canonical JSON.');
      items.push(canonicalJson(value[index]));
    }
    return `[${items.join(',')}]`;
  }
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
  return JSON.parse(JSON.stringify(snapshot)) as OfflineOutboxSnapshot;
}
export function createOfflineOutboxSnapshot(): OfflineOutboxSnapshot {
  return { schemaVersion: 1, entries: [], quarantinedLegacy: [] };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
function isValidTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

/**
 * Runtime validation for snapshots crossing storage/migration boundaries.
 * Invalid state is rejected as a whole; callers must preserve the original bytes
 * for quarantine/recovery rather than treating an invalid snapshot as empty.
 */
export function validateOfflineOutboxSnapshot(value: unknown): value is OfflineOutboxSnapshot {
  try {
    if (!isPlainRecord(value) || value.schemaVersion !== 1 ||
        !Array.isArray(value.entries) || !Array.isArray(value.quarantinedLegacy)) return false;
    const entryIds = new Set<string>();
    const idempotencyKeys = new Set<string>();
    for (const candidate of value.entries) {
      if (!isPlainRecord(candidate)) return false;
      const entry = candidate as unknown as OfflineOutboxEntry;
      if (!isNonEmptyString(entry.id) || !isNonEmptyString(entry.ownerUserId) ||
          !isNonEmptyString(entry.transactionId) || !isNonEmptyString(entry.endpoint) ||
          !isValidTimestamp(entry.createdAt) ||
          !['descendant_create', 'descendant_evolve', 'recoin_transfer'].includes(entry.operation) ||
          !['POST', 'PATCH'].includes(entry.method) ||
          !['queued_local', 'awaiting_server', 'conflict_review', 'rejected', 'confirmed'].includes(entry.status) ||
          !isPlainRecord(entry.payload) ||
          !/^[a-f0-9]{64}$/.test(entry.payloadHash) ||
          !/^[a-f0-9]{64}$/.test(entry.idempotencyKeyHash) ||
          entry.id !== `outbox:${entry.idempotencyKeyHash}` ||
          entryIds.has(entry.id) || idempotencyKeys.has(entry.idempotencyKeyHash)) return false;
      const request: OfflineOutboxRequest = {
        transactionId: entry.transactionId, operation: entry.operation,
        endpoint: entry.endpoint, method: entry.method, payload: entry.payload,
      };
      if (!isAllowedOfflineOperation(request) ||
          payloadHashFor(entry.ownerUserId, request) !== entry.payloadHash ||
          idempotencyHashFor(entry.ownerUserId, entry.transactionId) !== entry.idempotencyKeyHash) return false;
      if (entry.status === 'confirmed') {
        if (!isNonEmptyString(entry.serverReceiptId)) return false;
      } else if (entry.serverReceiptId !== undefined) return false;
      if (entry.operation === 'recoin_transfer') {
        const intent = entry.financialIntent;
        if (!isPlainRecord(intent) || typeof entry.payload.amount !== 'number' ||
            !Number.isSafeInteger(entry.payload.amount) || entry.payload.amount <= 0 ||
            !isNonEmptyString(entry.payload.to_wallet_id) ||
            intent.unit !== 'RECOIN' || intent.amount !== entry.payload.amount ||
            intent.destinationWalletId !== entry.payload.to_wallet_id ||
            intent.confirmedBalanceDelta !== 0 ||
            (entry.status === 'confirmed' ? intent.state !== 'settled' : intent.state !== 'draft_only')) return false;
      } else if (entry.financialIntent !== undefined) return false;
      entryIds.add(entry.id);
      idempotencyKeys.add(entry.idempotencyKeyHash);
    }
    const quarantineIds = new Set<string>();
    for (const candidate of value.quarantinedLegacy) {
      if (!isPlainRecord(candidate) || !isNonEmptyString(candidate.id) ||
          candidate.reason !== 'legacy_origin_unverifiable' ||
          !isValidTimestamp(candidate.quarantinedAt) || quarantineIds.has(candidate.id)) return false;
      canonicalJson(candidate.raw);
      quarantineIds.add(candidate.id);
    }
    return true;
  } catch {
    return false;
  }
}

/** Legacy browser-global queue rows have no verifiable origin grant. Preserve every row in quarantine. */
export function quarantineLegacyOfflineEntries(snapshot: OfflineOutboxSnapshot, legacyRows: unknown[], now = new Date().toISOString()): OfflineOutboxSnapshot {
  if (!validateOfflineOutboxSnapshot(snapshot)) throw new Error('Offline outbox snapshot is invalid; preserve original data for recovery.');
  if (!Array.isArray(legacyRows)) throw new Error('Legacy queue rows must be an array.');
  const next = cloneSnapshot(snapshot);
  const occurrenceByBaseId = new Map<string, number>();
  for (let index = 0; index < legacyRows.length; index++) {
    const raw = legacyRows[index];
    const candidate = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const baseId = typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id : `legacy-unidentified-${index}`;
    const occurrence = (occurrenceByBaseId.get(baseId) || 0) + 1;
    occurrenceByBaseId.set(baseId, occurrence);
    const preferredId = occurrence === 1 ? baseId : `${baseId}#duplicate-${occurrence}`;
    const rawCopy = JSON.parse(JSON.stringify(raw ?? null));
    const rawFingerprint = JSON.stringify(rawCopy);

    let id = preferredId;
    const existingPreferred = next.quarantinedLegacy.find(item => item.id === preferredId);
    if (existingPreferred) {
      if (JSON.stringify(existingPreferred.raw) === rawFingerprint) continue;
      let collision = 2;
      while (true) {
        const candidateId = `${preferredId}#collision-${collision++}`;
        const existingCollision = next.quarantinedLegacy.find(item => item.id === candidateId);
        if (!existingCollision) {
          id = candidateId;
          break;
        }
        if (JSON.stringify(existingCollision.raw) === rawFingerprint) {
          id = candidateId;
          break;
        }
      }
      const existingExact = next.quarantinedLegacy.find(item => item.id === id);
      if (existingExact && JSON.stringify(existingExact.raw) === rawFingerprint) continue;
    }

    next.quarantinedLegacy.push({ id, reason: 'legacy_origin_unverifiable', raw: rawCopy, quarantinedAt: now });
  }
  return next;
}

export function enqueueForAuthenticatedActor(snapshot: OfflineOutboxSnapshot, authenticatedActorId: string, request: OfflineOutboxRequest, now = new Date().toISOString()): OfflineQueueResult & { snapshot?: OfflineOutboxSnapshot } {
  if (!validateOfflineOutboxSnapshot(snapshot)) return { ok: false, code: 'invalid_request', message: 'Offline outbox snapshot is invalid; preserve original data for recovery.' };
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
    ? { unit: 'RECOIN' as const, amount: request.payload.amount as number, destinationWalletId: request.payload.to_wallet_id as string, state: 'draft_only' as const, confirmedBalanceDelta: 0 as const }
    : undefined;
  if (financialIntent && (typeof request.payload.amount !== 'number' || !Number.isSafeInteger(financialIntent.amount) || financialIntent.amount <= 0 || typeof request.payload.to_wallet_id !== 'string' || !financialIntent.destinationWalletId.trim())) {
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
  if (!validateOfflineOutboxSnapshot(snapshot)) throw new Error('Offline outbox snapshot is invalid; preserve original data for recovery.');
  if (!isNonEmptyString(authenticatedActorId)) throw new Error('Authenticated actor ID is required.');
  return snapshot.entries.filter(entry => entry.ownerUserId === authenticatedActorId).map(cloneEntry);
}

export function prepareOfflineReplay(snapshot: OfflineOutboxSnapshot, entryId: string, authenticatedActorId: string): OfflineQueueResult & { snapshot?: OfflineOutboxSnapshot } {
  if (!isPlainRecord(snapshot) || !Array.isArray(snapshot.entries)) return { ok: false, code: 'invalid_request', message: 'Offline outbox snapshot is invalid; preserve original data for recovery.' };
  const candidate = snapshot.entries.find(item => isPlainRecord(item) && item.id === entryId);
  if (!candidate || !isPlainRecord(candidate)) return { ok: false, code: 'invalid_request', message: 'Offline queue entry was not found for this account.' };
  const entry = candidate as unknown as OfflineOutboxEntry;
  if (entry.ownerUserId !== authenticatedActorId) return { ok: false, code: 'actor_mismatch', message: 'Offline queue entry belongs to another account and cannot be replayed.' };
  let actualHash: string;
  try { actualHash = payloadHashFor(authenticatedActorId, { transactionId: entry.transactionId, operation: entry.operation, endpoint: entry.endpoint, method: entry.method, payload: entry.payload }); }
  catch { return { ok: false, code: 'payload_tampered', message: 'Offline queue payload failed canonical validation.' }; }
  if (actualHash !== entry.payloadHash) return { ok: false, code: 'payload_tampered', message: 'Offline queue payload hash does not match its stored receipt.' };
  if (!validateOfflineOutboxSnapshot(snapshot)) return { ok: false, code: 'invalid_request', message: 'Offline outbox snapshot is structurally invalid; preserve original data for recovery.' };
  if (entry.status === 'confirmed' || entry.status === 'rejected' || entry.status === 'conflict_review') return { ok: false, code: 'invalid_request', message: `Offline queue entry is not replayable in status ${entry.status}.` };
  const next = cloneSnapshot(snapshot); const nextEntry = next.entries.find(item => item.id === entryId)!; nextEntry.status = 'awaiting_server';
  return { ok: true, entry: cloneEntry(nextEntry), replay: false, snapshot: next };
}

export function applyDurableOfflineServerReceipt(snapshot: OfflineOutboxSnapshot, entryId: string, authenticatedActorId: string, receipt: DurableOfflineServerReceipt, verifyServerReceipt: DurableOfflineReceiptVerifier): OfflineQueueResult & { snapshot?: OfflineOutboxSnapshot } {
  if (!isPlainRecord(snapshot) || !Array.isArray(snapshot.entries)) return { ok: false, code: 'invalid_request', message: 'Offline outbox snapshot is invalid; preserve original data for recovery.' };
  const candidate = snapshot.entries.find(item => isPlainRecord(item) && item.id === entryId);
  if (!candidate || !isPlainRecord(candidate) || candidate.ownerUserId !== authenticatedActorId) return { ok: false, code: 'actor_mismatch', message: 'No matching account-owned queue entry exists for this receipt.' };
  const entry = candidate as unknown as OfflineOutboxEntry;
  let actualPayloadHash: string;
  try {
    actualPayloadHash = payloadHashFor(authenticatedActorId, {
      transactionId: entry.transactionId,
      operation: entry.operation,
      endpoint: entry.endpoint,
      method: entry.method,
      payload: entry.payload,
    });
  } catch {
    return { ok: false, code: 'payload_tampered', message: 'Offline queue payload failed canonical validation before receipt application.' };
  }
  if (actualPayloadHash !== entry.payloadHash) {
    return { ok: false, code: 'payload_tampered', message: 'Offline queue payload hash does not match its stored receipt before settlement.' };
  }
  if (!validateOfflineOutboxSnapshot(snapshot)) return { ok: false, code: 'invalid_request', message: 'Offline outbox snapshot is structurally invalid; preserve original data for recovery.' };
  const receiptMatches = receipt?.durable === true && receipt.status === 'committed' && receipt.ownerUserId === authenticatedActorId && receipt.transactionId === entry.transactionId && receipt.payloadHash === entry.payloadHash && typeof receipt.receiptId === 'string' && Boolean(receipt.receiptId.trim()) && typeof receipt.signature === 'string' && Boolean(receipt.signature.trim());
  let trustedSignatureVerified = false;
  if (receiptMatches && typeof verifyServerReceipt === 'function') {
    try {
      trustedSignatureVerified = verifyServerReceipt(receipt, { ownerUserId: authenticatedActorId, transactionId: entry.transactionId, payloadHash: entry.payloadHash }) === true;
    } catch {
      trustedSignatureVerified = false;
    }
  }
  if (!receiptMatches || !trustedSignatureVerified) {
    return { ok: false, code: 'receipt_invalid', message: 'Server receipt is not trusted or does not match the account, transaction and payload.' };
  }
  if (entry.status === 'confirmed') {
    if (entry.serverReceiptId === receipt.receiptId) {
      return { ok: true, entry: cloneEntry(entry), replay: true, snapshot: cloneSnapshot(snapshot) };
    }
    return { ok: false, code: 'idempotency_conflict', message: 'A different server receipt is already bound to this confirmed transaction.' };
  }
  if (entry.status === 'rejected' || entry.status === 'conflict_review') {
    return { ok: false, code: 'invalid_request', message: `Offline queue entry cannot be confirmed from status ${entry.status}.` };
  }
  if (entry.status !== 'awaiting_server') {
    return { ok: false, code: 'invalid_request', message: `Offline queue entry must be awaiting server replay before receipt confirmation; current status is ${entry.status}.` };
  }
  const next = cloneSnapshot(snapshot); const nextEntry = next.entries.find(item => item.id === entryId)!;
  nextEntry.status = 'confirmed'; nextEntry.serverReceiptId = receipt.receiptId;
  if (nextEntry.financialIntent) nextEntry.financialIntent = { ...nextEntry.financialIntent, state: 'settled', confirmedBalanceDelta: 0 };
  return { ok: true, entry: { ...nextEntry }, replay: false, snapshot: next };
}
