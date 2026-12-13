'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NativeReceiptArchive, publishBytes } = require('../helpers/nativeReceiptArchive.cjs');
const { createArchiveSnapshotV2 } = require('../helpers/nativeArchiveSnapshotV2.cjs');
const {
  signOwnerCapabilityV2, createArchiveOwnerCapabilityV2, readCapabilityLedgerV2
} = require('../helpers/nativeArchiveOwnerCapabilityV2.cjs');

const native = require(process.env.NATIVE_DIRFD_ADDON);
const archiveId = 'receipt-archive-primary';
const issuer = 'recursive-earth-owner';
const audience = 'recursive-earth-archive-service';
const ownerSubject = 'canonical-owner-profile-001';
const keyId = 'owner-ed25519-2026-01';
const keyPair = crypto.generateKeyPairSync('ed25519');
const publicKeys = { [keyId]: keyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString() };

function receipt(id) {
  return {
    txId: id, actorId: ownerSubject, fingerprint: 'fp-' + id,
    endpoint: '/api/owner/archive/verify', method: 'POST', baseRevision: 7,
    committedAt: '2026-12-13T00:00:00.000Z', outcome: 'verified'
  };
}
async function fixture() {
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-cap-v2-'));
  fs.chmodSync(rootPath, 0o700);
  const archive = await NativeReceiptArchive.open(native, rootPath);
  try {
    const segment = Buffer.from(JSON.stringify(receipt('v2-receipt-1')) + '\n');
    await publishBytes(archive.root, 'segment-00000001.ndjson', segment, true);
    const manifest = {
      version: 2, generation: 7,
      segments: [{ file: 'segment-00000001.ndjson', sha256: crypto.createHash('sha256').update(segment).digest('hex') }]
    };
    await publishBytes(archive.root, 'manifest.json', Buffer.from(JSON.stringify(manifest)), true);
    await archive.root.mkdirAsync('capability-journal-v2', 0o700);
    await archive.root.syncAsync();
  } finally { await archive.close(); }
  return rootPath;
}
async function setup(rootPath, options = {}) {
  const snapshotManager = createArchiveSnapshotV2({ native, rootPath, archiveId, ttlMs: 30000 });
  const root = await native.openTrustedAsync(rootPath);
  const journalDirectory = await root.openChildAsync('capability-journal-v2');
  const service = createArchiveOwnerCapabilityV2({
    snapshotManager, journalDirectory, publicKeys, archiveId, issuer, audience, ownerSubject,
    fault: options.fault
  });
  await service.start();
  return { service, root, journalDirectory };
}
function makeCapability(description, overrides = {}) {
  const now = Date.now();
  const payload = {
    version: 2,
    keyId,
    issuer,
    audience,
    authorizationId: crypto.randomUUID(),
    ownerSubject,
    sessionBindingSha256: 'a'.repeat(64),
    nonce: crypto.randomUUID(),
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 20000).toISOString(),
    operation: 'archive.verify',
    storageDomain: 'receipt-archive',
    archiveId,
    expectedGeneration: description.generation,
    expectedManifestSha256: description.manifestSha256,
    ...overrides
  };
  return { payload, signature: crypto.sign(null, Buffer.from(JSON.stringify(payload)), keyPair.privateKey).toString('base64') };
}
function verifyRequest(description, capability) {
  return { version: 2, operation: 'archive.verify', snapshotId: description.snapshotId, capability };
}
async function main() {
  if (!process.env.NATIVE_DIRFD_ADDON) throw new Error('NATIVE_DIRFD_ADDON required');
  const rootPath = await fixture();
  let setupState = await setup(rootPath);
  let service = setupState.service;
  try {
    const described = await service.describe();
    const token = makeCapability(described);
    const verified = await service.verify(verifyRequest(described, token));
    assert.equal(verified.result, 'verified');
    assert.equal(verified.generation, 7);
    assert.equal(verified.capabilityReceipt.sequence, 1);
    assert.equal((await service.readLedger()).status, 'clean');
    await assert.rejects(() => service.verify(verifyRequest(described, token)), /owner_capability_v2_replayed/);

    // Exact v2 schema rejects v1 tokens, unknown fields and duplicate JSON keys.
    await assert.rejects(() => service.verify({ version: 1, operation: 'archive.verify', snapshotId: described.snapshotId, capability: token }), /owner_capability_v2_request_invalid/);
    await assert.rejects(() => service.verify({ ...verifyRequest(described, token), extra: true }), /owner_capability_v2_request_invalid/);
    const { parseJsonStrict } = require('../helpers/nativeArchiveSnapshotV2.cjs');
    assert.throws(() => parseJsonStrict('{"version":2,"version":2}', 'invalid_json'), /archive_duplicate_json_key/);

    // Signed but out-of-scope or invalid tokens are rejected before nonce consumption.
    const wrongGeneration = await service.describe();
    const wrongGenerationToken = makeCapability(wrongGeneration, { expectedGeneration: 999 });
    await assert.rejects(() => service.verify(verifyRequest(wrongGeneration, wrongGenerationToken)), /owner_capability_v2_scope_mismatch/);
    const wrongOwner = makeCapability(wrongGeneration, { ownerSubject: 'not-canonical-owner' });
    await assert.rejects(() => service.verify(verifyRequest(wrongGeneration, wrongOwner)), /owner_capability_v2_invalid_payload/);
    const wrongAudience = makeCapability(wrongGeneration, { audience: 'another-service' });
    await assert.rejects(() => service.verify(verifyRequest(wrongGeneration, wrongAudience)), /owner_capability_v2_invalid_payload/);
    const expired = makeCapability(wrongGeneration, {
      issuedAt: new Date(Date.now() - 60000).toISOString(),
      expiresAt: new Date(Date.now() - 30000).toISOString()
    });
    await assert.rejects(() => service.verify(verifyRequest(wrongGeneration, expired)), /owner_capability_v2_expired_or_invalid_time/);
    const tampered = makeCapability(wrongGeneration);
    tampered.payload.archiveId = 'forged-after-signing';
    await assert.rejects(() => service.verify(verifyRequest(wrongGeneration, tampered)), /owner_capability_v2_invalid_payload|owner_capability_v2_invalid_signature/);

    // Concurrent reuse of one signed capability has exactly one durable winner.
    const concurrentDescription = await service.describe();
    const concurrentToken = makeCapability(concurrentDescription);
    const concurrent = await Promise.allSettled([
      service.verify(verifyRequest(concurrentDescription, concurrentToken)),
      service.verify(verifyRequest(concurrentDescription, concurrentToken))
    ]);
    assert.equal(concurrent.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal(concurrent.filter(x => x.status === 'rejected' && /owner_capability_v2_replayed/.test(x.reason.message)).length, 1);

    // A lost response after journal-directory fsync leaves the nonce spent after restart.
    await service.stop();
    await setupState.journalDirectory.closeAsync();
    await setupState.root.closeAsync();
    let injected = await setup(rootPath, {
      fault: async point => { if (point === 'v2_capability_consumed_durable_before_verify') throw new Error('injected_lost_response_after_durable_consume'); }
    });
    const lostDescription = await injected.service.describe();
    const lostToken = makeCapability(lostDescription);
    await assert.rejects(() => injected.service.verify(verifyRequest(lostDescription, lostToken)), /injected_lost_response_after_durable_consume/);
    await injected.service.stop();
    await injected.journalDirectory.closeAsync();
    await injected.root.closeAsync();

    const restarted = await setup(rootPath);
    await assert.rejects(() => restarted.service.verify(verifyRequest(lostDescription, lostToken)), /owner_capability_v2_replayed/);
    const ledger = await restarted.service.readLedger();
    assert.equal(ledger.status, 'clean');
    assert.equal(ledger.records.some(record => record.nonce === lostToken.payload.nonce), true);
    await restarted.service.stop();
    await restarted.journalDirectory.closeAsync();
    await restarted.root.closeAsync();
    process.stdout.write('PASS: v2 Ed25519 capability schema, key/Owner/session binding, expiry, exact snapshot scope, durable hash-chain nonce journal, concurrent single-use and lost-response restart replay.\\n');
  } finally {
    try { await service.stop(); } catch {}
    try { await setupState.journalDirectory.closeAsync(); } catch {}
    try { await setupState.root.closeAsync(); } catch {}
    fs.rmSync(rootPath, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
