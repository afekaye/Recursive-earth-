'use strict';

// Test/development-only v2 capability boundary. This helper is not wired to
// production Owner authentication, key custody, application routes or IPC.
const crypto = require('node:crypto');
const { parseJsonStrict } = require('./nativeArchiveSnapshotV2.cjs');

const ZERO_HASH = '0'.repeat(64);
const HASH_RE = /^[a-f0-9]{64}$/;
const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const MAX_RECORD_BYTES = 16 * 1024;
const MAX_RECORDS = 8192;
const PAYLOAD_KEYS = [
  'version', 'keyId', 'issuer', 'audience', 'authorizationId',
  'ownerSubject', 'sessionBindingSha256', 'nonce', 'issuedAt', 'expiresAt',
  'operation', 'storageDomain', 'archiveId', 'expectedGeneration',
  'expectedManifestSha256'
];
const RECORD_KEYS = [
  'version', 'sequence', 'authorizationId', 'nonce', 'keyId',
  'ownerSubject', 'sessionBindingSha256', 'capabilitySha256', 'operation',
  'storageDomain', 'archiveId', 'snapshotId', 'expectedGeneration',
  'expectedManifestSha256', 'consumedAt', 'previousHash', 'hash'
];

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}
function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function orderedObject(value, keys) {
  const out = {};
  for (const key of keys) out[key] = value[key];
  return out;
}
function canonicalPayload(payload) { return JSON.stringify(orderedObject(payload, PAYLOAD_KEYS)); }
function recordBody(record) { return orderedObject(record, RECORD_KEYS.filter(key => key !== 'hash')); }
function isoTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN;
}

function signOwnerCapabilityV2(payload, privateKey) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) fail('owner_capability_v2_invalid_payload');
  const ordered = orderedObject(payload, PAYLOAD_KEYS);
  const bytes = Buffer.from(JSON.stringify(ordered));
  return { payload: ordered, signature: crypto.sign(null, bytes, privateKey).toString('base64') };
}

function verifyOwnerCapabilityV2(capability, publicKeys, expected, nowMs = Date.now()) {
  if (!capability || typeof capability !== 'object' || Array.isArray(capability) ||
      Object.keys(capability).length !== 2 ||
      !Object.hasOwn(capability, 'payload') || !Object.hasOwn(capability, 'signature')) {
    fail('owner_capability_v2_invalid_shape');
  }
  const payload = capability.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).length !== PAYLOAD_KEYS.length ||
      PAYLOAD_KEYS.some(key => !Object.hasOwn(payload, key)) ||
      canonicalPayload(payload) !== JSON.stringify(payload)) {
    fail('owner_capability_v2_invalid_payload');
  }
  if (payload.version !== 2 ||
      typeof payload.keyId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(payload.keyId) ||
      typeof payload.issuer !== 'string' || payload.issuer !== expected.issuer ||
      typeof payload.audience !== 'string' || payload.audience !== expected.audience ||
      !UUID_RE.test(payload.authorizationId || '') ||
      typeof payload.ownerSubject !== 'string' || payload.ownerSubject !== expected.ownerSubject ||
      !HASH_RE.test(payload.sessionBindingSha256 || '') ||
      !UUID_RE.test(payload.nonce || '') ||
      payload.operation !== 'archive.verify' ||
      payload.storageDomain !== 'receipt-archive' ||
      payload.archiveId !== expected.archiveId ||
      !Number.isSafeInteger(payload.expectedGeneration) || payload.expectedGeneration < 0 ||
      !HASH_RE.test(payload.expectedManifestSha256 || '')) {
    fail('owner_capability_v2_invalid_payload');
  }
  const issuedAt = isoTime(payload.issuedAt), expiresAt = isoTime(payload.expiresAt);
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt) ||
      issuedAt > nowMs + 2000 || expiresAt <= nowMs ||
      expiresAt <= issuedAt || expiresAt - issuedAt > 30_000) {
    fail('owner_capability_v2_expired_or_invalid_time');
  }
  if (!publicKeys || !Object.hasOwn(publicKeys, payload.keyId)) fail('owner_capability_v2_unknown_key');
  if (typeof capability.signature !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(capability.signature)) {
    fail('owner_capability_v2_invalid_signature');
  }
  let key;
  try { key = crypto.createPublicKey(publicKeys[payload.keyId]); }
  catch { fail('owner_capability_v2_invalid_key'); }
  if (key.asymmetricKeyType !== 'ed25519') fail('owner_capability_v2_invalid_key');
  const signature = Buffer.from(capability.signature, 'base64');
  if (signature.toString('base64') !== capability.signature ||
      !crypto.verify(null, Buffer.from(canonicalPayload(payload)), key, signature)) {
    fail('owner_capability_v2_invalid_signature');
  }
  return payload;
}

