import { createHash } from "node:crypto";

export const CANONICAL_INNOVATION_JOURNAL_FILE = "innovation-engine-journal-v1.json";
export const MAX_CANONICAL_JOURNAL_BYTES = 16 * 1024 * 1024;
export const MAX_CANONICAL_JOURNAL_EVENTS = 10_000;
export const MAX_CANONICAL_JOURNAL_EVENT_BYTES = 128 * 1024;
export const MAX_CANONICAL_JOURNAL_PAYLOAD_BYTES = 64 * 1024;
export const MAX_CANONICAL_JOURNAL_JSON_DEPTH = 32;
export const EMPTY_CANONICAL_JOURNAL_HEAD = "0".repeat(64);

export interface CanonicalJournalAppendCommand {
  operationId: string;
  idempotencyKey: string;
  eventType: string;
  payload: Readonly<Record<string, unknown>>;
  actor: string;
  occurredAt?: string;
}

export interface CanonicalJournalEvent {
  format_version: 1;
  sequence: number;
  operation_id: string;
  idempotency_key: string;
  event_type: string;
  payload: Readonly<Record<string, unknown>>;
  actor: string;
  occurred_at: string;
  request_sha256: string;
  payload_sha256: string;
  previous_hash: string;
  event_hash: string;
}

export interface CanonicalJournalSnapshot {
  format_version: 1;
  events: CanonicalJournalEvent[];
  head_hash: string;
}

export interface CanonicalJournalReceipt {
  outcome: "committed" | "replayed";
  event: CanonicalJournalEvent;
  headHash: string;
}

export interface CanonicalJournalStorage {
  /** Returns a defensive copy of the current bytes, or null when the journal is absent. */
  readCanonicalJournalBytes(): Buffer | null;
  /** Publishes with compare-and-swap under the store's existing shared transaction coordinator. */
  commitCanonicalJournalBytes(bytes: Buffer, expectedCurrentSha256: string | null): void;
}

export interface CanonicalJournalPort {
  appendDurably(command: CanonicalJournalAppendCommand): Promise<CanonicalJournalReceipt>;
  readSnapshot(): Promise<CanonicalJournalSnapshot>;
  restoreSnapshot(snapshot: CanonicalJournalSnapshot, expectedHead: string): Promise<CanonicalJournalReceipt>;
}

export class CanonicalJournalError extends Error {
  readonly code: "INVALID" | "LIMIT" | "CORRUPT" | "CONFLICT" | "STORAGE";
  constructor(message: string, code: CanonicalJournalError["code"], options?: ErrorOptions) {
    super(message, options);
    this.name = "CanonicalJournalError";
    this.code = code;
  }
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

function fail(message: string, code: CanonicalJournalError["code"] = "INVALID"): never {
  throw new CanonicalJournalError(message, code);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function normalizeJson(value: unknown, depth = 0): JsonValue {
  if (depth > MAX_CANONICAL_JOURNAL_JSON_DEPTH) fail("canonical_journal_json_depth_exceeded", "LIMIT");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) fail("canonical_journal_non_finite_or_negative_zero_number");
    return value;
  }
  if (Array.isArray(value)) return value.map(item => normalizeJson(item, depth + 1));
  if (!isPlainRecord(value)) fail("canonical_journal_json_value_invalid");
  const result: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
  for (const key of Object.keys(value).sort()) {
    if (key === "__proto__" || key === "prototype" || key === "constructor") {
      fail("canonical_journal_unsafe_object_key");
    }
    result[key] = normalizeJson(value[key], depth + 1);
  }
  return result;
}

function canonicalStringify(value: unknown): string {
  return JSON.stringify(normalizeJson(value));
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function exactKeys(value: unknown, expected: readonly string[]): value is Record<string, unknown> {
  if (!isPlainRecord(value)) return false;
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= 256 &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function validateOccurredAt(value: unknown): asserts value is string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    fail("canonical_journal_timestamp_invalid");
  }
  try {
    if (new Date(value).toISOString() !== value) fail("canonical_journal_timestamp_not_canonical");
  } catch {
    fail("canonical_journal_timestamp_invalid");
  }
}

