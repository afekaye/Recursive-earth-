import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, lstat, open, readFile } from "node:fs/promises";
import path from "node:path";
import { withSyntheticCommitLock } from "./syntheticProcessSafeStateCommit.mjs";

export const MAX_OPERATION_JOURNAL_BYTES = 1024 * 1024;
const MAX_RECORD_BYTES = 32 * 1024;
const JOURNAL = ".operation-intents.jsonl";
const sha256 = value => createHash("sha256").update(value).digest("hex");
const HEX = /^[a-f0-9]{64}$/;
const SAFE_NAMESPACE = /^[a-z0-9][a-z0-9._:-]{0,79}$/;
const SAFE_KEY = /^[\x21-\x7e]{1,128}$/;

function canonical(value) {
  return JSON.stringify(value);
}
function fail(code) {
  throw new Error("operation_journal_" + code + "_fail_closed");
}
function validateInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      typeof input.principalId !== "string" || !input.principalId.trim() ||
      input.principalId.length > 256 || typeof input.operationNamespace !== "string" || !SAFE_NAMESPACE.test(input.operationNamespace) ||
      typeof input.idempotencyKey !== "string" || !SAFE_KEY.test(input.idempotencyKey) ||
      typeof input.fingerprint !== "string" || !HEX.test(input.fingerprint) ||
      (input.expectedGeneration !== undefined && (!Number.isSafeInteger(input.expectedGeneration) || input.expectedGeneration < 0)) ||
      (input.artifactBindings !== undefined && (!Array.isArray(input.artifactBindings) || input.artifactBindings.length > 16 ||
        input.artifactBindings.some(binding => !binding || typeof binding !== "object" || Array.isArray(binding) ||
          Object.keys(binding).length !== 3 || typeof binding.role !== "string" || !SAFE_NAMESPACE.test(binding.role) ||
          typeof binding.sha256 !== "string" || !HEX.test(binding.sha256) ||
          !Number.isSafeInteger(binding.size) || binding.size < 0) ||
        new Set(input.artifactBindings.map(binding => binding.role)).size !== input.artifactBindings.length))) {
    fail("invalid_intent");
  }
}
function bindingDigest(input) {
  const bindings = (input.artifactBindings ?? []).map(binding => ({
    role: binding.role, sha256: binding.sha256, size: binding.size
  })).sort((a, b) => a.role.localeCompare(b.role));
  return sha256(canonical([input.expectedGeneration ?? null, bindings]));
}
function scopeDigest(input) {
  return sha256(canonical([input.principalId, input.operationNamespace, input.idempotencyKey]));
}
function journalPath(root) {
  return path.join(root, JOURNAL);
}
async function ensureRoot(root) {
  if (typeof root !== "string" || !path.isAbsolute(root)) fail("invalid_root");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) fail("unsafe_root");
}
function encodeRecord(sequence, previousDigest, payload) {
  const core = { version: 1, sequence, previousDigest, payload };
  const digest = sha256(Buffer.from(canonical(core)));
  const bytes = Buffer.from(canonical({ ...core, digest }) + "\n");
  if (bytes.length > MAX_RECORD_BYTES) fail("record_oversized");
  return bytes;
}
function decodeRecords(bytes) {
  if (bytes.length > MAX_OPERATION_JOURNAL_BYTES) fail("journal_oversized");
  if (bytes.length === 0) return [];
  if (bytes[bytes.length - 1] !== 0x0a) fail("torn_tail");
  const lines = bytes.toString("utf8").slice(0, -1).split("\n");
  const records = [];
  let previousDigest = "0".repeat(64);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i] || Buffer.byteLength(lines[i]) + 1 > MAX_RECORD_BYTES) fail("record_invalid");
    let value;
    try { value = JSON.parse(lines[i]); } catch { fail("record_invalid"); }
    if (!value || value.version !== 1 || value.sequence !== i + 1 ||
        value.previousDigest !== previousDigest || !value.payload ||
        typeof value.payload !== "object" || Array.isArray(value.payload) ||
        typeof value.digest !== "string" || !HEX.test(value.digest)) fail("chain_invalid");
    const { digest, ...core } = value;
    if (sha256(Buffer.from(canonical(core))) !== digest) fail("checksum_invalid");
    previousDigest = digest;
    records.push(value);
  }
  return records;
}
async function readRecords(root) {
  let bytes;
  try { bytes = await readFile(journalPath(root)); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
  return decodeRecords(bytes);
}
function latestByOperation(records) {
  const map = new Map();
  const byScope = new Map();
  for (const record of records) {
    const p = record.payload;
    if (typeof p.operationId !== "string" || typeof p.scopeDigest !== "string" ||
        !HEX.test(p.scopeDigest) || typeof p.fingerprint !== "string" || !HEX.test(p.fingerprint) ||
        typeof p.bindingDigest !== "string" || !HEX.test(p.bindingDigest) ||
        (p.expectedGeneration !== null && (!Number.isSafeInteger(p.expectedGeneration) || p.expectedGeneration < 0)) ||
        !Array.isArray(p.artifactBindings) || p.artifactBindings.length > 16 ||
        p.artifactBindings.some(binding => !binding || typeof binding.role !== "string" || !SAFE_NAMESPACE.test(binding.role) ||
          typeof binding.sha256 !== "string" || !HEX.test(binding.sha256) || !Number.isSafeInteger(binding.size) || binding.size < 0) ||
        new Set(p.artifactBindings.map(binding => binding.role)).size !== p.artifactBindings.length ||
        bindingDigest({ expectedGeneration: p.expectedGeneration, artifactBindings: p.artifactBindings }) !== p.bindingDigest ||
        !["ACCEPTED", "PREPARED", "COMMIT_DECIDED", "COMMITTED", "ABORTED", "INDETERMINATE"].includes(p.phase)) {
      fail("payload_invalid");
    }
    const prior = map.get(p.operationId);
    if (prior && (prior.scopeDigest !== p.scopeDigest || prior.fingerprint !== p.fingerprint || prior.bindingDigest !== p.bindingDigest)) fail("identity_changed");
    const allowed = {
      ACCEPTED: ["PREPARED", "ABORTED", "INDETERMINATE"],
      PREPARED: ["COMMIT_DECIDED", "ABORTED", "INDETERMINATE"],
      COMMIT_DECIDED: ["COMMITTED", "INDETERMINATE"],
      INDETERMINATE: [],
      COMMITTED: [],
      ABORTED: []
    };
    if (prior && !allowed[prior.phase].includes(p.phase)) fail("phase_transition_invalid");
    if (!prior && p.phase !== "ACCEPTED") fail("initial_phase_invalid");
    map.set(p.operationId, p);
    byScope.set(p.scopeDigest, p);
  }
  return { map, byScope };
}
async function appendPayload(root, payload) {
  const records = await readRecords(root);
  const priorDigest = records.length ? records[records.length - 1].digest : "0".repeat(64);
  const bytes = encodeRecord(records.length + 1, priorDigest, payload);
  const currentBytes = records.length ? Buffer.byteLength(records.map(r => canonical(r)).join("\n") + "\n") : 0;
  if (currentBytes + bytes.length > MAX_OPERATION_JOURNAL_BYTES) fail("journal_capacity_exceeded");
  const handle = await open(journalPath(root), constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND, 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); }
  finally { await handle.close(); }
  const dir = await open(root, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
  try { await dir.sync(); } finally { await dir.close(); }
}
async function locked(root, work) {
  await ensureRoot(root);
  return withSyntheticCommitLock(root, () => work());
}

export async function beginOperation(root, input) {
  validateInput(input);
  return locked(root, async () => {
    const records = await readRecords(root);
    const { byScope } = latestByOperation(records);
    const scope = scopeDigest(input);
    const prior = byScope.get(scope);
    if (prior) {
      if (prior.fingerprint !== input.fingerprint || prior.bindingDigest !== bindingDigest(input)) fail("idempotency_conflict");
      return { ...prior, replay: true };
    }
    const payload = {
      operationId: randomUUID(),
      scopeDigest: scope,
      fingerprint: input.fingerprint,
      expectedGeneration: input.expectedGeneration ?? null,
      artifactBindings: (input.artifactBindings ?? []).map(binding => ({ role: binding.role, sha256: binding.sha256, size: binding.size })).sort((a, b) => a.role.localeCompare(b.role)),
      bindingDigest: bindingDigest(input),
      phase: "ACCEPTED",
      createdAt: new Date().toISOString()
    };
    await appendPayload(root, payload);
    return { ...payload, replay: false };
  });
}

export async function transitionOperation(root, operationId, phase, receipt) {
  if (typeof operationId !== "string" || !/^[a-f0-9-]{36}$/.test(operationId) ||
      !["PREPARED", "COMMIT_DECIDED", "COMMITTED", "ABORTED", "INDETERMINATE"].includes(phase)) {
    fail("invalid_transition");
  }
  if (phase === "COMMITTED" && (!receipt || typeof receipt !== "object" || Array.isArray(receipt))) {
    fail("committed_receipt_required");
  }
  const receiptBytes = receipt === undefined ? 0 : Buffer.byteLength(canonical(receipt));
  if (receiptBytes > 16 * 1024) fail("receipt_oversized");
  return locked(root, async () => {
    const records = await readRecords(root);
    const { map } = latestByOperation(records);
    const prior = map.get(operationId);
    if (!prior) fail("operation_not_found");
    const allowed = {
      ACCEPTED: ["PREPARED", "ABORTED", "INDETERMINATE"],
      PREPARED: ["COMMIT_DECIDED", "ABORTED", "INDETERMINATE"],
      COMMIT_DECIDED: ["COMMITTED", "INDETERMINATE"],
      INDETERMINATE: [],
      COMMITTED: [],
      ABORTED: []
    };
    if (!allowed[prior.phase].includes(phase)) fail("phase_transition_invalid");
    const next = { ...prior, phase, updatedAt: new Date().toISOString() };
    if (phase === "COMMITTED") next.receipt = receipt;
    await appendPayload(root, next);
    return next;
  });
}

export async function inspectOperations(root) {
  return locked(root, async () => {
    const records = await readRecords(root);
    const { map } = latestByOperation(records);
    return { recordCount: records.length, operations: [...map.values()] };
  });
}
