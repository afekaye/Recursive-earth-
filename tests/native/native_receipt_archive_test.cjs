'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NativeReceiptArchive, publishBytes } = require('../helpers/nativeReceiptArchive.cjs');

function identity(receipt) {
  return JSON.stringify([receipt.actorId, receipt.fingerprint, receipt.endpoint, receipt.method, receipt.baseRevision]);
}
class ReferenceReceiptModel {
  constructor() { this.rows = new Map(); this.generation = 0; }
  append(receipt) {
    const prior = this.rows.get(receipt.txId);
    if (prior) {
      if (identity(prior) !== identity(receipt)) throw new Error('conflict_review');
      return 'replayed';
    }
    this.rows.set(receipt.txId, { ...receipt });
    this.generation++;
    return 'committed';
  }
  lookup(txId) { const row = this.rows.get(txId); return row && { ...row }; }
  verify() {
    const seen = new Set();
    for (const row of this.rows.values()) {
      if (seen.has(row.txId)) throw new Error('duplicate_id');
      seen.add(row.txId);
    }
    return { generation: this.generation, rows: [...this.rows.values()].map(row => ({ ...row })) };
  }
}

async function main() {
  const addonPath = process.env.NATIVE_DIRFD_ADDON;
  if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled addon');
  const native = require(addonPath);
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-receipt-'));
  const backupPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-backup-'));
  const restorePath = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-restore-'));
  const faultPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-fault-'));
  for (const dir of [rootPath, backupPath, restorePath, faultPath]) fs.chmodSync(dir, 0o700);
  let archive, backup, restored, faultArchive;
  try {
    archive = await NativeReceiptArchive.open(native, rootPath);
    const initial = Buffer.from(JSON.stringify({ version: 2, generation: 0, segments: [] }));
    await publishBytes(archive.root, 'manifest.json', initial, true);
    const reference = new ReferenceReceiptModel();
    const receipt = {
      txId: 'native-tx-1', actorId: 'owner-1', fingerprint: 'fp-native',
      endpoint: '/api/offline/sync', method: 'POST', baseRevision: 7,
      committedAt: '2026-12-12T00:00:00.000Z', outcome: 'revision-8'
    };
    assert.equal(await archive.append(receipt), reference.append(receipt));
    assert.equal(await archive.append(receipt), reference.append(receipt));
    assert.deepEqual(await archive.lookup(receipt.txId), receipt);
    const verified = await archive.verify();
    assert.equal(verified.generation, 1);
    assert.equal(verified.segments.length, 1);
    assert.equal(verified.baseSegmentCount, 0);

    // A changed outcome alone is an idempotent replay under the archive identity contract.
    // Change a fingerprint field to exercise a true transaction-identity conflict.
    const changedOutcome = { ...receipt, outcome: 'replayed-outcome-is-not-identity' };
    assert.equal(await archive.append(changedOutcome), reference.append(changedOutcome));
    const changed = { ...receipt, fingerprint: 'different-fingerprint' };
    assert.throws(() => reference.append(changed), /conflict_review/);
    await assert.rejects(() => archive.append(changed), /conflict_review/);

    const second = { ...receipt, txId: 'native-tx-2', baseRevision: 8, outcome: 'revision-9' };
    assert.equal(await archive.append(second), reference.append(second));
    const finalManifest = await archive.verify();
    assert.equal(finalManifest.generation, 2);
    assert.equal(finalManifest.segments.length, 2);
    assert.equal((await archive.lookup(second.txId)).outcome, 'revision-9');

    // A separate native capability contends on the same descriptor-relative writer lock.
    const secondHandle = await NativeReceiptArchive.open(native, rootPath);
    const third = { ...receipt, txId: 'native-tx-3', baseRevision: 9, outcome: 'revision-10' };
    const fourth = { ...receipt, txId: 'native-tx-4', baseRevision: 10, outcome: 'revision-11' };
    const expectedThird = reference.append(third);
    const expectedFourth = reference.append(fourth);
    const results = await Promise.all([archive.append(third), secondHandle.append(fourth)]);
    assert.deepEqual(results.sort(), [expectedThird, expectedFourth].sort());
    assert.equal((await archive.verify()).segments.length, 4);
    await secondHandle.close();

    // Re-open from a fresh trusted root capability and verify persisted bytes.
    await archive.close();
    archive = await NativeReceiptArchive.open(native, rootPath);
    const nativeVerified = await archive.verify();
    const referenceVerified = reference.verify();
    assert.equal(nativeVerified.generation, referenceVerified.generation);
    assert.equal(nativeVerified.segments.length, referenceVerified.rows.length);
    assert.equal(nativeVerified.baseSegmentCount, 0);
    for (const expected of referenceVerified.rows) assert.deepEqual(await archive.lookup(expected.txId), expected);

    backup = await NativeReceiptArchive.open(native, backupPath);
    const exported = await archive.exportBackup(backup.root);
    assert.equal(exported.generation, 4);
    assert.equal((await backup.verify()).segments.length, 4);

    restored = await NativeReceiptArchive.open(native, restorePath);
    await publishBytes(restored.root, 'manifest.json', Buffer.from(JSON.stringify({ version: 2, generation: 0, segments: [] })), true);
    const restoredManifest = await restored.restoreBackup(backup.root);
    assert.equal(restoredManifest.generation, 4);
    assert.equal((await restored.verify()).segments.length, 4);
    assert.equal((await restored.lookup('native-tx-4')).outcome, 'revision-11');

    let failManifestSyncOnce = true;
    faultArchive = await NativeReceiptArchive.open(native, faultPath, { fault(point) {
      if (point === 'after_manifest_publish_before_directory_sync' && failManifestSyncOnce) {
        failManifestSyncOnce = false;
        throw new Error('injected_directory_sync_failure');
      }
    } });
    await publishBytes(faultArchive.root, 'manifest.json', Buffer.from(JSON.stringify({ version: 2, generation: 0, segments: [] })), true);
    const uncertain = { ...receipt, txId: 'native-uncertain', baseRevision: 11, outcome: 'revision-12' };
    await assert.rejects(() => faultArchive.append(uncertain), /injected_directory_sync_failure/);
    // The rename may have published the authoritative manifest before sync failed.
    // Retrying must reconcile by reading the manifest, not publish a duplicate receipt.
    assert.equal(await faultArchive.append(uncertain), 'replayed');
    assert.equal((await faultArchive.verify()).generation, 1);
    assert.ok(!(await faultArchive.root.listAsync()).includes('.receipt-writer.lock'));

    const compacted = await archive.compact();
    assert.equal(compacted.generation, 5);
    assert.equal(compacted.baseSegmentCount, compacted.segments.length);
    assert.equal((await archive.verify()).segments.length, 1);
    assert.equal((await archive.lookup('native-tx-1')).outcome, 'revision-8');

    // Digest verification must reject a modified referenced segment.
    const manifest = await archive.loadManifest();
    const segment = manifest.segments[0].file;
    const target = path.join(rootPath, segment);
    const bytes = fs.readFileSync(target);
    const tampered = bytes.toString('utf8').replace('revision-8', 'revision-9');
    assert.notEqual(tampered, bytes.toString('utf8'), 'tamper fixture must alter a valid receipt field');
    fs.writeFileSync(target, Buffer.from(tampered, 'utf8'));
    await assert.rejects(() => archive.verify(), /segment_digest_mismatch/);
  } finally {
    if (faultArchive) { try { await faultArchive.close(); } catch {} }
    if (restored) { try { await restored.close(); } catch {} }
    if (backup) { try { await backup.close(); } catch {} }
    if (archive) { try { await archive.close(); } catch {} }
    for (const dir of [rootPath, backupPath, restorePath, faultPath]) fs.rmSync(dir, { recursive: true, force: true });
  }
  process.stdout.write('PASS: native descriptor archive append/verify/replay/conflict, cross-capability writer lock, backup/restore, compaction and digest rejection\n');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