function requestDigest(command: Pick<CanonicalJournalAppendCommand,
  "operationId" | "idempotencyKey" | "eventType" | "payload" | "actor">): string {
  return sha256(canonicalStringify({
    operation_id: command.operationId,
    idempotency_key: command.idempotencyKey,
    event_type: command.eventType,
    payload: command.payload,
    actor: command.actor,
  }));
}

const EVENT_KEYS = [
  "format_version", "sequence", "operation_id", "idempotency_key", "event_type",
  "payload", "actor", "occurred_at", "request_sha256", "payload_sha256",
  "previous_hash", "event_hash",
] as const;

function validateEvent(value: unknown, sequence: number, previousHash: string): asserts value is CanonicalJournalEvent {
  if (!exactKeys(value, EVENT_KEYS) || value.format_version !== 1 ||
      !Number.isSafeInteger(value.sequence) || value.sequence !== sequence ||
      !validId(value.operation_id) || !validId(value.idempotency_key) ||
      typeof value.event_type !== "string" || !/^[A-Z][A-Z0-9_.-]{0,127}$/.test(value.event_type) ||
      !isPlainRecord(value.payload) || !validId(value.actor) ||
      !/^[a-f0-9]{64}$/.test(String(value.request_sha256)) ||
      !/^[a-f0-9]{64}$/.test(String(value.payload_sha256)) ||
      value.previous_hash !== previousHash || !/^[a-f0-9]{64}$/.test(String(value.event_hash))) {
    fail("canonical_journal_event_schema_invalid", "CORRUPT");
  }
  validateOccurredAt(value.occurred_at);
  const payloadBytes = Buffer.from(canonicalStringify(value.payload), "utf8");
  if (payloadBytes.length > MAX_CANONICAL_JOURNAL_PAYLOAD_BYTES) {
    fail("canonical_journal_payload_limit_exceeded", "LIMIT");
  }
  if (sha256(payloadBytes) !== value.payload_sha256) fail("canonical_journal_payload_digest_mismatch", "CORRUPT");
  const request = {
    operationId: value.operation_id,
    idempotencyKey: value.idempotency_key,
    eventType: value.event_type,
    payload: value.payload,
    actor: value.actor,
  };
  if (requestDigest(request) !== value.request_sha256) fail("canonical_journal_request_digest_mismatch", "CORRUPT");
  const { event_hash: _eventHash, ...body } = value;
  if (sha256(canonicalStringify(body)) !== value.event_hash) fail("canonical_journal_event_hash_mismatch", "CORRUPT");
  if (Buffer.byteLength(canonicalStringify(value), "utf8") > MAX_CANONICAL_JOURNAL_EVENT_BYTES) {
    fail("canonical_journal_event_limit_exceeded", "LIMIT");
  }
}

function validateSnapshot(value: unknown): CanonicalJournalSnapshot {
  if (!exactKeys(value, ["format_version", "events", "head_hash"]) ||
      value.format_version !== 1 || !Array.isArray(value.events) ||
      value.events.length > MAX_CANONICAL_JOURNAL_EVENTS ||
      typeof value.head_hash !== "string" || !/^[a-f0-9]{64}$/.test(value.head_hash)) {
    fail("canonical_journal_snapshot_schema_invalid", "CORRUPT");
  }
  const operations = new Map<string, string>();
  const idempotency = new Map<string, string>();
  let previousHash = EMPTY_CANONICAL_JOURNAL_HEAD;
  for (let index = 0; index < value.events.length; index += 1) {
    const event = value.events[index];
    validateEvent(event, index + 1, previousHash);
    const priorOperation = operations.get(event.operation_id);
    const priorIdempotency = idempotency.get(event.idempotency_key);
    if ((priorOperation && priorOperation !== event.request_sha256) ||
        (priorIdempotency && priorIdempotency !== event.request_sha256)) {
      fail("canonical_journal_idempotency_conflict", "CORRUPT");
    }
    if (priorOperation || priorIdempotency) fail("canonical_journal_duplicate_operation", "CORRUPT");
    operations.set(event.operation_id, event.request_sha256);
    idempotency.set(event.idempotency_key, event.request_sha256);
    previousHash = event.event_hash;
  }
  if (value.head_hash !== previousHash) fail("canonical_journal_head_mismatch", "CORRUPT");
  return value as CanonicalJournalSnapshot;
}

