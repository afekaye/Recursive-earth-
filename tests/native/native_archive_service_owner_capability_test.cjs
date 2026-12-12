'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');

const socketPath = process.env.RE_ARCHIVE_SOCKET;
const privateKeyPath = process.env.RE_ARCHIVE_OWNER_PRIVATE_KEY_PATH;
const tokenPath = process.env.RE_ARCHIVE_TEST_TOKEN_PATH;
const archiveId = 'recursive-earth-test-archive';
const manifestSha256 = crypto.createHash('sha256')
  .update(Buffer.from(JSON.stringify({ version: 2, generation: 0, segments: [] })))
  .digest('hex');
const privateKey = crypto.createPrivateKey(fs.readFileSync(privateKeyPath, 'utf8'));

function request(value) {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  return new Promise(resolve => {
    const socket = net.createConnection(socketPath);
    let data = '';
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    socket.setEncoding('utf8');
    socket.on('data', chunk => { data += chunk; });
    socket.once('error', error => finish({ error: error.message }));
    // Keep the client write half open until the asynchronous broker reply arrives.\n    socket.once('connect', () => socket.write(raw + '\n'));
    socket.once('end', () => {
      try { finish({ response: JSON.parse(data) }); }
      catch { finish({ error: 'connection_closed_without_valid_response' }); }
    });
    socket.once('close', () => {
      if (!settled) finish({ error: 'connection_closed_without_response' });
    });
  });
}
function capability(overrides = {}) {
  const now = Date.now();
  const payload = {
    version: 1,
    nonce: crypto.randomUUID(),
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 30_000).toISOString(),
    operation: 'archive.verify',
    storageDomain: 'receipt-archive',
    archiveId,
    expectedGeneration: 0,
    expectedManifestSha256: manifestSha256,
    ...overrides,
  };
  return {
    payload,
    signature: crypto.sign(null, Buffer.from(JSON.stringify(payload)), privateKey).toString('base64'),
  };
}
function verifyRequest(token) {
  return {
    version: 1,
    id: crypto.randomUUID(),
    op: 'verify',
    capability: token,
  };
}
async function main() {
  const mode = process.argv[2];
  if (mode === 'crash-consume') {
    const token = capability();
    fs.writeFileSync(tokenPath, JSON.stringify(token), { mode: 0o600 });
    const result = await request(verifyRequest(token));
    assert.ok(result.error, 'service must terminate after durable capability consumption and before acknowledging');
    process.stdout.write('PASS: client observed no success acknowledgement after injected post-fsync service crash.\n');
    return;
  }
  if (mode !== 'replay-after-restart') throw new Error('expected crash-consume or replay-after-restart mode');

  const consumed = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
  const replayed = await request(verifyRequest(consumed));
  assert.equal(replayed.response?.ok, false, JSON.stringify(replayed));
  assert.equal(replayed.response?.error, 'owner_capability_replayed',
    'a capability consumed before the previous process crash must remain spent after restart');

  const expired = capability({
    nonce: crypto.randomUUID(),
    issuedAt: new Date(Date.now() - 120_000).toISOString(),
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
  });
  const expiredResult = await request(verifyRequest(expired));
  assert.equal(expiredResult.response?.error, 'owner_capability_expired_or_invalid_time');

  const wrongArchive = capability({ nonce: crypto.randomUUID(), archiveId: 'other-archive' });
  const wrongArchiveResult = await request(verifyRequest(wrongArchive));
  assert.equal(wrongArchiveResult.response?.error, 'owner_capability_scope_mismatch');

  const wrongGeneration = capability({ nonce: crypto.randomUUID(), expectedGeneration: 99 });
  const wrongGenerationResult = await request(verifyRequest(wrongGeneration));
  assert.equal(wrongGenerationResult.response?.error, 'owner_capability_scope_mismatch');

  const wrongDigest = capability({ nonce: crypto.randomUUID(), expectedManifestSha256: 'f'.repeat(64) });
  const wrongDigestResult = await request(verifyRequest(wrongDigest));
  assert.equal(wrongDigestResult.response?.error, 'owner_capability_scope_mismatch');

  const tampered = capability({ nonce: crypto.randomUUID() });
  tampered.payload.archiveId = 'forged-after-signing';
  const tamperedResult = await request(verifyRequest(tampered));
  assert.equal(tamperedResult.response?.error, 'owner_capability_invalid_signature');

  const fresh = await request(verifyRequest(capability()));
  assert.equal(fresh.response?.ok, true, JSON.stringify(fresh));
  assert.equal(fresh.response?.generation, 0);
  assert.equal(fresh.response?.capabilityReceipt?.sequence, 2);

  const concurrentToken = capability();
  const concurrent = await Promise.all([
    request(verifyRequest(concurrentToken)),
    request(verifyRequest(concurrentToken)),
  ]);
  assert.equal(concurrent.filter(item => item.response?.ok === true).length, 1,
    'concurrent use of a single-use capability must have exactly one winner');
  assert.equal(concurrent.filter(item => item.response?.error === 'owner_capability_replayed').length, 1,
    'the concurrent loser must observe durable replay rejection');

  process.stdout.write('PASS: Owner capability signature, expiry, archive/generation/digest scope, crash durability, restart replay and concurrent single-use fencing.\n');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
