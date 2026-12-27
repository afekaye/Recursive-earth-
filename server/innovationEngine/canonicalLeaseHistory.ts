import { createHash } from "node:crypto";

export const CANONICAL_LEASE_HISTORY_FILE = "innovation-engine-lease-history-v1.json";
export const MAX_CANONICAL_LEASE_HISTORY_BYTES = 8 * 1024 * 1024;
export const MAX_CANONICAL_LEASE_GRANTS = 2_000;
export const MAX_LEASE_CERTIFICATE_BYTES = 16 * 1024;
export const MAX_LEASE_ACKNOWLEDGEMENTS = 64;
export const EMPTY_CANONICAL_LEASE_HEAD = "0".repeat(64);

export interface LeaseAcknowledgement {
  peer_id: string;
  key_id: string;
  algorithm: "Ed25519";
  signature: string;
}

export interface LeaseGrantCertificate {
  format_version: 1;
  cluster_id: string;
  lease_id: string;
  epoch: number;
  holder_id: string;
  issued_at: string;
  expires_at: string;
  membership_epoch: number;
  membership_digest: string;
  acknowledgements: LeaseAcknowledgement[];
}

export interface LeaseMembership {
  clusterId: string;
  membershipEpoch: number;
  membershipDigest: string;
  voters: readonly { peerId: string; keyId: string }[];
  quorum: number;
}

/**
 * This is a cryptographic trust boundary, not a stored assertion.
 * Implementations must resolve the authoritative membership snapshot and verify
 * each Ed25519 signature over the supplied canonical payload using the key bound
 * to (peerId, keyId). Never implement this with a caller-provided verified flag.
 */
export interface LeaseCertificateVerifier {
  resolveMembership(clusterId: string, membershipEpoch: number): Promise<LeaseMembership>;
  verifyEd25519(input: {
    peerId: string;
    keyId: string;
    canonicalPayload: Uint8Array;
    signature: Uint8Array;
  }): Promise<boolean>;
}

export interface CanonicalLeaseHistoryStorage {
  readCanonicalLeaseHistoryBytes(): Buffer | null;
  commitCanonicalLeaseHistoryBytes(bytes: Buffer, expectedCurrentSha256: string | null): void;
}

export interface LeaseGrantCommand {
  operationId: string;
  idempotencyKey: string;
  actor: string;
  certificate: LeaseGrantCertificate;
}

export interface CanonicalLeaseGrant {
  format_version: 1;
  sequence: number;
  operation_id: string;
  idempotency_key: string;
  actor: string;
  certificate: LeaseGrantCertificate;
  request_sha256: string;
  previous_hash: string;
  grant_hash: string;
}

export interface CanonicalLeaseHistorySnapshot {
  format_version: 1;
  grants: CanonicalLeaseGrant[];
  head_hash: string;
}

export interface LeaseHistoryReceipt {
  outcome: "committed" | "replayed";
  grant: CanonicalLeaseGrant | null;
  headHash: string;
}

export class CanonicalLeaseHistoryError extends Error {
  readonly code: "INVALID" | "LIMIT" | "CORRUPT" | "CONFLICT" | "CERTIFICATE" | "STORAGE";
  constructor(message: string, code: CanonicalLeaseHistoryError["code"], options?: ErrorOptions) {
    super(message, options);
    this.name = "CanonicalLeaseHistoryError";
    this.code = code;
  }
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

function fail(message: string, code: CanonicalLeaseHistoryError["code"] = "INVALID"): never {
  throw new CanonicalLeaseHistoryError(message, code);
}

function record(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function normalize(value: unknown, depth = 0): JsonValue {
  if (depth > 12) fail("lease_history_json_depth_exceeded", "LIMIT");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) fail("lease_history_number_invalid");
    return value;
  }
  if (Array.isArray(value)) return value.map(item => normalize(item, depth + 1));
  if (!record(value)) fail("lease_history_json_value_invalid");
  const result: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
  for (const key of Object.keys(value).sort()) {
    if (key === "__proto__" || key === "prototype" || key === "constructor") fail("lease_history_unsafe_key");
    result[key] = normalize(value[key], depth + 1);
  }
  return result;
}