async function writeAll(file, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const count = await file.writeAsync(bytes.subarray(offset));
    if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length - offset) fail('owner_capability_v2_journal_write_no_progress');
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
    if (total > MAX_RECORD_BYTES) fail('owner_capability_v2_journal_record_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}
async function readNamed(directory, name) {
  const file = await directory.openReadAsync(name);
  try { return await readAll(file); }
  finally { await file.closeAsync(); }
}
function recordName(sequence) { return 'v2-' + String(sequence).padStart(12, '0') + '.rec'; }

async function readCapabilityLedgerV2(directory) {
  await directory.syncAsync();
  const names = (await directory.listAsync()).sort();
  if (names.some(name => name.startsWith('v2-stage-'))) return { status: 'incomplete_staging', records: [] };
  const recordsNames = names.filter(name => /^v2-[0-9]{12}\.rec$/.test(name));
  if (recordsNames.length !== names.length) return { status: 'unexpected_entry', records: [] };
  if (recordsNames.length > MAX_RECORDS) return { status: 'capacity_exceeded', records: [] };
  const records = [], nonces = new Set(), authorizationIds = new Set();
  let previousHash = ZERO_HASH;
  for (let i = 0; i < recordsNames.length; i++) {
    if (recordsNames[i] !== recordName(i + 1)) return { status: 'sequence_gap', records };
    const bytes = await readNamed(directory, recordsNames[i]);
    if (!bytes.length || bytes[bytes.length - 1] !== 0x0a) return { status: 'torn_record', records };
    let record;
    try { record = parseJsonStrict(bytes.toString('utf8').slice(0, -1), 'invalid_record_json'); }
    catch { return { status: 'invalid_record_json', records }; }
    if (bytes.toString('utf8') !== JSON.stringify(record) + '\n' ||
        !record || typeof record !== 'object' || Array.isArray(record) ||
        JSON.stringify(orderedObject(record, RECORD_KEYS)) !== JSON.stringify(record) ||
        Object.keys(record).length !== RECORD_KEYS.length ||
        RECORD_KEYS.some(key => !Object.hasOwn(record, key)) ||
        record.version !== 2 || record.sequence !== i + 1 ||
        !UUID_RE.test(record.authorizationId || '') || authorizationIds.has(record.authorizationId) ||
        !UUID_RE.test(record.nonce || '') || nonces.has(record.nonce) ||
        typeof record.keyId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(record.keyId) ||
        typeof record.ownerSubject !== 'string' || !record.ownerSubject ||
        !HASH_RE.test(record.sessionBindingSha256 || '') ||
        !HASH_RE.test(record.capabilitySha256 || '') ||
        record.operation !== 'archive.verify' || record.storageDomain !== 'receipt-archive' ||
        typeof record.archiveId !== 'string' || !record.archiveId ||
        !UUID_RE.test(record.snapshotId || '') ||
        !Number.isSafeInteger(record.expectedGeneration) || record.expectedGeneration < 0 ||
        !HASH_RE.test(record.expectedManifestSha256 || '') ||
        !Number.isFinite(isoTime(record.consumedAt)) ||
        record.previousHash !== previousHash || !HASH_RE.test(record.hash || '') ||
        sha256(Buffer.from(JSON.stringify(recordBody(record)))) !== record.hash) {
      return { status: 'invalid_record_chain', records };
    }
    records.push(record);
    nonces.add(record.nonce);
    authorizationIds.add(record.authorizationId);
    previousHash = record.hash;
  }
  return { status: 'clean', records, nonces, authorizationIds };
}

async function appendCapabilityRecordV2({ directory, payload, capability, snapshotId, fault }) {
  const prior = await readCapabilityLedgerV2(directory);
  if (prior.status !== 'clean') fail('owner_capability_v2_journal_' + prior.status);
  if (prior.nonces.has(payload.nonce) || prior.authorizationIds.has(payload.authorizationId)) fail('owner_capability_v2_replayed');
  if (prior.records.length >= MAX_RECORDS) fail('owner_capability_v2_journal_capacity_exceeded');
  const sequence = prior.records.length + 1;
  const record = {
    version: 2, sequence, authorizationId: payload.authorizationId,
    nonce: payload.nonce, keyId: payload.keyId, ownerSubject: payload.ownerSubject,
    sessionBindingSha256: payload.sessionBindingSha256,
    capabilitySha256: sha256(Buffer.from(JSON.stringify(capability))),
    operation: payload.operation, storageDomain: payload.storageDomain,
    archiveId: payload.archiveId, snapshotId,
    expectedGeneration: payload.expectedGeneration,
    expectedManifestSha256: payload.expectedManifestSha256,
    consumedAt: new Date().toISOString(), previousHash: prior.records.length ? prior.records.at(-1).hash : ZERO_HASH
  };
  record.hash = sha256(Buffer.from(JSON.stringify(recordBody(record))));
  const stageName = 'v2-stage-' + payload.nonce + '-' + String(sequence).padStart(12, '0');
  const finalName = recordName(sequence);
  const staged = await directory.createExclusiveAsync(stageName, 0o600);
  let opened = true;
  try {
    if (fault) await fault('v2_stage_created');
    await writeAll(staged, Buffer.from(JSON.stringify(record) + '\n'));
    if (fault) await fault('v2_record_written');
    await staged.syncAsync();
    if (fault) await fault('v2_record_file_synced');
    await staged.closeAsync(); opened = false;
    await directory.publishAsync(stageName, finalName, true);
    if (fault) await fault('v2_record_published');
    await directory.syncAsync();
    if (fault) await fault('v2_journal_directory_synced');
  } finally {
    if (opened) { try { await staged.closeAsync(); } catch {} }
  }
  return {
    version: 2, sequence, authorizationId: payload.authorizationId,
    nonce: payload.nonce, keyId: payload.keyId, receiptHash: record.hash,
    capabilitySha256: record.capabilitySha256
  };
}

function createArchiveOwnerCapabilityV2({ snapshotManager, journalDirectory, publicKeys, archiveId, issuer, audience, ownerSubject, fault }) {
  if (!snapshotManager || typeof snapshotManager.describe !== 'function' || typeof snapshotManager.verify !== 'function') fail('snapshot_manager_required');
  if (!journalDirectory || typeof journalDirectory.createExclusiveAsync !== 'function') fail('capability_journal_directory_required');
  if (typeof archiveId !== 'string' || !archiveId || typeof issuer !== 'string' || !issuer ||
      typeof audience !== 'string' || !audience || typeof ownerSubject !== 'string' || !ownerSubject) fail('owner_capability_v2_configuration_invalid');
  const descriptions = new Map();
  let tail = Promise.resolve(), started = false, stopped = false;

  async function withMutex(fn) {
    const previous = tail;
    let release;
    tail = new Promise(resolve => { release = resolve; });
    await previous;
    try { return await fn(); } finally { release(); }
  }

  return {
    async start() {
      if (stopped) fail('owner_capability_v2_service_stopped');
      await journalDirectory.assertPrivate();
      const ledger = await readCapabilityLedgerV2(journalDirectory);
      if (ledger.status !== 'clean') fail('owner_capability_v2_journal_' + ledger.status);
      started = true;
      return { status: ledger.status, consumed: ledger.records.length };
    },
    async describe() {
      if (!started || stopped) fail('owner_capability_v2_service_not_ready');
      const result = await snapshotManager.describe();
      descriptions.set(result.snapshotId, result);
      return result;
    },
    async verify(request) {
      if (!started || stopped) fail('owner_capability_v2_service_not_ready');
      if (!request || Object.keys(request).length !== 4 ||
          request.version !== 2 || request.operation !== 'archive.verify' ||
          !UUID_RE.test(request.snapshotId || '') ||
          !request.capability || typeof request.capability !== 'object') {
        fail('owner_capability_v2_request_invalid');
      }
      const payload = verifyOwnerCapabilityV2(request.capability, publicKeys, {
        archiveId, issuer, audience, ownerSubject
      });
      const receipt = await withMutex(async () => {
        const ledger = await readCapabilityLedgerV2(journalDirectory);
        if (ledger.status !== 'clean') fail('owner_capability_v2_journal_' + ledger.status);
        if (ledger.nonces.has(payload.nonce) || ledger.authorizationIds.has(payload.authorizationId)) {
          fail('owner_capability_v2_replayed');
        }
        const description = descriptions.get(request.snapshotId);
        if (!description) fail('snapshot_handle_expired_or_unknown');
        if (payload.expectedGeneration !== description.generation ||
            payload.expectedManifestSha256 !== description.manifestSha256) {
          fail('owner_capability_v2_scope_mismatch');
        }
        return appendCapabilityRecordV2({
          directory: journalDirectory, payload, capability: request.capability,
          snapshotId: request.snapshotId
        });
      });
      if (fault) await fault('v2_capability_consumed_durable_before_verify', { payload, request });
      const verified = await snapshotManager.verify({
        version: 2, operation: 'archive.verify', snapshotId: request.snapshotId,
        expectedGeneration: payload.expectedGeneration,
        expectedManifestSha256: payload.expectedManifestSha256
      });
      descriptions.delete(request.snapshotId);
      return {
        version: 2, operation: 'archive.verify', result: verified.result,
        archiveId, generation: verified.generation,
        manifestSha256: verified.manifestSha256,
        snapshotIdentitySha256: verified.snapshotIdentitySha256,
        capabilityReceipt: receipt
      };
    },
    async stop() {
      stopped = true;
      descriptions.clear();
      await snapshotManager.stop();
    },
    async readLedger() { return readCapabilityLedgerV2(journalDirectory); }
  };
}

module.exports = {
  signOwnerCapabilityV2,
  verifyOwnerCapabilityV2,
  readCapabilityLedgerV2,
  createArchiveOwnerCapabilityV2
};