function decodeSnapshot(bytes: Buffer | null): CanonicalJournalSnapshot {
  if (bytes === null) return {
    format_version: 1,
    events: [],
    head_hash: EMPTY_CANONICAL_JOURNAL_HEAD,
  };
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_CANONICAL_JOURNAL_BYTES) {
    fail("canonical_journal_total_size_limit_exceeded", "LIMIT");
  }
  let raw: string;
  try { raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { fail("canonical_journal_utf8_invalid", "CORRUPT"); }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { fail("canonical_journal_json_invalid", "CORRUPT"); }
  const snapshot = validateSnapshot(parsed);
  if (canonicalStringify(snapshot) !== raw) fail("canonical_journal_json_not_canonical", "CORRUPT");
  return snapshot;
}

function cloneEvent(event: CanonicalJournalEvent): CanonicalJournalEvent {
  return JSON.parse(canonicalStringify(event)) as CanonicalJournalEvent;
}

export class CanonicalInnovationJournal implements CanonicalJournalPort {
  constructor(private readonly storage: CanonicalJournalStorage, private readonly maxCasAttempts = 8) {
    if (!storage || typeof storage.readCanonicalJournalBytes !== "function" ||
        typeof storage.commitCanonicalJournalBytes !== "function" ||
        !Number.isSafeInteger(maxCasAttempts) || maxCasAttempts < 1 || maxCasAttempts > 32) {
      fail("canonical_journal_storage_contract_invalid");
    }
  }

  async readSnapshot(): Promise<CanonicalJournalSnapshot> {
    return decodeSnapshot(this.storage.readCanonicalJournalBytes());
  }