function canonical(value: unknown): string {
  return JSON.stringify(normalize(value));
}

function sha256(value: string | Buffer | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!record(value)) return false;
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 192 &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function validTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return false;
  try { return new Date(value).toISOString() === value; } catch { return false; }
}

const CERTIFICATE_KEYS = [
  "format_version", "cluster_id", "lease_id", "epoch", "holder_id", "issued_at",
  "expires_at", "membership_epoch", "membership_digest", "acknowledgements",
] as const;

function certificatePayload(certificate: LeaseGrantCertificate): Record<string, unknown> {
  const { acknowledgements: _acknowledgements, ...payload } = certificate;
  return payload;
}

function validateCertificateShape(value: unknown): asserts value is LeaseGrantCertificate {
  if (!exactKeys(value, CERTIFICATE_KEYS) || value.format_version !== 1 ||
      !validId(value.cluster_id) || !validId(value.lease_id) || !validId(value.holder_id) ||
      !Number.isSafeInteger(value.epoch) || (value.epoch as number) < 1 ||
      !Number.isSafeInteger(value.membership_epoch) || (value.membership_epoch as number) < 1 ||
      !/^[a-f0-9]{64}$/.test(String(value.membership_digest)) ||
      !validTimestamp(value.issued_at) || !validTimestamp(value.expires_at) ||
      Date.parse(value.expires_at as string) <= Date.parse(value.issued_at as string) ||
      !Array.isArray(value.acknowledgements) || value.acknowledgements.length > MAX_LEASE_ACKNOWLEDGEMENTS ||
      value.acknowledgements.length === 0) {
    fail("lease_certificate_schema_invalid", "CORRUPT");
  }
  let priorPeer = "";
  for (const ack of value.acknowledgements) {
    if (!exactKeys(ack, ["peer_id", "key_id", "algorithm", "signature"]) ||
        !validId(ack.peer_id) || !validId(ack.key_id) || ack.algorithm !== "Ed25519" ||
        typeof ack.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(ack.signature) ||
        ack.peer_id <= priorPeer) {
      fail("lease_certificate_acknowledgement_invalid_or_duplicate", "CORRUPT");
    }
    priorPeer = ack.peer_id;
  }
  if (Buffer.byteLength(canonical(value), "utf8") > MAX_LEASE_CERTIFICATE_BYTES) {
    fail("lease_certificate_size_limit_exceeded", "LIMIT");
  }
}

async function verifyCertificate(
  certificate: LeaseGrantCertificate,
  verifier: LeaseCertificateVerifier,
): Promise<void> {
  validateCertificateShape(certificate);
  if (!verifier || typeof verifier.resolveMembership !== "function" ||
      typeof verifier.verifyEd25519 !== "function") {
    fail("lease_certificate_verifier_missing", "CERTIFICATE");
  }
  const membership = await verifier.resolveMembership(certificate.cluster_id, certificate.membership_epoch);
  if (!membership || membership.clusterId !== certificate.cluster_id ||
      membership.membershipEpoch !== certificate.membership_epoch ||
      membership.membershipDigest !== certificate.membership_digest ||
      !Array.isArray(membership.voters) || !Number.isSafeInteger(membership.quorum) ||
      membership.quorum < 1 || membership.quorum > membership.voters.length) {
    fail("lease_certificate_membership_untrusted_or_mismatched", "CERTIFICATE");
  }
  const voterKeys = new Map<string, string>();
  for (const voter of membership.voters) {
    if (!validId(voter.peerId) || !validId(voter.keyId) || voterKeys.has(voter.peerId)) {
      fail("lease_membership_identity_invalid", "CERTIFICATE");
    }
    voterKeys.set(voter.peerId, voter.keyId);
  }
  const signedBytes = Buffer.from(canonical(certificatePayload(certificate)), "utf8");
  let validCount = 0;
  for (const ack of certificate.acknowledgements) {
    if (voterKeys.get(ack.peer_id) !== ack.key_id) {
      fail("lease_acknowledgement_not_from_current_voter", "CERTIFICATE");
    }
    const signature = Buffer.from(ack.signature, "base64url");
    if (signature.length !== 64 || signature.toString("base64url") !== ack.signature) {
      fail("lease_acknowledgement_signature_encoding_invalid", "CERTIFICATE");
    }
    let valid = false;
    try {
      valid = await verifier.verifyEd25519({
        peerId: ack.peer_id,
        keyId: ack.key_id,
        canonicalPayload: signedBytes,
        signature,
      });
    } catch (error) {
      throw new CanonicalLeaseHistoryError("lease_acknowledgement_verification_failed", "CERTIFICATE", { cause: error });
    }
    if (valid !== true) fail("lease_acknowledgement_signature_invalid", "CERTIFICATE");
    validCount += 1;
  }
  if (validCount < membership.quorum) fail("lease_certificate_quorum_not_met", "CERTIFICATE");
}

