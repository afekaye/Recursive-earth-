import { createHash } from "node:crypto";

export const MAX_PENDING_RECEIPT_OUTBOX_ENTRIES = 512;

export interface OfflineReceiptIdentity {
  actor_id: string;
  request_fingerprint: string;
  base_revision: number;
  endpoint: string;
  method: string;
  committed_at: string;
}

export interface ReceiptOutboxEntry extends OfflineReceiptIdentity {
  tx_id: string;
  outcome: "applied";
}

export interface ReceiptArchiveReceipt {
  txId: string;
  actorId: string;
  fingerprint: string;
  endpoint: string;
  method: string;
  baseRevision: number;
  committedAt: string;
  outcome: "applied";
}

export type ReceiptOutboxState = Record<string, ReceiptOutboxEntry>;

export interface ReceiptOutboxAcknowledgement {
  tx_id: string;
  archive_receipt_sha256: string;
}

export interface ReceiptOutboxAcknowledgementResult {
  outbox: ReceiptOutboxState;
  acknowledgement: ReceiptOutboxAcknowledgement;
}

const ENTRY_KEYS = [
  "tx_id", "actor_id", "request_fingerprint", "base_revision",
  "endpoint", "method", "committed_at", "outcome"
] as const;

function fail(code: string): never {
  throw new Error(code);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateTransactionId(txId: unknown): asserts txId is string {
  if (typeof txId !== "string" || txId.length === 0 || txId.length > 256 ||
      txId.trim() !== txId || /[\u0000-\u001f\u007f]/.test(txId)) {
    fail("receipt_outbox_transaction_id_invalid");
  }
}

function validateIdentity(receipt: unknown): asserts receipt is OfflineReceiptIdentity {
  if (!isPlainRecord(receipt) ||
      typeof receipt.actor_id !== "string" || receipt.actor_id.length === 0 || receipt.actor_id.length > 256 ||
      typeof receipt.request_fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(receipt.request_fingerprint) ||
      !Number.isSafeInteger(receipt.base_revision) || (receipt.base_revision as number) < 0 ||
      typeof receipt.endpoint !== "string" || !receipt.endpoint.startsWith("/api/") || receipt.endpoint.length > 512 ||
      typeof receipt.method !== "string" || !/^[A-Z]{3,16}$/.test(receipt.method) ||
      typeof receipt.committed_at !== "string" || !Number.isFinite(Date.parse(receipt.committed_at))) {
    fail("receipt_outbox_identity_invalid");
  }
  if (new Date(receipt.committed_at as string).toISOString() !== receipt.committed_at) {
    fail("receipt_outbox_timestamp_not_canonical");
  }
}

function validateEntry(txId: string, value: unknown): asserts value is ReceiptOutboxEntry {
  validateTransactionId(txId);
  if (!isPlainRecord(value) ||
      Object.keys(value).length !== ENTRY_KEYS.length ||
      ENTRY_KEYS.some(key => !Object.hasOwn(value, key)) ||
      value.tx_id !== txId ||
      value.outcome !== "applied") {
    fail("receipt_outbox_entry_invalid");
  }
  validateIdentity(value);
}

function validateOutbox(value: unknown): asserts value is ReceiptOutboxState {
  if (!isPlainRecord(value)) fail("receipt_outbox_state_invalid");
  const keys = Object.keys(value);
  if (keys.length > MAX_PENDING_RECEIPT_OUTBOX_ENTRIES) {
    fail("receipt_outbox_capacity_exceeded");
  }
  for (const txId of keys) validateEntry(txId, value[txId]);
}

function sameIdentity(left: OfflineReceiptIdentity, right: OfflineReceiptIdentity): boolean {
  return left.actor_id === right.actor_id &&
    left.request_fingerprint === right.request_fingerprint &&
    left.base_revision === right.base_revision &&
    left.endpoint === right.endpoint &&
    left.method === right.method &&
    left.committed_at === right.committed_at;
}

export function enqueueReceiptOutboxEntry(
  current: Readonly<ReceiptOutboxState>,
  txId: string,
  receipt: OfflineReceiptIdentity
): ReceiptOutboxState {
  validateOutbox(current);
  validateTransactionId(txId);
  validateIdentity(receipt);
  const existing = current[txId];
  if (existing) {
    if (existing.outcome !== "applied" || !sameIdentity(existing, receipt)) {
      fail("receipt_outbox_transaction_identity_conflict");
    }
    return { ...current };
  }
  if (Object.keys(current).length >= MAX_PENDING_RECEIPT_OUTBOX_ENTRIES) {
    fail("receipt_outbox_capacity_exceeded");
  }
  const entry: ReceiptOutboxEntry = {
    tx_id: txId,
    actor_id: receipt.actor_id,
    request_fingerprint: receipt.request_fingerprint,
    base_revision: receipt.base_revision,
    endpoint: receipt.endpoint,
    method: receipt.method,
    committed_at: receipt.committed_at,
    outcome: "applied"
  };
  return { ...current, [txId]: entry };
}

export function listPendingReceiptOutbox(
  current: Readonly<ReceiptOutboxState>,
  limit = MAX_PENDING_RECEIPT_OUTBOX_ENTRIES
): ReceiptOutboxEntry[] {
  validateOutbox(current);
  if (!Number.isSafeInteger(limit) || limit < 0 ||
      limit > MAX_PENDING_RECEIPT_OUTBOX_ENTRIES) {
    fail("receipt_outbox_limit_invalid");
  }
  return Object.values(current)
    .sort((left, right) =>
      left.committed_at.localeCompare(right.committed_at) ||
      left.tx_id.localeCompare(right.tx_id)
    )
    .slice(0, limit)
    .map(entry => ({ ...entry }));
}

export function toReceiptArchiveRecord(entry: ReceiptOutboxEntry): ReceiptArchiveReceipt {
  validateEntry(entry.tx_id, entry);
  return {
    txId: entry.tx_id,
    actorId: entry.actor_id,
    fingerprint: entry.request_fingerprint,
    endpoint: entry.endpoint,
    method: entry.method,
    baseRevision: entry.base_revision,
    committedAt: entry.committed_at,
    outcome: entry.outcome
  };
}

export function acknowledgeReceiptOutboxEntry(
  current: Readonly<ReceiptOutboxState>,
  txId: string,
  verifiedArchiveReceipt: ReceiptArchiveReceipt
): ReceiptOutboxAcknowledgementResult {
  validateOutbox(current);
  validateTransactionId(txId);
  const pending = current[txId];
  if (!pending) fail("receipt_outbox_entry_missing");
  const expected = toReceiptArchiveRecord(pending);
  if (!verifiedArchiveReceipt || verifiedArchiveReceipt.txId !== expected.txId ||
      verifiedArchiveReceipt.actorId !== expected.actorId ||
      verifiedArchiveReceipt.fingerprint !== expected.fingerprint ||
      verifiedArchiveReceipt.endpoint !== expected.endpoint ||
      verifiedArchiveReceipt.method !== expected.method ||
      verifiedArchiveReceipt.baseRevision !== expected.baseRevision ||
      verifiedArchiveReceipt.committedAt !== expected.committedAt ||
      verifiedArchiveReceipt.outcome !== expected.outcome) {
    fail("receipt_outbox_archive_readback_mismatch");
  }
  const archiveReceiptSha256 = createHash("sha256")
    .update(JSON.stringify(expected))
    .digest("hex");
  const next = { ...current };
  delete next[txId];
  return {
    outbox: next,
    acknowledgement: {
      tx_id: txId,
      archive_receipt_sha256: archiveReceiptSha256
    }
  };
}

export function assertReceiptOutboxMatchesAuthoritativeReceipts(
  outbox: Readonly<ReceiptOutboxState>,
  authoritativeReceipts: Readonly<Record<string, OfflineReceiptIdentity>>
): number {
  validateOutbox(outbox);
  if (!isPlainRecord(authoritativeReceipts)) fail("receipt_authoritative_ledger_invalid");
  for (const [txId, entry] of Object.entries(outbox)) {
    const receipt = authoritativeReceipts[txId];
    if (!receipt) fail("receipt_outbox_missing_authoritative_receipt");
    validateIdentity(receipt);
    if (!sameIdentity(entry, receipt)) {
      fail("receipt_outbox_authoritative_identity_mismatch");
    }
  }
  return Object.keys(outbox).length;
}
