'use strict';

const crypto = require('node:crypto');

const ZERO_HASH = '0'.repeat(64);
const MAX_RECORD_BYTES = 16 * 1024;
const MAX_LEDGER_RECORDS = 8192;
const NONCE_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HASH_RE = /^[a-f0-9]{64}$/;
const RECORD_KEYS = [
  'version', 'sequence', 'nonce', 'capabilitySha256', 'operation',
  'storageDomain', 'archiveId', 'expectedGeneration',
  'expectedManifestSha256', 'consumedAt', 'previousHash', 'hash'
];
const PAYLOAD_KEYS = [
  'version', 'nonce', 'issuedAt', 'expiresAt', 'operation',
  'storageDomain', 'archiveId', 'expectedGeneration', 'expectedManifestSha256'
];

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}
function canonicalPayload(payload) {
  const ordered = {};
  for (const key of PAYLOAD_KEYS) ordered[key] = payload[key];
  return JSON.stringify(ordered);
}
function recordPayload(record) {
  const ordered = {};
  for (const key of RECORD_KEYS) {
    if (key !== 'hash') ordered[key] = record[key];
  }
  return ordered;
}
function makeRecord(fields, sequence, previousHash) {
  const record = {
    version: 1,
    sequence,
    nonce: fields.nonce,
    capabilitySha256: fields.capabilitySha256,
    operation: fields.operation,
    storageDomain: fields.storageDomain,
    archiveId: fields.archiveId,
    expectedGeneration: fields.expectedGeneration,
    expectedManifestSha256: fields.expectedManifestSha256,
    consumedAt: new Date().toISOString(),
    previousHash,
  };
  record.hash = sha256(Buffer.from(JSON.stringify(recordPayload(record))));
  return record;
}
function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}
function signOwnerCapability(payload, privateKey) {
  return {
    payload: JSON.parse(canonicalPayload(payload)),
    signature: crypto.sign(null, Buffer.from(canonicalPayload(payload)), privateKey).toString('base64'),
  };
}
function verifyOwnerCapability(capability, publicKeyInput, expected, nowMs = Date.now()) {
  if (!capability || typeof capability !== 'object' || Array.isArray(capability) ||
      Object.keys(capability).length !== 2 ||
      !Object.hasOwn(capability, 'payload') || !Object.hasOwn(capability, 'signature')) {
    fail('owner_capability_invalid_shape');
  }
  const payload = capability.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).length !== PAYLOAD_KEYS.length ||
      PAYLOAD_KEYS.some(key => !Object.hasOwn(payload, key))) {
    fail('owner_capability_invalid_payload');
  }
  if (payload.version !== 1 || !NONCE_RE.test(payload.nonce || '') ||
      canonicalPayload(payload) !== JSON.stringify(payload) ||
      typeof payload.issuedAt !== 'string' || typeof payload.expiresAt !== 'string' ||
      payload.operation !== 'archive.verify' || payload.storageDomain !== 'receipt-archive' ||
      typeof payload.archiveId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(payload.archiveId) ||
      !Number.isSafeInteger(payload.expectedGeneration) || payload.expectedGeneration < 0 ||
      !HASH_RE.test(payload.expectedManifestSha256 || '')) {
    fail('owner_capability_invalid_payload');
  }
  const issuedAt = Date.parse(payload.issuedAt);
  const expiresAt = Date.parse(payload.expiresAt);
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt) ||
      new Date(issuedAt).toISOString() !== payload.issuedAt ||
      new Date(expiresAt).toISOString() !== payload.expiresAt ||
      issuedAt > nowMs + 30_000 || expiresAt <= nowMs ||
      expiresAt <= issuedAt || expiresAt - issuedAt > 60_000) {
    fail('owner_capability_expired_or_invalid_time');
  }
  if (typeof capability.signature !== 'string' ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(capability.signature)) {
    fail('owner_capability_invalid_signature');
  }
  let publicKey;
  try { publicKey = crypto.createPublicKey(publicKeyInput); }
  catch { fail('owner_capability_verification_key_invalid'); }
  if (publicKey.asymmetricKeyType !== 'ed25519') fail('owner_capability_verification_key_invalid');
  const signature = Buffer.from(capability.signature, 'base64');
  if (signature.toString('base64') !== capability.signature ||
      !crypto.verify(null, Buffer.from(canonicalPayload(payload)), publicKey, signature)) {
    fail('owner_capability_invalid_signature');
  }
  for (const key of ['operation', 'storageDomain', 'archiveId', 'expectedGeneration', 'expectedManifestSha256']) {
    if (payload[key] !== expected[key]) fail('owner_capability_scope_mismatch');
  }
  return payload;
}
async function writeAll(file, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const count = await file.writeAsync(bytes.subarray(offset));
    if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length - offset) {
      fail('owner_capability_journal_write_no_progress');
    }
    offset += count;
  }
}
async function readAll(file) {
  const chunks = [];
  let total = 0;
  for (;;) {
    const chunk = await file.readAsync(Math.min(4096, MAX_RECORD_BYTES + 1 - total));
    if (!chunk.length) break;
    total += chunk.length;
    if (total > MAX_RECORD_BYTES) fail('owner_capability_journal_record_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}
async function readNamed(directory, name) {
  const file = await directory.openReadAsync(name);
  try { return await readAll(file); }
  finally { await file.closeAsync(); }
}
function recordName(sequence) {
  return 'oc-' + String(sequence).padStart(12, '0') + '.rec';
}
async function readCapabilityLedger(directory) {
  await directory.syncAsync();
  const names = (await directory.listAsync()).sort();
  const staged = names.filter(name => name.startsWith('oc-stage-'));
  if (staged.length) return { status: 'incomplete_staging', records: [], stagedNames: staged };
  const recordNames = names.filter(name => /^oc-[0-9]{12}\.rec$/.test(name));
  if (recordNames.length !== names.length) return { status: 'unexpected_entry', records: [] };
  if (recordNames.length > MAX_LEDGER_RECORDS) return { status: 'ledger_capacity_exceeded', records: [] };
  const records = [];
  const nonces = new Set();
  let previousHash = ZERO_HASH;
  for (let i = 0; i < recordNames.length; i++) {
    if (recordNames[i] !== recordName(i + 1)) return { status: 'sequence_gap', records };
    const bytes = await readNamed(directory, recordNames[i]);
    if (!bytes.length || bytes[bytes.length - 1] !== 0x0a) return { status: 'torn_record', records };
    let parsed;
    try { parsed = JSON.parse(bytes.toString('utf8')); }
    catch { return { status: 'invalid_record_json', records }; }
    if (bytes.toString('utf8') !== JSON.stringify(parsed) + '\n') return { status: 'noncanonical_record', records };
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
        Object.keys(parsed).length !== RECORD_KEYS.length ||
        RECORD_KEYS.some(key => !Object.hasOwn(parsed, key)) ||
        parsed.version !== 1 || parsed.sequence !== i + 1 ||
        !NONCE_RE.test(parsed.nonce || '') || nonces.has(parsed.nonce) ||
        !HASH_RE.test(parsed.capabilitySha256 || '') ||
        parsed.operation !== 'archive.verify' || parsed.storageDomain !== 'receipt-archive' ||
        typeof parsed.archiveId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(parsed.archiveId) ||
        !Number.isSafeInteger(parsed.expectedGeneration) || parsed.expectedGeneration < 0 ||
        !HASH_RE.test(parsed.expectedManifestSha256 || '') ||
        typeof parsed.consumedAt !== 'string' || !Number.isFinite(Date.parse(parsed.consumedAt)) ||
        new Date(Date.parse(parsed.consumedAt)).toISOString() !== parsed.consumedAt ||
        parsed.previousHash !== previousHash || !HASH_RE.test(parsed.hash || '') ||
        sha256(Buffer.from(JSON.stringify(recordPayload(parsed)))) !== parsed.hash) {
      return { status: 'invalid_record_chain', records };
    }
    records.push(parsed);
    nonces.add(parsed.nonce);
    previousHash = parsed.hash;
  }
  return { status: 'clean', records, nonces };
}
async function consumeOwnerCapability({ directory, capability, publicKey, expected, fault }) {
  const payload = verifyOwnerCapability(capability, publicKey, expected);
  const prior = await readCapabilityLedger(directory);
  if (prior.status !== 'clean') fail('owner_capability_journal_' + prior.status);
  if (prior.nonces.has(payload.nonce)) fail('owner_capability_replayed');
  if (prior.records.length >= MAX_LEDGER_RECORDS) fail('owner_capability_journal_capacity_exceeded');

  const capabilitySha256 = sha256(Buffer.from(JSON.stringify(capability)));
  const previousHash = prior.records.length ? prior.records[prior.records.length - 1].hash : ZERO_HASH;
  const record = makeRecord({
    nonce: payload.nonce,
    capabilitySha256,
    operation: payload.operation,
    storageDomain: payload.storageDomain,
    archiveId: payload.archiveId,
    expectedGeneration: payload.expectedGeneration,
    expectedManifestSha256: payload.expectedManifestSha256,
  }, prior.records.length + 1, previousHash);
  const sequence = record.sequence;
  const stageName = 'oc-stage-' + payload.nonce + '-' + String(sequence).padStart(12, '0');
  const finalName = recordName(sequence);
  const staged = await directory.createExclusiveAsync(stageName, 0o600);
  let stagedOpen = true;
  try {
    if (fault) await fault('capability_stage_created');
    await writeAll(staged, Buffer.from(JSON.stringify(record) + '\n'));
    if (fault) await fault('capability_record_written');
    await staged.syncAsync();
    if (fault) await fault('capability_record_file_synced');
    await staged.closeAsync();
    stagedOpen = false;
    await directory.publishAsync(stageName, finalName, true);
    if (fault) await fault('capability_record_published');
    await directory.syncAsync();
    if (fault) await fault('capability_journal_directory_synced');
  } finally {
    if (stagedOpen) { try { await staged.closeAsync(); } catch {} }
  }
  return {
    sequence,
    nonce: payload.nonce,
    receiptHash: record.hash,
    capabilitySha256,
  };
}

module.exports = {
  signOwnerCapability,
  verifyOwnerCapability,
  readCapabilityLedger,
  consumeOwnerCapability,
};