function requestDigest(command: LeaseGrantCommand): string {
  return sha256(canonical({
    operation_id: command.operationId,
    idempotency_key: command.idempotencyKey,
    actor: command.actor,
    certificate: command.certificate,
  }));
}

const GRANT_KEYS = [
  "format_version", "sequence", "operation_id", "idempotency_key", "actor",
  "certificate", "request_sha256", "previous_hash", "grant_hash",
] as const;

function validateGrant(value: unknown, sequence: number, previousHash: string): asserts value is CanonicalLeaseGrant {
  if (!exactKeys(value, GRANT_KEYS) || value.format_version !== 1 ||
      !Number.isSafeInteger(value.sequence) || value.sequence !== sequence ||
      !validId(value.operation_id) || !validId(value.idempotency_key) || !validId(value.actor) ||
      !/^[a-f0-9]{64}$/.test(String(value.request_sha256)) ||
      value.previous_hash !== previousHash || !/^[a-f0-9]{64}$/.test(String(value.grant_hash))) {
    fail("lease_history_grant_schema_invalid", "CORRUPT");
  }
  validateCertificateShape(value.certificate);
  const command = {
    operationId: value.operation_id,
    idempotencyKey: value.idempotency_key,
    actor: value.actor,
    certificate: value.certificate,
  };
  if (requestDigest(command) !== value.request_sha256) fail("lease_history_request_digest_mismatch", "CORRUPT");
  const { grant_hash: _grantHash, ...body } = value;
  if (sha256(canonical(body)) !== value.grant_hash) fail("lease_history_grant_hash_mismatch", "CORRUPT");
}

