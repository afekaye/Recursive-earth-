import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { withReceiptWriterLock } from "./receiptWriterLock.mjs";

const hash = value => createHash("sha256").update(value).digest("hex");
function normalizeCanonicalValue(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("manifest_payload_not_canonical_json");
    return value;
  }
  if (Array.isArray(value)) return value.map(normalizeCanonicalValue);
  if (typeof value === "object" &&
      (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    const normalized = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) throw new Error("manifest_payload_not_canonical_json");
      normalized[key] = normalizeCanonicalValue(value[key]);
    }
    return normalized;
  }
  throw new Error("manifest_payload_not_canonical_json");
}
const canonical = value => JSON.stringify(normalizeCanonicalValue(value));
const anchorPath = dir => path.join(dir, "monotonic-state.json");
const keyPath = dir => path.join(dir, "hmac-key.bin");

async function readTrust(dir) {
  let key, state;
  try {
    key = await readFile(keyPath(dir));
    state = JSON.parse(await readFile(anchorPath(dir), "utf8"));
  } catch {
    throw new Error("external_trust_anchor_missing_or_unreadable");
  }
  if (key.length < 32 || !Number.isSafeInteger(state.generation) ||
      state.generation < 0 || typeof state.manifestDigest !== "string" ||
      !/^[a-f0-9]{64}$/.test(state.manifestDigest)) {
    throw new Error("external_trust_anchor_invalid");
  }
  return { key, state };
}

function mac(key, body) {
  return createHmac("sha256", key).update(canonical(body)).digest("hex");
}

function safeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" ||
      !/^[a-f0-9]{64}$/.test(a) || !/^[a-f0-9]{64}$/.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

async function flushDirectory(dir) {
  let directory;
  try {
    directory = await open(dir, "r");
    await directory.sync();
  } catch (error) {
    if (error?.code !== "EINVAL" && error?.code !== "ENOTSUP" &&
        error?.code !== "EISDIR" && error?.code !== "EPERM") throw error;
  } finally {
    await directory?.close();
  }
}

async function persistAnchor(dir, state) {
  const target = anchorPath(dir);
  const temp = path.join(dir, `.monotonic-state.${randomUUID()}.tmp`);
  const handle = await open(temp, "wx", 0o600);
  try {
    await handle.writeFile(canonical(state));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temp, target);
  let directory;
  try {
    directory = await open(dir, "r");
    await directory.sync();
  } catch (error) {
    if (error?.code !== "EINVAL" && error?.code !== "ENOTSUP" &&
        error?.code !== "EISDIR" && error?.code !== "EPERM") throw error;
  } finally {
    await directory?.close();
  }
}

/**
 * Test-only trust-anchor model. The trust directory must be outside the archive
 * and protected from the archive rollback actor. This is not hardware-backed
 * monotonic storage and is not a production key-management implementation.
 */
export async function initializeExternalAnchor(trustDir, key, genesisDigest) {
  if (!Buffer.isBuffer(key) || key.length < 32 ||
      typeof genesisDigest !== "string" || !/^[a-f0-9]{64}$/.test(genesisDigest)) {
    throw new Error("external_trust_anchor_invalid_initialization");
  }
  await mkdir(trustDir, { recursive: true });
  const keyHandle = await open(keyPath(trustDir), "wx", 0o600);
  try {
    await keyHandle.writeFile(key);
    await keyHandle.sync();
  } finally {
    await keyHandle.close();
  }
  const handle = await open(anchorPath(trustDir), "wx", 0o600);
  try {
    await handle.writeFile(canonical({ generation: 0, manifestDigest: genesisDigest }));
    await handle.sync();
  } finally { await handle.close(); }
  await flushDirectory(trustDir);
  return { generation: 0, manifestDigest: genesisDigest };
}

export async function sealNextManifest(payload, trustDir) {
  const { key, state } = await readTrust(trustDir);
  if (!payload || payload.generation !== state.generation + 1) {
    throw new Error("manifest_generation_not_next");
  }
  const manifestDigest = hash(canonical(payload));
  const body = {
    generation: payload.generation,
    manifestDigest,
    previousDigest: state.manifestDigest
  };
  return { payload, integrity: { ...body, mac: mac(key, body) } };
}

export async function verifyAndAdvanceAnchor(envelope, trustDir) {
  try {
    return await withReceiptWriterLock(trustDir, async () => {
  const { key, state } = await readTrust(trustDir);
  const payload = envelope?.payload;
  const integrity = envelope?.integrity;
  if (!payload || !Number.isSafeInteger(payload.generation) ||
      !integrity || integrity.generation !== payload.generation ||
      typeof integrity.previousDigest !== "string" ||
      !/^[a-f0-9]{64}$/.test(integrity.previousDigest)) {
    throw new Error("manifest_integrity_envelope_invalid");
  }
  const manifestDigest = hash(canonical(payload));
  const body = {
    generation: payload.generation,
    manifestDigest,
    previousDigest: integrity.previousDigest
  };
  if (!safeEqualHex(integrity.manifestDigest, manifestDigest) ||
      !safeEqualHex(integrity.mac, mac(key, body))) {
    throw new Error("manifest_authentication_failed");
  }
  if (payload.generation < state.generation) {
    throw new Error("manifest_generation_rollback_detected");
  }
  if (payload.generation === state.generation) {
    if (manifestDigest !== state.manifestDigest) {
      throw new Error("manifest_same_generation_fork_detected");
    }
    return { status: "already_anchored", generation: state.generation };
  }
  if (payload.generation !== state.generation + 1 ||
      integrity.previousDigest !== state.manifestDigest) {
    throw new Error("manifest_generation_gap_or_chain_break");
  }
  await persistAnchor(trustDir, {
    generation: payload.generation,
    manifestDigest
  });
  return { status: "anchor_advanced", generation: payload.generation };
    });
  } catch (error) {
    if (error?.code === "ENOENT") throw new Error("external_trust_anchor_missing_or_unreadable");
    throw error;
  }
}
