import { createHash } from "node:crypto";

export const CANONICAL_EMERGENCY_STOP_OUTBOX_FILE = "emergency-stop-outbox-v1.json";
export const MAX_EMERGENCY_STOP_OUTBOX_BYTES = 4 * 1024 * 1024;
export const MAX_EMERGENCY_STOP_EVENTS = 1_024;
export const MAX_PENDING_EMERGENCY_STOP_EVENTS = 128;
export const MAX_EMERGENCY_STOP_ACKNOWLEDGEMENTS = 1_024;
export const MAX_EMERGENCY_STOP_EVENT_BYTES = 8 * 1024;
export const MAX_EMERGENCY_STOP_ACK_BYTES = 4 * 1024;
export const EMPTY_EMERGENCY_STOP_HEAD = "0".repeat(64);

export type EmergencyStopSeverity = "critical" | "high";
export interface EmergencyStopCommand {
  eventId: string;
  operationId: string;
  idempotencyKey: string;
  scope: string;
  severity: EmergencyStopSeverity;
  reasonCode: string;
  reason: string;
  actorId: string;
  source: string;
  issuedAt: string;
  details?: Readonly<Record<string, unknown>>;
}
export interface CanonicalEmergencyStopEvent {
  format_version: 1;
  sequence: number;
  event_id: string;
  operation_id: string;
  idempotency_key: string;
  scope: string;
  severity: EmergencyStopSeverity;
  reason_code: string;
  reason: string;
  actor_id: string;
  source: string;
  issued_at: string;
  details: Readonly<Record<string, JsonValue>>;
  request_sha256: string;
  previous_hash: string;
  event_hash: string;
}
export interface EmergencyStopAcknowledgement {
  acknowledgementId: string;
  operationId: string;
  idempotencyKey: string;
  eventId: string;
  eventHash: string;
  authorityId: string;
  keyId: string;
  algorithm: "Ed25519";
  signedAt: string;
  signature: string;
}
export interface EmergencyStopAuthority {
  authorityId: string;
  keyId: string;
  enabled: boolean;
  scopes: readonly string[];
}
export interface EmergencyStopAcknowledgementVerifier {
  /** Resolve authority identity, key binding, enabled state and scope grants from the authoritative trust source. */
  resolveAuthority(scope: string, authorityId: string, keyId: string): Promise<EmergencyStopAuthority>;
  /** Verify the actual Ed25519 signature; a caller-supplied verified flag is never accepted. */
  verifyEd25519(input: {
    authorityId: string;
    keyId: string;
    canonicalPayload: Uint8Array;
    signature: Uint8Array;
  }): Promise<boolean>;
}
export interface CanonicalEmergencyStopAcknowledgementReceipt {
  format_version: 1;
  sequence: number;
  acknowledgement_id: string;
  operation_id: string;
  idempotency_key: string;
  event_id: string;
  event_hash: string;
  authority_id: string;
  key_id: string;
  algorithm: "Ed25519";
  signed_at: string;
  signature: string;
  request_sha256: string;
  previous_hash: string;
  receipt_hash: string;
}
export interface CanonicalEmergencyStopSnapshot {
  format_version: 1;
  events: CanonicalEmergencyStopEvent[];
  event_head_hash: string;
  acknowledgements: CanonicalEmergencyStopAcknowledgementReceipt[];
  acknowledgement_head_hash: string;
}
export interface EmergencyStopOutboxStorage {
  readCanonicalEmergencyStopOutboxBytes(): Buffer | null;
  commitCanonicalEmergencyStopOutboxBytes(bytes: Buffer, expectedCurrentSha256: string | null): void;
}
export interface EmergencyStopOutboxReceipt {
  outcome: "committed" | "replayed";
  event: CanonicalEmergencyStopEvent;
  pendingCount: number;
  eventHeadHash: string;
}
export interface EmergencyStopAcknowledgementReceipt {
  outcome: "committed" | "replayed";
  acknowledgement: CanonicalEmergencyStopAcknowledgementReceipt;
  pendingCount: number;
  acknowledgementHeadHash: string;
}
export class CanonicalEmergencyStopOutboxError extends Error {
  readonly code: "INVALID" | "LIMIT" | "CORRUPT" | "CONFLICT" | "AUTHORITY" | "STORAGE";
  constructor(message: string, code: CanonicalEmergencyStopOutboxError["code"], options?: ErrorOptions) {
    super(message, options);
    this.name = "CanonicalEmergencyStopOutboxError";
    this.code = code;
  }
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
function fail(message: string, code: CanonicalEmergencyStopOutboxError["code"] = "INVALID"): never {
  throw new CanonicalEmergencyStopOutboxError(message, code);
}
function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function normalize(value: unknown, depth = 0): JsonValue {
  if (depth > 12) fail("emergency_stop_json_depth_exceeded", "LIMIT");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) fail("emergency_stop_json_number_invalid");
    return value;
  }
  if (Array.isArray(value)) return value.map(item => normalize(item, depth + 1));
  if (!isRecord(value)) fail("emergency_stop_json_value_invalid");
  const output: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
  for (const key of Object.keys(value).sort()) {
    if (key === "__proto__" || key === "prototype" || key === "constructor") fail("emergency_stop_unsafe_json_key");
    output[key] = normalize(value[key], depth + 1);
  }
  return output;
}
function canonical(value: unknown): string { return JSON.stringify(normalize(value)); }
function sha256(value: string | Buffer | Uint8Array): string { return createHash("sha256").update(value).digest("hex"); }
function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 192 &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}
function validTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return false;
  try { return new Date(value).toISOString() === value; } catch { return false; }
}
function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value).sort(), expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, i) => key === expected[i]);
}
function validateEventShape(value: unknown, sequence: number, previousHash: string): asserts value is CanonicalEmergencyStopEvent {
  const keys = ["format_version","sequence","event_id","operation_id","idempotency_key","scope","severity",
    "reason_code","reason","actor_id","source","issued_at","details","request_sha256","previous_hash","event_hash"];
  if (!exactKeys(value, keys) || value.format_version !== 1 || value.sequence !== sequence ||
      !Number.isSafeInteger(value.sequence) || !validId(value.event_id) || !validId(value.operation_id) ||
      !validId(value.idempotency_key) || typeof value.scope !== "string" ||
      !/^[a-z][a-z0-9._:-]{0,127}$/.test(value.scope) ||
      (value.severity !== "critical" && value.severity !== "high") ||
      typeof value.reason_code !== "string" || !/^[A-Z][A-Z0-9_.-]{0,95}$/.test(value.reason_code) ||
      typeof value.reason !== "string" || value.reason.length < 1 || value.reason.length > 512 ||
      !validId(value.actor_id) || !validId(value.source) || !validTimestamp(value.issued_at) ||
      !isRecord(value.details) || !/^[a-f0-9]{64}$/.test(String(value.request_sha256)) ||
      value.previous_hash !== previousHash || !/^[a-f0-9]{64}$/.test(String(value.event_hash))) {
    fail("emergency_stop_event_schema_invalid", "CORRUPT");
  }
  const detailsBytes = Buffer.from(canonical(value.details), "utf8");
  const eventBytes = Buffer.byteLength(canonical(value), "utf8");
  if (detailsBytes.length > 4 * 1024 || eventBytes > MAX_EMERGENCY_STOP_EVENT_BYTES) {
    fail("emergency_stop_event_size_limit_exceeded", "LIMIT");
  }
  const { event_hash: _hash, ...body } = value;
  if (sha256(canonical(body)) !== value.event_hash) fail("emergency_stop_event_hash_mismatch", "CORRUPT");
  const request = {
    event_id: value.event_id, operation_id: value.operation_id, idempotency_key: value.idempotency_key,
    scope: value.scope, severity: value.severity, reason_code: value.reason_code, reason: value.reason,
    actor_id: value.actor_id, source: value.source, issued_at: value.issued_at, details: value.details,
  };
  if (sha256(canonical(request)) !== value.request_sha256) fail("emergency_stop_event_request_digest_mismatch", "CORRUPT");
}
function ackPayload(ack: EmergencyStopAcknowledgement): Record<string, unknown> {
  return {
    format_version: 1, acknowledgement_id: ack.acknowledgementId, operation_id: ack.operationId,
    idempotency_key: ack.idempotencyKey, event_id: ack.eventId, event_hash: ack.eventHash,
    authority_id: ack.authorityId, key_id: ack.keyId, algorithm: ack.algorithm, signed_at: ack.signedAt,
  };
}
function validateAckShape(value: unknown, sequence: number, previousHash: string): asserts value is CanonicalEmergencyStopAcknowledgementReceipt {
  const keys = ["format_version","sequence","acknowledgement_id","operation_id","idempotency_key","event_id",
    "event_hash","authority_id","key_id","algorithm","signed_at","signature","request_sha256","previous_hash","receipt_hash"];
  if (!exactKeys(value, keys) || value.format_version !== 1 || value.sequence !== sequence ||
      !Number.isSafeInteger(value.sequence) || !validId(value.acknowledgement_id) ||
      !validId(value.operation_id) || !validId(value.idempotency_key) || !validId(value.event_id) ||
      !/^[a-f0-9]{64}$/.test(String(value.event_hash)) || !validId(value.authority_id) ||
      !validId(value.key_id) || value.algorithm !== "Ed25519" || !validTimestamp(value.signed_at) ||
      typeof value.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(value.signature) ||
      !/^[a-f0-9]{64}$/.test(String(value.request_sha256)) || value.previous_hash !== previousHash ||
      !/^[a-f0-9]{64}$/.test(String(value.receipt_hash))) fail("emergency_stop_acknowledgement_schema_invalid", "CORRUPT");
  const { receipt_hash: _hash, ...body } = value;
  if (sha256(canonical(body)) !== value.receipt_hash) fail("emergency_stop_acknowledgement_hash_mismatch", "CORRUPT");
  const request = {
    acknowledgement_id: value.acknowledgement_id, operation_id: value.operation_id,
    idempotency_key: value.idempotency_key, event_id: value.event_id, event_hash: value.event_hash,
    authority_id: value.authority_id, key_id: value.key_id, algorithm: value.algorithm, signed_at: value.signed_at,
    signature: value.signature,
  };
  if (sha256(canonical(request)) !== value.request_sha256) fail("emergency_stop_acknowledgement_request_digest_mismatch", "CORRUPT");
  if (Buffer.byteLength(canonical(value), "utf8") > MAX_EMERGENCY_STOP_ACK_BYTES) fail("emergency_stop_acknowledgement_size_limit_exceeded", "LIMIT");
}
function decode(bytes: Buffer | null): CanonicalEmergencyStopSnapshot {
  if (bytes === null) return { format_version: 1, events: [], event_head_hash: EMPTY_EMERGENCY_STOP_HEAD,
    acknowledgements: [], acknowledgement_head_hash: EMPTY_EMERGENCY_STOP_HEAD };
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_EMERGENCY_STOP_OUTBOX_BYTES) fail("emergency_stop_outbox_size_limit_exceeded", "LIMIT");
  let raw: string;
  try { raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { fail("emergency_stop_outbox_utf8_invalid", "CORRUPT"); }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { fail("emergency_stop_outbox_json_invalid", "CORRUPT"); }
  if (!exactKeys(parsed, ["format_version","events","event_head_hash","acknowledgements","acknowledgement_head_hash"]) ||
      parsed.format_version !== 1 || !Array.isArray(parsed.events) || parsed.events.length > MAX_EMERGENCY_STOP_EVENTS ||
      !Array.isArray(parsed.acknowledgements) || parsed.acknowledgements.length > MAX_EMERGENCY_STOP_ACKNOWLEDGEMENTS ||
      !/^[a-f0-9]{64}$/.test(String(parsed.event_head_hash)) ||
      !/^[a-f0-9]{64}$/.test(String(parsed.acknowledgement_head_hash))) fail("emergency_stop_outbox_schema_invalid", "CORRUPT");
  let eventHead = EMPTY_EMERGENCY_STOP_HEAD;
  const eventIds = new Set<string>(), operations = new Set<string>(), idempotency = new Set<string>();
  const eventsById = new Map<string, CanonicalEmergencyStopEvent>();
  for (let i = 0; i < parsed.events.length; i++) {
    const event = parsed.events[i];
    validateEventShape(event, i + 1, eventHead);
    if (eventIds.has(event.event_id) || operations.has(event.operation_id) || idempotency.has(event.idempotency_key)) {
      fail("emergency_stop_event_identity_duplicate", "CORRUPT");
    }
    eventIds.add(event.event_id); operations.add(event.operation_id); idempotency.add(event.idempotency_key);
    eventsById.set(event.event_id, event); eventHead = event.event_hash;
  }
  if (parsed.event_head_hash !== eventHead) fail("emergency_stop_event_head_mismatch", "CORRUPT");
  let ackHead = EMPTY_EMERGENCY_STOP_HEAD;
  const ackIds = new Set<string>(), ackOps = new Set<string>(), ackKeys = new Set<string>(), acknowledgedEvents = new Set<string>();
  for (let i = 0; i < parsed.acknowledgements.length; i++) {
    const ack = parsed.acknowledgements[i];
    validateAckShape(ack, i + 1, ackHead);
    const event = eventsById.get(ack.event_id);
    if (!event || event.event_hash !== ack.event_hash || ackIds.has(ack.acknowledgement_id) ||
        ackOps.has(ack.operation_id) || ackKeys.has(ack.idempotency_key) || acknowledgedEvents.has(ack.event_id)) {
      fail("emergency_stop_acknowledgement_event_binding_invalid", "CORRUPT");
    }
    ackIds.add(ack.acknowledgement_id); ackOps.add(ack.operation_id); ackKeys.add(ack.idempotency_key);
    acknowledgedEvents.add(ack.event_id); ackHead = ack.receipt_hash;
  }
  if (parsed.acknowledgement_head_hash !== ackHead) fail("emergency_stop_acknowledgement_head_mismatch", "CORRUPT");
  if (parsed.events.length - acknowledgedEvents.size > MAX_PENDING_EMERGENCY_STOP_EVENTS) {
    fail("emergency_stop_pending_capacity_exceeded", "LIMIT");
  }
  if (canonical(parsed) !== raw) fail("emergency_stop_outbox_json_not_canonical", "CORRUPT");
  return parsed as unknown as CanonicalEmergencyStopSnapshot;
}
function clone<T>(value: T): T { return JSON.parse(canonical(value)) as T; }
function eventRequest(command: EmergencyStopCommand): Record<string, unknown> {
  return { event_id: command.eventId, operation_id: command.operationId, idempotency_key: command.idempotencyKey,
    scope: command.scope, severity: command.severity, reason_code: command.reasonCode, reason: command.reason,
    actor_id: command.actorId, source: command.source, issued_at: command.issuedAt, details: command.details ?? {} };
}
function ackRequest(ack: EmergencyStopAcknowledgement): Record<string, unknown> {
  return { acknowledgement_id: ack.acknowledgementId, operation_id: ack.operationId,
    idempotency_key: ack.idempotencyKey, event_id: ack.eventId, event_hash: ack.eventHash,
    authority_id: ack.authorityId, key_id: ack.keyId, algorithm: ack.algorithm, signed_at: ack.signedAt,
    signature: ack.signature };
}
function pendingEvents(snapshot: CanonicalEmergencyStopSnapshot, limit: number): CanonicalEmergencyStopEvent[] {
  const acknowledged = new Set(snapshot.acknowledgements.map(item => item.event_id));
  return snapshot.events.filter(event => !acknowledged.has(event.event_id)).slice(0, limit).map(clone);
}
export class CanonicalEmergencyStopOutbox {
  constructor(private readonly storage: EmergencyStopOutboxStorage,
    private readonly verifier: EmergencyStopAcknowledgementVerifier, private readonly maxCasAttempts = 8) {
    if (!storage || typeof storage.readCanonicalEmergencyStopOutboxBytes !== "function" ||
        typeof storage.commitCanonicalEmergencyStopOutboxBytes !== "function" ||
        !verifier || typeof verifier.resolveAuthority !== "function" || typeof verifier.verifyEd25519 !== "function" ||
        !Number.isSafeInteger(maxCasAttempts) || maxCasAttempts < 1 || maxCasAttempts > 32) {
      fail("emergency_stop_outbox_dependencies_invalid");
    }
  }
  async readSnapshot(): Promise<CanonicalEmergencyStopSnapshot> {
    const snapshot = decode(this.storage.readCanonicalEmergencyStopOutboxBytes());
    await this.verifyPersistedAcknowledgements(snapshot);
    return clone(snapshot);
  }
  async enqueue(command: EmergencyStopCommand): Promise<EmergencyStopOutboxReceipt> {
    if (!command || !validId(command.eventId) || !validId(command.operationId) || !validId(command.idempotencyKey) ||
        !validId(command.actorId) || !validId(command.source) || typeof command.scope !== "string" ||
        !/^[a-z][a-z0-9._:-]{0,127}$/.test(command.scope) ||
        (command.severity !== "critical" && command.severity !== "high") ||
        typeof command.reasonCode !== "string" || !/^[A-Z][A-Z0-9_.-]{0,95}$/.test(command.reasonCode) ||
        typeof command.reason !== "string" || command.reason.length < 1 || command.reason.length > 512 ||
        !validTimestamp(command.issuedAt) || (command.details !== undefined && !isRecord(command.details))) {
      fail("emergency_stop_enqueue_command_invalid");
    }
    const request = eventRequest(command);
    const normalizedDetails = normalize(request.details) as Record<string, JsonValue>;
    request.details = normalizedDetails;
    const requestHash = sha256(canonical(request));
    for (let attempt = 0; attempt < this.maxCasAttempts; attempt++) {
      const bytes = this.storage.readCanonicalEmergencyStopOutboxBytes();
      const current = decode(bytes);
      await this.verifyPersistedAcknowledgements(current);
      const existing = current.events.find(event => event.event_id === command.eventId ||
        event.operation_id === command.operationId || event.idempotency_key === command.idempotencyKey);
      if (existing) {
        if (existing.event_id !== command.eventId || existing.operation_id !== command.operationId ||
            existing.idempotency_key !== command.idempotencyKey || existing.request_sha256 !== requestHash) {
          fail("emergency_stop_enqueue_identity_conflict", "CONFLICT");
        }
        return { outcome: "replayed", event: clone(existing), pendingCount: pendingEvents(current, MAX_PENDING_EMERGENCY_STOP_EVENTS).length,
          eventHeadHash: current.event_head_hash };
      }
      if (current.events.length >= MAX_EMERGENCY_STOP_EVENTS) fail("emergency_stop_event_history_capacity_exceeded", "LIMIT");
      const pending = pendingEvents(current, MAX_PENDING_EMERGENCY_STOP_EVENTS + 1);
      if (pending.length >= MAX_PENDING_EMERGENCY_STOP_EVENTS) fail("emergency_stop_pending_backpressure", "LIMIT");
      const body = { format_version: 1 as const, sequence: current.events.length + 1,
        event_id: command.eventId, operation_id: command.operationId, idempotency_key: command.idempotencyKey,
        scope: command.scope, severity: command.severity, reason_code: command.reasonCode, reason: command.reason,
        actor_id: command.actorId, source: command.source, issued_at: command.issuedAt, details: normalizedDetails,
        request_sha256: requestHash, previous_hash: current.event_head_hash };
      const event: CanonicalEmergencyStopEvent = { ...body, event_hash: sha256(canonical(body)) };
      validateEventShape(event, body.sequence, current.event_head_hash);
      const next: CanonicalEmergencyStopSnapshot = { ...current, events: [...current.events, event], event_head_hash: event.event_hash };
      const nextBytes = Buffer.from(canonical(next), "utf8");
      if (nextBytes.length > MAX_EMERGENCY_STOP_OUTBOX_BYTES) fail("emergency_stop_outbox_size_limit_exceeded", "LIMIT");
      try {
        this.storage.commitCanonicalEmergencyStopOutboxBytes(nextBytes, bytes === null ? null : sha256(bytes));
        return { outcome: "committed", event: clone(event), pendingCount: pending.length + 1, eventHeadHash: next.event_head_hash };
      } catch (error) {
        if ((error as { code?: unknown })?.code === "CONFLICT") continue;
        throw new CanonicalEmergencyStopOutboxError("emergency_stop_enqueue_commit_failed", "STORAGE", { cause: error });
      }
    }
    fail("emergency_stop_enqueue_cas_retry_exhausted", "CONFLICT");
  }
  async listPending(limit = 32): Promise<CanonicalEmergencyStopEvent[]> {
    if (!Number.isSafeInteger(limit) || limit < 0 || limit > MAX_PENDING_EMERGENCY_STOP_EVENTS) fail("emergency_stop_pending_limit_invalid");
    const snapshot = await this.readSnapshot();
    return pendingEvents(snapshot, limit);
  }
  async acknowledge(ack: EmergencyStopAcknowledgement): Promise<EmergencyStopAcknowledgementReceipt> {
    if (!ack || !validId(ack.acknowledgementId) || !validId(ack.operationId) || !validId(ack.idempotencyKey) ||
        !validId(ack.eventId) || !/^[a-f0-9]{64}$/.test(ack.eventHash) || !validId(ack.authorityId) ||
        !validId(ack.keyId) || ack.algorithm !== "Ed25519" || !validTimestamp(ack.signedAt) ||
        typeof ack.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(ack.signature)) {
      fail("emergency_stop_acknowledgement_invalid");
    }
    const signature = Buffer.from(ack.signature, "base64url");
    if (signature.length !== 64 || signature.toString("base64url") !== ack.signature) fail("emergency_stop_ack_signature_encoding_invalid");
    for (let attempt = 0; attempt < this.maxCasAttempts; attempt++) {
      const bytes = this.storage.readCanonicalEmergencyStopOutboxBytes();
      const current = decode(bytes);
      await this.verifyPersistedAcknowledgements(current);
      const event = current.events.find(item => item.event_id === ack.eventId);
      if (!event || event.event_hash !== ack.eventHash) fail("emergency_stop_ack_event_binding_mismatch", "CONFLICT");
      const existing = current.acknowledgements.find(item => item.event_id === ack.eventId ||
        item.acknowledgement_id === ack.acknowledgementId || item.operation_id === ack.operationId ||
        item.idempotency_key === ack.idempotencyKey);
      const requestHash = sha256(canonical(ackRequest(ack)));
      if (existing) {
        if (existing.event_id !== ack.eventId || existing.event_hash !== ack.eventHash ||
            existing.acknowledgement_id !== ack.acknowledgementId || existing.operation_id !== ack.operationId ||
            existing.idempotency_key !== ack.idempotencyKey || existing.authority_id !== ack.authorityId ||
            existing.key_id !== ack.keyId || existing.request_sha256 !== requestHash) {
          fail("emergency_stop_acknowledgement_identity_conflict", "CONFLICT");
        }
        return { outcome: "replayed", acknowledgement: clone(existing),
          pendingCount: pendingEvents(current, MAX_PENDING_EMERGENCY_STOP_EVENTS).length,
          acknowledgementHeadHash: current.acknowledgement_head_hash };
      }
      await this.verifyAcknowledgement(event, ack, signature);
      if (current.acknowledgements.length >= MAX_EMERGENCY_STOP_ACKNOWLEDGEMENTS) {
        fail("emergency_stop_acknowledgement_history_capacity_exceeded", "LIMIT");
      }
      const body = {
        format_version: 1 as const,
        sequence: current.acknowledgements.length + 1,
        acknowledgement_id: ack.acknowledgementId,
        operation_id: ack.operationId,
        idempotency_key: ack.idempotencyKey,
        event_id: ack.eventId,
        event_hash: ack.eventHash,
        authority_id: ack.authorityId,
        key_id: ack.keyId,
        algorithm: ack.algorithm,
        signed_at: ack.signedAt,
        signature: ack.signature,
        request_sha256: requestHash,
        previous_hash: current.acknowledgement_head_hash,
      };
      const receipt: CanonicalEmergencyStopAcknowledgementReceipt = {
        ...body, receipt_hash: sha256(canonical(body)),
      };
      validateAckShape(receipt, body.sequence, current.acknowledgement_head_hash);
      const next: CanonicalEmergencyStopSnapshot = { ...current,
        acknowledgements: [...current.acknowledgements, receipt], acknowledgement_head_hash: receipt.receipt_hash };
      const nextBytes = Buffer.from(canonical(next), "utf8");
      if (nextBytes.length > MAX_EMERGENCY_STOP_OUTBOX_BYTES) fail("emergency_stop_outbox_size_limit_exceeded", "LIMIT");
      try {
        this.storage.commitCanonicalEmergencyStopOutboxBytes(nextBytes, bytes === null ? null : sha256(bytes));
        return { outcome: "committed", acknowledgement: clone(receipt),
          pendingCount: pendingEvents(next, MAX_PENDING_EMERGENCY_STOP_EVENTS).length,
          acknowledgementHeadHash: next.acknowledgement_head_hash };
      } catch (error) {
        if ((error as { code?: unknown })?.code === "CONFLICT") continue;
        throw new CanonicalEmergencyStopOutboxError("emergency_stop_acknowledgement_commit_failed", "STORAGE", { cause: error });
      }
    }
    fail("emergency_stop_acknowledgement_cas_retry_exhausted", "CONFLICT");
  }
  private async verifyAcknowledgement(event: CanonicalEmergencyStopEvent, ack: EmergencyStopAcknowledgement,
    signature: Buffer): Promise<void> {
    let authority: EmergencyStopAuthority;
    try { authority = await this.verifier.resolveAuthority(event.scope, ack.authorityId, ack.keyId); }
    catch (error) { throw new CanonicalEmergencyStopOutboxError("emergency_stop_authority_resolution_failed", "AUTHORITY", { cause: error }); }
    if (!authority || authority.enabled !== true || authority.authorityId !== ack.authorityId ||
        authority.keyId !== ack.keyId || !Array.isArray(authority.scopes) || !authority.scopes.includes(event.scope)) {
      fail("emergency_stop_authority_not_authorized_for_scope", "AUTHORITY");
    }
    let verified = false;
    try { verified = await this.verifier.verifyEd25519({ authorityId: ack.authorityId, keyId: ack.keyId,
      canonicalPayload: Buffer.from(canonical(ackPayload(ack)), "utf8"), signature }); }
    catch (error) { throw new CanonicalEmergencyStopOutboxError("emergency_stop_authority_signature_check_failed", "AUTHORITY", { cause: error }); }
    if (verified !== true) fail("emergency_stop_authority_signature_invalid", "AUTHORITY");
  }
  private async verifyPersistedAcknowledgements(snapshot: CanonicalEmergencyStopSnapshot): Promise<void> {
    const byId = new Map(snapshot.events.map(event => [event.event_id, event]));
    for (const receipt of snapshot.acknowledgements) {
      const event = byId.get(receipt.event_id);
      if (!event || event.event_hash !== receipt.event_hash) fail("emergency_stop_ack_event_binding_mismatch", "CORRUPT");
      const ack: EmergencyStopAcknowledgement = {
        acknowledgementId: receipt.acknowledgement_id, operationId: receipt.operation_id,
        idempotencyKey: receipt.idempotency_key, eventId: receipt.event_id, eventHash: receipt.event_hash,
        authorityId: receipt.authority_id, keyId: receipt.key_id, algorithm: receipt.algorithm,
        signedAt: receipt.signed_at, signature: receipt.signature,
      };
      await this.verifyAcknowledgement(event, ack, Buffer.from(ack.signature, "base64url"));
    }
  }
}