function decode(bytes: Buffer | null): CanonicalLeaseHistorySnapshot {
  if (bytes === null) return { format_version: 1, grants: [], head_hash: EMPTY_CANONICAL_LEASE_HEAD };
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_CANONICAL_LEASE_HISTORY_BYTES) {
    fail("lease_history_total_size_limit_exceeded", "LIMIT");
  }
  let raw: string;
  try { raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { fail("lease_history_utf8_invalid", "CORRUPT"); }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { fail("lease_history_json_invalid", "CORRUPT"); }
  if (!exactKeys(parsed, ["format_version", "grants", "head_hash"]) ||
      parsed.format_version !== 1 || !Array.isArray(parsed.grants) ||
      parsed.grants.length > MAX_CANONICAL_LEASE_GRANTS ||
      !/^[a-f0-9]{64}$/.test(String(parsed.head_hash))) {
    fail("lease_history_snapshot_schema_invalid", "CORRUPT");
  }
  let previousHash = EMPTY_CANONICAL_LEASE_HEAD;
  const operations = new Set<string>();
  const idempotency = new Set<string>();
  const leases = new Set<string>();
  let clusterId: string | null = null;
  let lastEpoch = 0;
  for (let index = 0; index < parsed.grants.length; index += 1) {
    const grant = parsed.grants[index];
    validateGrant(grant, index + 1, previousHash);
    const cert = grant.certificate;
    if (operations.has(grant.operation_id) || idempotency.has(grant.idempotency_key) ||
        leases.has(cert.lease_id) || (clusterId !== null && cert.cluster_id !== clusterId) ||
        cert.epoch <= lastEpoch) {
      fail("lease_history_identity_or_epoch_order_invalid", "CORRUPT");
    }
    clusterId = cert.cluster_id;
    lastEpoch = cert.epoch;
    operations.add(grant.operation_id);
    idempotency.add(grant.idempotency_key);
    leases.add(cert.lease_id);
    previousHash = grant.grant_hash;
  }
  if (parsed.head_hash !== previousHash) fail("lease_history_head_hash_mismatch", "CORRUPT");
  if (canonical(parsed) !== raw) fail("lease_history_json_not_canonical", "CORRUPT");
  return parsed as unknown as CanonicalLeaseHistorySnapshot;
}

function cloneGrant(grant: CanonicalLeaseGrant): CanonicalLeaseGrant {
  return JSON.parse(canonical(grant)) as CanonicalLeaseGrant;
}

export class CanonicalLeaseHistory {
  constructor(
    private readonly storage: CanonicalLeaseHistoryStorage,
    private readonly verifier: LeaseCertificateVerifier,
    private readonly maxCasAttempts = 8,
  ) {
    if (!storage || typeof storage.readCanonicalLeaseHistoryBytes !== "function" ||
        typeof storage.commitCanonicalLeaseHistoryBytes !== "function" ||
        !Number.isSafeInteger(maxCasAttempts) || maxCasAttempts < 1 || maxCasAttempts > 32) {
      fail("lease_history_storage_contract_invalid");
    }
    if (!verifier || typeof verifier.resolveMembership !== "function" ||
        typeof verifier.verifyEd25519 !== "function") {
      fail("lease_history_verifier_contract_invalid", "CERTIFICATE");
    }
  }

  async readVerifiedHistory(): Promise<CanonicalLeaseHistorySnapshot> {
    const snapshot = decode(this.storage.readCanonicalLeaseHistoryBytes());
    for (const grant of snapshot.grants) await verifyCertificate(grant.certificate, this.verifier);
    return snapshot;
  }

