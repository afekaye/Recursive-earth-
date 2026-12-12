'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  signOwnerCapability,
  verifyOwnerCapability,
  readCapabilityLedger,
  consumeOwnerCapability,
} = require('../helpers/nativeArchiveOwnerCapability.cjs');
const { createArchiveService } = require('../helpers/nativeArchiveService.cjs');

const addonPath = process.env.NATIVE_DIRFD_ADDON;
if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled native capability addon');
const native = require(addonPath);
const MAX_LEDGER_RECORDS = 8192;
const archiveId = 'capability-journal-test';
const manifestSha256 = crypto.createHash('sha256').update('fixed-test-manifest').digest('hex');
const expected = {
  operation: 'archive.verify',
  storageDomain: 'receipt-archive',
  archiveId,
  expectedGeneration: 7,
  expectedManifestSha256: manifestSha256,
};
const keys = crypto.generateKeyPairSync('ed25519');
const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' });

function token() {
  const now = Date.now();
  return signOwnerCapability({
    version: 1,
    nonce: crypto.randomUUID(),
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 30_000).toISOString(),
    ...expected,
  }, keys.privateKey);
}
async function openJournal(rootPath) {
  const root = await native.openTrustedAsync(rootPath);
  await root.mkdirAsync('capability-journal', 0o700);
  await root.syncAsync();
  const journal = await root.openChildAsync('capability-journal');
  await root.assertPrivate();
  await journal.assertPrivate();
  return { root, journal };
}
async function closeJournal(layout) {
  try { await layout.journal.closeAsync(); } catch {}
  try { await layout.root.closeAsync(); } catch {}
}
async function writeNamed(directory, name, bytes) {
  const file = await directory.createExclusiveAsync(name, 0o600);
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const count = await file.writeAsync(bytes.subarray(offset));
      if (!Number.isSafeInteger(count) || count <= 0) throw new Error('fixture_write_no_progress');
      offset += count;
    }
    await file.syncAsync();
  } finally { await file.closeAsync(); }
  await directory.syncAsync();
}
async function replaceNamed(directory, name, bytes) {
  await directory.unlinkAsync(name);
  await writeNamed(directory, name, bytes);
}
async function expectFault(rootPath, point, expectedStatus) {
  const layout = await openJournal(rootPath);
  try {
    await assert.rejects(
      consumeOwnerCapability({
        directory: layout.journal,
        capability: token(),
        publicKey: publicKeyPem,
        expected,
        fault: async observed => {
          if (observed === point) throw new Error('injected_capability_boundary:' + point);
        },
      }),
      new RegExp('injected_capability_boundary')
    );
    const ledger = await readCapabilityLedger(layout.journal);
    assert.equal(ledger.status, expectedStatus, point + ' restart classification');
    assert.equal(ledger.records.length, expectedStatus === 'clean' ? 1 : 0);
    if (expectedStatus === 'clean') {
      const record = ledger.records[0];
      assert.equal(record.sequence, 1);
      assert.equal(record.operation, expected.operation);
      assert.equal(record.expectedManifestSha256, expected.expectedManifestSha256);
      await assert.rejects(
        consumeOwnerCapability({
          directory: layout.journal,
          capability: JSON.parse(JSON.stringify(tokenForRecord(record))),
          publicKey: publicKeyPem,
          expected,
        }),
        error => error.code === 'owner_capability_replayed'
      );
    } else {
      assert.ok((await layout.journal.listAsync()).some(name => name.startsWith('oc-stage-')),
        'ambiguous staging evidence must be retained');
    }
  } finally { await closeJournal(layout); }
}
function tokenForRecord(record) {
  // Rebuild a valid signed token with the consumed nonce; scope and timestamps are fresh.
  const now = Date.now();
  return signOwnerCapability({
    version: 1,
    nonce: record.nonce,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 30_000).toISOString(),
    ...expected,
  }, keys.privateKey);
}
async function runInterruptedPublicationMatrix() {
  const cases = [
    ['capability_stage_created', 'incomplete_staging'],
    ['capability_record_written', 'incomplete_staging'],
    ['capability_record_file_synced', 'incomplete_staging'],
    ['capability_record_published', 'clean'],
    ['capability_journal_directory_synced', 'clean'],
  ];
  for (const [point, status] of cases) {
    const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-capability-fault-'));
    fs.chmodSync(rootPath, 0o700);
    try { await expectFault(rootPath, point, status); }
    finally { fs.rmSync(rootPath, { recursive: true, force: true }); }
  }
  return cases.length;
}
async function runTornAndTamperChecks() {
  const tornRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-capability-torn-'));
  fs.chmodSync(tornRoot, 0o700);
  try {
    const layout = await openJournal(tornRoot);
    await writeNamed(layout.journal, 'oc-000000000001.rec', Buffer.from('{"version":1,"sequence":1}'));
    const torn = await readCapabilityLedger(layout.journal);
    assert.equal(torn.status, 'torn_record');
    await closeJournal(layout);
  } finally { fs.rmSync(tornRoot, { recursive: true, force: true }); }

  const tamperRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-capability-tamper-'));
  fs.chmodSync(tamperRoot, 0o700);
  try {
    const layout = await openJournal(tamperRoot);
    await consumeOwnerCapability({
      directory: layout.journal,
      capability: token(),
      publicKey: publicKeyPem,
      expected,
    });
    const file = await layout.journal.openReadAsync('oc-000000000001.rec');
    let bytes;
    try {
      const chunks = [];
      for (;;) { const chunk = await file.readAsync(4096); if (!chunk.length) break; chunks.push(chunk); }
      bytes = Buffer.concat(chunks);
    } finally { await file.closeAsync(); }
    const record = JSON.parse(bytes.toString('utf8'));
    record.expectedGeneration++;
    await replaceNamed(layout.journal, 'oc-000000000001.rec', Buffer.from(JSON.stringify(record) + '\n'));
    const corrupt = await readCapabilityLedger(layout.journal);
    assert.equal(corrupt.status, 'invalid_record_chain');
    await closeJournal(layout);
  } finally { fs.rmSync(tamperRoot, { recursive: true, force: true }); }
}
async function runInvalidKeyChecks() {
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const signed = token();
  assert.throws(
    () => verifyOwnerCapability(signed, rsa.publicKey.export({ type: 'spki', format: 'pem' }), expected),
    error => error.code === 'owner_capability_verification_key_invalid'
  );
  assert.throws(
    () => createArchiveService({
      native: {},
      acceptor: {},
      rootPath: '/tmp/recursive-earth-invalid-key-fixture',
      allowedUid: process.getuid() + 1,
      allowedGid: process.getgid(),
      ownerCapabilityPublicKey: rsa.publicKey.export({ type: 'spki', format: 'pem' }),
    }),
    /archive_service_owner_capability_public_key_invalid/
  );
  assert.throws(
    () => createArchiveService({
      native: {},
      acceptor: {},
      rootPath: '/tmp/recursive-earth-invalid-key-fixture',
      allowedUid: process.getuid() + 1,
      allowedGid: process.getgid(),
      ownerCapabilityPublicKey: 'not-a-public-key',
    }),
    /archive_service_owner_capability_public_key_invalid/
  );
}
async function runCapacityCheck() {
  const names = Array.from({ length: MAX_LEDGER_RECORDS + 1 }, (_, i) =>
    'oc-' + String(i + 1).padStart(12, '0') + '.rec');
  const fullDirectory = { syncAsync: async () => {}, listAsync: async () => names };
  const ledger = await readCapabilityLedger(fullDirectory);
  assert.equal(ledger.status, 'ledger_capacity_exceeded');
  await assert.rejects(
    consumeOwnerCapability({
      directory: fullDirectory,
      capability: token(),
      publicKey: publicKeyPem,
      expected,
    }),
    error => error.code === 'owner_capability_journal_ledger_capacity_exceeded'
  );
}
async function main() {
  const publicationCases = await runInterruptedPublicationMatrix();
  await runTornAndTamperChecks();
  await runInvalidKeyChecks();
  await runCapacityCheck();
  process.stdout.write(
    'PASS: Owner capability journal failure matrix; ' + publicationCases +
    ' interrupted publication boundaries; torn record; hash-chain tampering; invalid Ed25519 key configuration; ' +
    '8,192-record capacity fail-closed boundary.\n'
  );
}
main().catch(error => { console.error(error); process.exitCode = 1; });
