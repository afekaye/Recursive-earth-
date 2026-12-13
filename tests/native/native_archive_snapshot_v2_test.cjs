'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NativeReceiptArchive, publishBytes, withNativeWriterLock } = require('../helpers/nativeReceiptArchive.cjs');
const { createArchiveSnapshotV2, parseJsonStrict } = require('../helpers/nativeArchiveSnapshotV2.cjs');

const nativePath = process.env.NATIVE_DIRFD_ADDON;
if (!nativePath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled native capability addon');
const native = require(nativePath);

function receipt(id) {
  return {
    txId: id, actorId: 'owner-fixture', fingerprint: 'fingerprint-' + id,
    endpoint: '/api/fixture', method: 'POST', baseRevision: 1,
    committedAt: '2026-12-13T00:00:00.000Z', outcome: 'committed'
  };
}
async function fixture() {
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-archive-snapshot-v2-'));
  fs.chmodSync(rootPath, 0o700);
  const archive = await NativeReceiptArchive.open(native, rootPath);
  try {
    const segment = Buffer.from([JSON.stringify(receipt('snapshot-a')), JSON.stringify(receipt('snapshot-b'))].join('\n') + '\n');
    await publishBytes(archive.root, 'segment-00000001.ndjson', segment, true);
    const manifest = { version: 2, generation: 1, segments: [{ file: 'segment-00000001.ndjson', sha256: require('node:crypto').createHash('sha256').update(segment).digest('hex') }] };
    await publishBytes(archive.root, 'manifest.json', Buffer.from(JSON.stringify(manifest)), true);
  } finally { await archive.close(); }
  return rootPath;
}
function manager(rootPath, options = {}) {
  return createArchiveSnapshotV2({ native, rootPath, archiveId: 'receipt-archive-primary', ...options });
}

async function main() {
  assert.throws(() => parseJsonStrict('{\"version\":2,\"version\":2}', 'invalid_json'), /archive_duplicate_json_key/);
  assert.throws(() => parseJsonStrict('{\"nested\":{\"x\":1,\"x\":2}}', 'invalid_json'), /archive_duplicate_json_key/);
  // Successful describe/verify consumes the single-use snapshot and releases its reader lease.
  const rootPath = await fixture();
  let service = manager(rootPath);
  try {
    const described = await service.describe();
    assert.equal(described.version, 2);
    assert.equal(described.operation, 'archive.describe');
    assert.equal(described.generation, 1);
    assert.match(described.manifestSha256, /^[a-f0-9]{64}$/);
    const result = await service.verify({
      version: 2, operation: 'archive.verify', snapshotId: described.snapshotId,
      expectedGeneration: described.generation, expectedManifestSha256: described.manifestSha256
    });
    assert.equal(result.result, 'verified');
    assert.equal(result.generation, described.generation);
    assert.match(result.snapshotIdentitySha256, /^[a-f0-9]{64}$/);
    await assert.rejects(() => service.verify({
      version: 2, operation: 'archive.verify', snapshotId: described.snapshotId,
      expectedGeneration: 1, expectedManifestSha256: '0'.repeat(64)
    }), /snapshot_handle_expired_or_unknown/);
    await assert.rejects(() => service.verify({ version: 1, operation: 'verify', snapshotId: described.snapshotId,
      expectedGeneration: 1, expectedManifestSha256: described.manifestSha256 }), /archive_verify_v2_request_invalid/);

    // A separately described, still-pinned snapshot fences a writer. Once
    // its single-use verification completes, the lease is released and the
    // writer can proceed.
    const held = await service.describe();
    const other = await native.openTrustedAsync(rootPath);
    await assert.rejects(() => withNativeWriterLock(other, async () => {}, { timeoutMs: 40, pollMs: 5 }),
      /reader_lease_timeout_fail_closed/);
    await service.verify({
      version: 2, operation: 'archive.verify', snapshotId: held.snapshotId,
      expectedGeneration: held.generation, expectedManifestSha256: held.manifestSha256
    });
    await withNativeWriterLock(other, async () => 'writer admitted');
    await other.closeAsync();
  } finally { await service.stop(); }

  // Replacing the manifest pathname after describe invalidates the pinned snapshot.
  const manifestRoot = await fixture();
  service = manager(manifestRoot);
  try {
    const d = await service.describe();
    const replacement = path.join(manifestRoot, 'manifest-replacement.json');
    fs.writeFileSync(replacement, JSON.stringify({ version: 2, generation: 2, segments: [] }), { mode: 0o600 });
    fs.renameSync(replacement, path.join(manifestRoot, 'manifest.json'));
    await assert.rejects(() => service.verify({
      version: 2, operation: 'archive.verify', snapshotId: d.snapshotId,
      expectedGeneration: d.generation, expectedManifestSha256: d.manifestSha256
    }), /snapshot_entry_identity_changed/);
  } finally { await service.stop(); }

  // Replacing a referenced segment is detected even though the old inode remains open.
  const segmentRoot = await fixture();
  service = manager(segmentRoot);
  try {
    const d = await service.describe();
    const segment = path.join(segmentRoot, 'segment-00000001.ndjson');
    fs.renameSync(segment, segment + '.old');
    fs.writeFileSync(segment, 'replacement', { mode: 0o600 });
    await assert.rejects(() => service.verify({
      version: 2, operation: 'archive.verify', snapshotId: d.snapshotId,
      expectedGeneration: d.generation, expectedManifestSha256: d.manifestSha256
    }), /snapshot_entry_identity_changed/);
  } finally { await service.stop(); }

  // In-place mutation retains inode identity but the positional digest recheck detects it.
  const tamperRoot = await fixture();
  service = manager(tamperRoot);
  try {
    const d = await service.describe();
    fs.writeFileSync(path.join(tamperRoot, 'segment-00000001.ndjson'), JSON.stringify({ ...receipt('snapshot-a'), outcome: 'tampered in place' }) + '\n');
    await assert.rejects(() => service.verify({
      version: 2, operation: 'archive.verify', snapshotId: d.snapshotId,
      expectedGeneration: d.generation, expectedManifestSha256: d.manifestSha256
    }), /segment_digest_mismatch|segment_size_exceeded/);
  } finally { await service.stop(); }

  // Symlink substitution fails identity checks; a restarted manager has no old handles.
  const symlinkRoot = await fixture();
  service = manager(symlinkRoot);
  const d = await service.describe();
  const seg = path.join(symlinkRoot, 'segment-00000001.ndjson');
  fs.renameSync(seg, seg + '.old');
  fs.symlinkSync(seg + '.old', seg);
  await assert.rejects(() => service.verify({
    version: 2, operation: 'archive.verify', snapshotId: d.snapshotId,
    expectedGeneration: d.generation, expectedManifestSha256: d.manifestSha256
  }), /snapshot_entry_identity_changed/);
  await service.stop();
  service = manager(symlinkRoot);
  await assert.rejects(() => service.verify({
    version: 2, operation: 'archive.verify', snapshotId: d.snapshotId,
    expectedGeneration: d.generation, expectedManifestSha256: d.manifestSha256
  }), /snapshot_handle_expired_or_unknown/);
  await service.stop();

  // Expiry is monotonic and invalidates retained descriptors/leases.
  const expiryRoot = await fixture();
  let now = 0;
  service = manager(expiryRoot, { ttlMs: 25, clock: () => now });
  const expiry = await service.describe();
  now = 26;
  await assert.rejects(() => service.verify({
    version: 2, operation: 'archive.verify', snapshotId: expiry.snapshotId,
    expectedGeneration: expiry.generation, expectedManifestSha256: expiry.manifestSha256
  }), /snapshot_handle_expired_or_unknown/);
  await service.stop();

  process.stdout.write('PASS: v2 descriptor-backed snapshot describe/verify, writer fencing, manifest/segment replacement, symlink and in-place tamper rejection, expiry and restart invalidation.\\n');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