  async appendGrantDurably(command: LeaseGrantCommand): Promise<LeaseHistoryReceipt> {
    if (!exactKeys(command, ["operationId", "idempotencyKey", "actor", "certificate"]) ||
        !validId(command.operationId) || !validId(command.idempotencyKey) || !validId(command.actor)) {
      fail("lease_history_append_command_invalid");
    }
    const certificate = JSON.parse(canonical(command.certificate)) as LeaseGrantCertificate;
    await verifyCertificate(certificate, this.verifier);
    const normalized: LeaseGrantCommand = { ...command, certificate };
    const digest = requestDigest(normalized);
    for (let attempt = 0; attempt < this.maxCasAttempts; attempt += 1) {
      const currentBytes = this.storage.readCanonicalLeaseHistoryBytes();
      const current = decode(currentBytes);
      // Never append or replay on top of structurally valid but cryptographically
      // untrusted history. Every persisted grant is re-verified at this boundary.
      for (const prior of current.grants) await verifyCertificate(prior.certificate, this.verifier);
      const existing = current.grants.find(grant =>
        grant.operation_id === command.operationId || grant.idempotency_key === command.idempotencyKey
      );
      if (existing) {
        if (existing.operation_id !== command.operationId ||
            existing.idempotency_key !== command.idempotencyKey || existing.request_sha256 !== digest) {
          fail("lease_history_idempotency_conflict", "CONFLICT");
        }
        return { outcome: "replayed", grant: cloneGrant(existing), headHash: current.head_hash };
      }
      if (current.grants.length >= MAX_CANONICAL_LEASE_GRANTS) fail("lease_history_grant_count_limit_exceeded", "LIMIT");
      const last = current.grants.at(-1);
      if (last && (certificate.cluster_id !== last.certificate.cluster_id ||
          certificate.epoch <= last.certificate.epoch ||
          current.grants.some(grant => grant.certificate.lease_id === certificate.lease_id))) {
        fail("lease_history_epoch_or_lease_identity_conflict", "CONFLICT");
      }
      const body = {
        format_version: 1 as const,
        sequence: current.grants.length + 1,
        operation_id: command.operationId,
        idempotency_key: command.idempotencyKey,
        actor: command.actor,
        certificate,
        request_sha256: digest,
        previous_hash: current.head_hash,
      };
      const grant: CanonicalLeaseGrant = { ...body, grant_hash: sha256(canonical(body)) };
      validateGrant(grant, body.sequence, current.head_hash);
      const next: CanonicalLeaseHistorySnapshot = {
        format_version: 1, grants: [...current.grants, grant], head_hash: grant.grant_hash,
      };
      const bytes = Buffer.from(canonical(next), "utf8");
      if (bytes.length > MAX_CANONICAL_LEASE_HISTORY_BYTES) fail("lease_history_total_size_limit_exceeded", "LIMIT");
      try {
        this.storage.commitCanonicalLeaseHistoryBytes(bytes, currentBytes === null ? null : sha256(currentBytes));
        return { outcome: "committed", grant: cloneGrant(grant), headHash: next.head_hash };
      } catch (error) {
        if ((error as { code?: unknown })?.code === "CONFLICT") continue;
        throw new CanonicalLeaseHistoryError("lease_history_durable_commit_failed", "STORAGE", { cause: error });
      }
    }
    fail("lease_history_compare_and_swap_retry_exhausted", "CONFLICT");
  }

  async restoreVerifiedHistory(
    candidateInput: CanonicalLeaseHistorySnapshot,
    expectedHead: string,
  ): Promise<LeaseHistoryReceipt> {
    if (typeof expectedHead !== "string" || !/^[a-f0-9]{64}$/.test(expectedHead)) {
      fail("lease_history_restore_expected_head_invalid");
    }
    const candidate = decode(Buffer.from(canonical(candidateInput), "utf8"));
    for (const grant of candidate.grants) await verifyCertificate(grant.certificate, this.verifier);
    const currentBytes = this.storage.readCanonicalLeaseHistoryBytes();
    const current = decode(currentBytes);
    if (current.head_hash !== expectedHead) fail("lease_history_restore_head_conflict", "CONFLICT");
    if (candidate.grants.length < current.grants.length ||
        current.grants.some((grant, index) => candidate.grants[index]?.grant_hash !== grant.grant_hash)) {
      fail("lease_history_restore_would_truncate_history", "CONFLICT");
    }
    const bytes = Buffer.from(canonical(candidate), "utf8");
    if (bytes.length > MAX_CANONICAL_LEASE_HISTORY_BYTES) fail("lease_history_total_size_limit_exceeded", "LIMIT");
    try {
      this.storage.commitCanonicalLeaseHistoryBytes(bytes, currentBytes === null ? null : sha256(currentBytes));
    } catch (error) {
      if ((error as { code?: unknown })?.code === "CONFLICT") {
        throw new CanonicalLeaseHistoryError("lease_history_restore_compare_and_swap_conflict", "CONFLICT", { cause: error });
      }
      throw new CanonicalLeaseHistoryError("lease_history_restore_commit_failed", "STORAGE", { cause: error });
    }
    const grant = candidate.grants.at(-1);
    return { outcome: "committed", grant: grant ? cloneGrant(grant) : null, headHash: candidate.head_hash };
  }
}