  async appendDurably(command: CanonicalJournalAppendCommand): Promise<CanonicalJournalReceipt> {
    if (!command || !validId(command.operationId) || !validId(command.idempotencyKey) ||
        typeof command.eventType !== "string" || !/^[A-Z][A-Z0-9_.-]{0,127}$/.test(command.eventType) ||
        !isPlainRecord(command.payload) || !validId(command.actor)) {
      fail("canonical_journal_append_command_invalid");
    }
    const normalizedPayload = normalizeJson(command.payload) as Record<string, JsonValue>;
    const request = {
      operationId: command.operationId,
      idempotencyKey: command.idempotencyKey,
      eventType: command.eventType,
      payload: normalizedPayload,
      actor: command.actor,
    };
    const requestHash = requestDigest(request);
    const occurredAt = command.occurredAt ?? new Date().toISOString();
    validateOccurredAt(occurredAt);
    for (let attempt = 0; attempt < this.maxCasAttempts; attempt += 1) {
      const currentBytes = this.storage.readCanonicalJournalBytes();
      const current = decodeSnapshot(currentBytes);
      const existing = current.events.find(event =>
        event.operation_id === request.operationId || event.idempotency_key === request.idempotencyKey
      );
      if (existing) {
        if (existing.operation_id !== request.operationId ||
            existing.idempotency_key !== request.idempotencyKey ||
            existing.request_sha256 !== requestHash) {
          fail("canonical_journal_idempotency_conflict", "CONFLICT");
        }
        return { outcome: "replayed", event: cloneEvent(existing), headHash: current.head_hash };
      }
      if (current.events.length >= MAX_CANONICAL_JOURNAL_EVENTS) {
        fail("canonical_journal_event_count_limit_exceeded", "LIMIT");
      }
      const payloadBytes = Buffer.from(canonicalStringify(normalizedPayload), "utf8");
      if (payloadBytes.length > MAX_CANONICAL_JOURNAL_PAYLOAD_BYTES) {
        fail("canonical_journal_payload_limit_exceeded", "LIMIT");
      }
      const body = {
        format_version: 1 as const,
        sequence: current.events.length + 1,
        operation_id: request.operationId,
        idempotency_key: request.idempotencyKey,
        event_type: request.eventType,
        payload: normalizedPayload,
        actor: request.actor,
        occurred_at: occurredAt,
        request_sha256: requestHash,
        payload_sha256: sha256(payloadBytes),
        previous_hash: current.head_hash,
      };
      const event: CanonicalJournalEvent = {
        ...body,
        event_hash: sha256(canonicalStringify(body)),
      };
      validateEvent(event, body.sequence, current.head_hash);
      const next: CanonicalJournalSnapshot = {
        format_version: 1,
        events: [...current.events, event],
        head_hash: event.event_hash,
      };
      const bytes = Buffer.from(canonicalStringify(next), "utf8");
      if (bytes.length > MAX_CANONICAL_JOURNAL_BYTES) {
        fail("canonical_journal_total_size_limit_exceeded", "LIMIT");
      }
      try {
        this.storage.commitCanonicalJournalBytes(bytes, currentBytes === null ? null : sha256(currentBytes));
        return { outcome: "committed", event: cloneEvent(event), headHash: next.head_hash };
      } catch (error) {
        if (error && typeof error === "object" &&
            (error as { code?: unknown }).code === "CONFLICT") continue;
        throw new CanonicalJournalError("canonical_journal_durable_commit_failed", "STORAGE", { cause: error });
      }
    }
    fail("canonical_journal_compare_and_swap_retry_exhausted", "CONFLICT");
  }

  async restoreSnapshot(snapshot: CanonicalJournalSnapshot, expectedHead: string): Promise<CanonicalJournalReceipt> {
    if (typeof expectedHead !== "string" || !/^[a-f0-9]{64}$/.test(expectedHead)) {
      fail("canonical_journal_restore_expected_head_invalid");
    }
    const candidate = validateSnapshot(JSON.parse(canonicalStringify(snapshot)));
    const currentBytes = this.storage.readCanonicalJournalBytes();
    const current = decodeSnapshot(currentBytes);
    if (current.head_hash !== expectedHead) fail("canonical_journal_restore_head_conflict", "CONFLICT");
    if (candidate.events.length < current.events.length ||
        current.events.some((event, index) => candidate.events[index]?.event_hash !== event.event_hash)) {
      fail("canonical_journal_restore_would_truncate_history", "CONFLICT");
    }
    const bytes = Buffer.from(canonicalStringify(candidate), "utf8");
    if (bytes.length > MAX_CANONICAL_JOURNAL_BYTES) fail("canonical_journal_total_size_limit_exceeded", "LIMIT");
    try {
      this.storage.commitCanonicalJournalBytes(bytes, currentBytes === null ? null : sha256(currentBytes));
    } catch (error) {
      throw new CanonicalJournalError("canonical_journal_restore_commit_failed", "STORAGE", { cause: error });
    }
    const event = candidate.events.at(-1);
    if (!event) {
      return {
        outcome: "committed",
        event: {
          format_version: 1, sequence: 0, operation_id: "restore-empty", idempotency_key: "restore-empty",
          event_type: "JOURNAL.RESTORED", payload: {}, actor: "system", occurred_at: new Date(0).toISOString(),
          request_sha256: sha256(""), payload_sha256: sha256("{}"),
          previous_hash: EMPTY_CANONICAL_JOURNAL_HEAD, event_hash: EMPTY_CANONICAL_JOURNAL_HEAD,
        },
        headHash: candidate.head_hash,
      };
    }
    return { outcome: "committed", event: cloneEvent(event), headHash: candidate.head_hash };
  }
}
