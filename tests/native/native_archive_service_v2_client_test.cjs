'use strict';
const assert = require('node:assert/strict');
const net = require('node:net');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { signOwnerCapabilityV2 } = require('../helpers/nativeArchiveOwnerCapabilityV2.cjs');
const { signStatusAuthorizationV2 } = require('../helpers/nativeArchiveOutcomeV2.cjs');

const socketPath = process.env.RE_ARCHIVE_SOCKET;
const archiveId = process.env.RE_ARCHIVE_ID || 'test-archive-v2';
const privateKeyPath = process.env.RE_ARCHIVE_OWNER_PRIVATE_KEY;
const issuer = process.env.RE_ARCHIVE_OWNER_ISSUER || 'recursive-earth-test-owner';
const audience = process.env.RE_ARCHIVE_OWNER_AUDIENCE || 'recursive-earth-archive-broker';
const ownerSubject = process.env.RE_ARCHIVE_OWNER_SUBJECT || 'test-owner-subject';

function request(raw) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => { data += chunk; });
    socket.once('error', error => {
      if (!data && (error.code === 'ECONNRESET' || error.code === 'EPIPE')) resolve(null);
      else reject(error);
    });
    socket.once('connect', () => socket.end(raw + '\n'));
    socket.once('end', () => {
      if (!data) return resolve(null);
      try { resolve(JSON.parse(data)); } catch { reject(new Error('invalid broker response: ' + JSON.stringify(data))); }
    });
  });
}
function frame(value) { return JSON.stringify(value); }
function statusRequestFor(capability) {
  const now = Date.now();
  const capabilitySha256 = crypto.createHash('sha256').update(JSON.stringify(capability)).digest('hex');
  const authorization = signStatusAuthorizationV2({
    version: 2, keyId: process.env.RE_ARCHIVE_OWNER_KEY_ID || 'test-owner-v2',
    issuer, audience, authorizationId: capability.payload.authorizationId,
    capabilitySha256, ownerSubject,
    sessionBindingSha256: capability.payload.sessionBindingSha256,
    nonce: id(), issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 20000).toISOString(),
    operation: 'archive.status', archiveId
  }, fs.readFileSync(privateKeyPath));
  return { version: 2, id: id(), op: 'status', authorization };
}
function id() { return crypto.randomUUID(); }
function payloadFor(description, mode) {
  const now = Date.now();
  return {
    version: 2,
    keyId: process.env.RE_ARCHIVE_OWNER_KEY_ID || 'test-owner-v2',
    issuer, audience, authorizationId: mode === 'fault' ? 'f0f0f0f0-0000-4000-8000-000000000001' : id(), ownerSubject,
    sessionBindingSha256: crypto.createHash('sha256').update('test-session-binding').digest('hex'),
    nonce: id(), issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 20000).toISOString(),
    operation: 'archive.verify', storageDomain: 'receipt-archive', archiveId,
    expectedGeneration: description.generation,
    expectedManifestSha256: description.manifestSha256
  };
}
async function main() {
  const mode = process.argv[2];
  if (mode === 'unauthorized') {
    const result = await request(frame({ version: 2, id: id(), op: 'describe' }));
    assert.equal(result?.error, 'peer_not_authorized');
    return;
  }
  if (!privateKeyPath) throw new Error('RE_ARCHIVE_OWNER_PRIVATE_KEY required');
  if (mode === 'replay') {
    const saved = JSON.parse(fs.readFileSync(process.env.RE_ARCHIVE_REPLAY_FILE, 'utf8'));
    const result = await request(frame(saved.verifyRequest));
    assert.equal(result?.ok, false);
    assert.equal(result?.error, 'owner_capability_v2_replayed');
    const status = await request(frame(saved.statusRequest));
    assert.equal(status?.ok, true, JSON.stringify(status));
    assert.equal(status.result.status, process.env.RE_ARCHIVE_EXPECTED_STATUS || 'pending', JSON.stringify(status));
    process.stdout.write('PASS: durable nonce replay rejected and authenticated status remains pending after restart.\\n');
    return;
  }
  const described = await request(frame({ version: 2, id: id(), op: 'describe' }));
  assert.equal(described?.ok, true, JSON.stringify(described));
  assert.equal(described.result.operation, 'archive.describe');
  const capability = signOwnerCapabilityV2(payloadFor(described.result, mode), fs.readFileSync(privateKeyPath));
  const verifyRequest = {
    version: 2, id: id(), op: 'verify',
    snapshotId: described.result.snapshotId, capability
  };
  if (mode === 'outcome-fault') {
    fs.writeFileSync(process.env.RE_ARCHIVE_REPLAY_FILE, JSON.stringify({ verifyRequest, statusRequest: statusRequestFor(capability) }), { mode: 0o600, flag: 'wx' });
    const response = await request(frame(verifyRequest));
    assert.equal(response, null, 'outcome publication fault must drop the broker response');
    process.stdout.write('PASS: broker lost response during outcome publication fault injection.\\n');
    return;
  }
  if (mode === 'fault') {
    fs.writeFileSync(process.env.RE_ARCHIVE_REPLAY_FILE, JSON.stringify({ verifyRequest, statusRequest: statusRequestFor(capability) }), { mode: 0o600, flag: 'wx' });
    const response = await request(frame(verifyRequest));
    assert.equal(response, null, 'fault injection must drop the response after durable nonce consume');
    process.stdout.write('PASS: broker lost response after durable capability consumption.\\n');
    return;
  }
  const verified = await request(frame(verifyRequest));
  assert.equal(verified?.ok, true, JSON.stringify(verified));
  assert.equal(verified.result.result, 'verified');
  assert.ok(verified.result.capabilityReceipt?.receiptHash);
  assert.ok(verified.result.outcomeReceipt?.receiptHash);
  const status = await request(frame(statusRequestFor(capability)));
  assert.equal(status?.ok, true, JSON.stringify(status));
  assert.equal(status.result.status, 'verified', JSON.stringify(status));
  const replayed = await request(frame({ ...verifyRequest, id: id() }));
  assert.equal(replayed?.ok, false);
  assert.equal(replayed?.error, 'owner_capability_v2_replayed');
  process.stdout.write('PASS: v2 descriptor snapshot describe/verify and nonce replay rejection.\\n');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
