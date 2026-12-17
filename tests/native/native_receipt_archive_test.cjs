'use strict';
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NativeReceiptArchive, publishBytes, withNativeWriterLock, writeAll } = require('../../server/receiptArchive/nativeReceiptArchive.cjs');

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
  const backupFaultPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-backup-fault-'));
  const restoreFaultPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-restore-fault-'));
  const collisionRestorePath = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-restore-collision-'));
  for (const dir of [rootPath, backupPath, restorePath, faultPath, backupFaultPath, restoreFaultPath, collisionRestorePath]) fs.chmodSync(dir, 0o700);
  let archive, backup, restored, faultArchive, backupFault, restoreFault, collisionRestore;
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
    process.stdout.write('NATIVE_RECEIPT_STAGE: initial-archive-verified\n');
    const verified = await archive.verify();
    assert.equal(verified.generation, 1);
    assert.equal(verified.segments.length, 1);
    assert.equal(verified.baseSegmentCount, 0);

    // A reader lease must drain before an append writer enters its critical section.
    let readerEntered;
    const readerReady = new Promise(resolve => { readerEntered = resolve; });
    let releaseReader;
    const readerGate = new Promise(resolve => { releaseReader = resolve; });
    let blockFirstManifest = true;
    archive.fault = async point => {
      if (point === 'before_manifest_open' && blockFirstManifest) {
        blockFirstManifest = false;
        readerEntered();
        await readerGate;
      }
    };
    const heldRead = archive.verify();
    await readerReady;
    const secondReceipt = { ...receipt, txId: 'native-tx-reader-fence-2', baseRevision: 8, outcome: 'revision-9' };
    let writerFinished = false;
    const queuedWrite = archive.append(secondReceipt).then(value => { writerFinished = true; return value; });
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.equal(writerFinished, false, 'writer waits while a reader lease is active');
    releaseReader();
    await heldRead;
    assert.equal(await queuedWrite, reference.append(secondReceipt));
    archive.fault = undefined;

    // A reader starting after a writer owns the marker must wait until it is released.
    let writerEntered;
    const writerReady = new Promise(resolve => { writerEntered = resolve; });
    let releaseWriter;
    const writerGate = new Promise(resolve => { releaseWriter = resolve; });
    const heldWrite = withNativeWriterLock(archive.root, async () => {
      writerEntered();
      await writerGate;
    });
    await writerReady;
    let readerFinished = false;
    const queuedRead = archive.verify().then(value => { readerFinished = true; return value; });
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.equal(readerFinished, false, 'reader waits while writer marker is active');
    releaseWriter();
    await heldWrite;
    await queuedRead;

    // Abrupt process exit leaves a real reader lease behind; writers retain it and fail closed.
    const childScript = [
      "const native = require(process.env.NATIVE_DIRFD_ADDON);",
      "const { NativeReceiptArchive } = require(" + JSON.stringify(require.resolve("../helpers/nativeReceiptArchive.cjs")) + ");",
      "(async () => { const archive = await NativeReceiptArchive.open(native, process.argv[1], { fault: point => {",
      "if (point === 'after_sort_workspace_open') { require('node:fs').writeSync(1, 'verify-workspace-active'); process.exit(0); }",
      "} }); await archive.verify(); })().catch(error => { console.error(error); process.exit(1); });"
    ].join("\n");
    const child = spawnSync(process.execPath, ['-e', childScript, rootPath], {
      encoding: 'utf8', env: { ...process.env, NATIVE_DIRFD_ADDON: addonPath }
    });
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stdout, /verify-workspace-active/);
    process.stdout.write('NATIVE_RECEIPT_STAGE: crashed-reader-observed\n');
    const cleanupReaders = await archive.root.openChildAsync('.receipt-readers');
    const crashedLeases = await cleanupReaders.listAsync();
    assert.equal(crashedLeases.length, 1, 'process exit preserves its reader lease');
    const abandonedWorkspaces = (await archive.root.listAsync()).filter(name => name.startsWith('.verify-work-'));
    assert.equal(abandonedWorkspaces.length, 1, 'process exit preserves its verifier workspace');
    await assert.rejects(
      () => withNativeWriterLock(archive.root, async () => {}, { timeoutMs: 35, pollMs: 5 }),
      /reader_lease_timeout_fail_closed/
    );
    assert.equal((await cleanupReaders.listAsync()).length, 1, 'ordinary writers do not guess a dead reader is stale');
    await cleanupReaders.closeAsync();
    process.stdout.write('NATIVE_RECEIPT_STAGE: abandoned-reader-recovery-start\n');
    const recoveredWorkspaces = await archive.recoverAbandonedVerifyWorkspaces();
    process.stdout.write('NATIVE_RECEIPT_STAGE: abandoned-reader-recovery-complete\n');
    assert.deepEqual(recoveredWorkspaces, abandonedWorkspaces);
    const afterRecoveryReaders = await archive.root.openChildAsync('.receipt-readers');
    assert.deepEqual(await afterRecoveryReaders.listAsync(), [], 'identity-qualified recovery removes only the dead process lease');
    await afterRecoveryReaders.closeAsync();
    assert.equal((await archive.root.listAsync()).some(name => name.startsWith('.verify-work-')), false,
      'recovery removes the abandoned private verifier workspace');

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
    assert.equal(finalManifest.generation, 3);
    assert.equal(finalManifest.segments.length, 3);
    assert.equal((await archive.lookup(second.txId)).outcome, 'revision-9');

    process.stdout.write('NATIVE_RECEIPT_STAGE: writer-contention-and-reopen-complete\n');
    // A separate native capability contends on the same descriptor-relative writer lock.
    const secondHandle = await NativeReceiptArchive.open(native, rootPath);
    const third = { ...receipt, txId: 'native-tx-3', baseRevision: 9, outcome: 'revision-10' };
    const fourth = { ...receipt, txId: 'native-tx-4', baseRevision: 10, outcome: 'revision-11' };
    const expectedThird = reference.append(third);
    const expectedFourth = reference.append(fourth);
    const results = await Promise.all([archive.append(third), secondHandle.append(fourth)]);
    assert.deepEqual(results.sort(), [expectedThird, expectedFourth].sort());
    assert.equal((await archive.verify()).segments.length, 5);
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
    const sourceManifest = await archive.verify();
    const exported = await archive.exportBackup(backup.root);
    assert.equal(exported.version, sourceManifest.version, 'backup preserves manifest format version');
    assert.equal(exported.generation, sourceManifest.generation, 'backup preserves authoritative generation');
    assert.equal(exported.baseSegmentCount, sourceManifest.baseSegmentCount, 'backup preserves compaction base count');
    assert.deepEqual(exported.segments.map(ref => ref.sha256), sourceManifest.segments.map(ref => ref.sha256), 'backup preserves ordered segment content digests');
    assert.equal(exported.generation, 5);
    assert.deepEqual(await backup.verify(), exported, 'published backup manifest verifies byte-for-structure');
    assert.equal((await backup.verify()).segments.length, 5);
    await assert.rejects(() => archive.exportBackup(backup.root), /backup_destination_already_published/);

    // Backup copy failures before manifest publication leave no authoritative backup.
    backupFault = await NativeReceiptArchive.open(native, backupFaultPath);
    let failBackupWrite = true;
    archive.fault = point => {
      if (point === 'after_backup_segment_write' && failBackupWrite) {
        failBackupWrite = false; throw new Error('injected_backup_segment_write');
      }
    };
    await assert.rejects(() => archive.exportBackup(backupFault.root), /injected_backup_segment_write/);
    await assert.rejects(() => backupFault.verify(), /manifest_missing_or_unreadable/);
    assert.ok(!(await backupFault.root.listAsync()).some(name => name.startsWith('.stage-')), 'backup staging file cleaned after write fault');

    // A published segment with a failed directory sync is an orphan until manifest commit.
    let failBackupSegmentSync = true;
    archive.fault = point => {
      if (point === 'after_backup_segment_publish_before_directory_sync' && failBackupSegmentSync) {
        failBackupSegmentSync = false; throw new Error('injected_backup_segment_directory_sync');
      }
    };
    await assert.rejects(() => archive.exportBackup(backupFault.root), /injected_backup_segment_directory_sync/);
    await assert.rejects(() => backupFault.verify(), /manifest_missing_or_unreadable/);
    archive.fault = undefined;
    const recoveredBackup = await archive.exportBackup(backupFault.root);
    assert.equal((await backupFault.verify()).generation, recoveredBackup.generation);

    // Lost acknowledgement after backup-manifest rename is reconciled by verify + directory sync.
    await backupFault.root.unlinkAsync('manifest.json');
    await backupFault.root.syncAsync();
    let failBackupManifestAck = true;
    archive.fault = point => {
      if (point === 'after_backup_manifest_publish_before_directory_sync' && failBackupManifestAck) {
        failBackupManifestAck = false; throw new Error('injected_backup_manifest_ack');
      }
    };
    const reconciledBackup = await archive.exportBackup(backupFault.root);
    assert.equal((await backupFault.verify()).generation, reconciledBackup.generation);
    archive.fault = undefined;

    restored = await NativeReceiptArchive.open(native, restorePath);
    await publishBytes(restored.root, 'manifest.json', Buffer.from(JSON.stringify({ version: 2, generation: 0, segments: [] })), true);
    const restoredManifest = await restored.restoreBackup(backup.root);
    assert.deepEqual(restoredManifest, exported, 'restore returns the exact exported manifest');
    assert.deepEqual(await restored.verify(), exported, 'restored authoritative manifest matches backup exactly');
    assert.equal(restoredManifest.generation, 5);
    assert.equal((await restored.verify()).segments.length, 5);
    for (const expected of reference.verify().rows) {
      assert.deepEqual(await restored.lookup(expected.txId), expected, 'restored receipt parity: ' + expected.txId);
    }
    assert.equal((await restored.lookup('native-tx-4')).outcome, 'revision-11');

    // Restore can resume from already-published verified segments after an interrupted directory sync.
    restoreFault = await NativeReceiptArchive.open(native, restoreFaultPath);
    await publishBytes(restoreFault.root, 'manifest.json', Buffer.from(JSON.stringify({ version: 2, generation: 0, segments: [] })), true);
    let failRestoreSegmentSync = true;
    restoreFault.fault = point => {
      if (point === 'after_restore_segment_publish_before_directory_sync' && failRestoreSegmentSync) {
        failRestoreSegmentSync = false; throw new Error('injected_restore_segment_directory_sync');
      }
    };
    await assert.rejects(() => restoreFault.restoreBackup(backup.root), /injected_restore_segment_directory_sync/);
    assert.equal((await restoreFault.verify()).generation, 0);
    restoreFault.fault = undefined;
    const recoveredRestore = await restoreFault.restoreBackup(backup.root);
    assert.equal(recoveredRestore.generation, 5);
    assert.equal((await restoreFault.verify()).segments.length, 5);

    // Missing manifest recovery and ambiguous manifest acknowledgement use the pinned target.
    await restoreFault.root.unlinkAsync('manifest.json');
    await restoreFault.root.syncAsync();
    let failRestoreManifestAck = true;
    restoreFault.fault = point => {
      if (point === 'after_restore_manifest_publish_before_directory_sync' && failRestoreManifestAck) {
        failRestoreManifestAck = false; throw new Error('injected_restore_manifest_ack');
      }
    };
    const reconciledRestore = await restoreFault.restoreBackup(backup.root);
    assert.equal(reconciledRestore.generation, 5);
    assert.equal((await restoreFault.verify()).generation, 5);
    restoreFault.fault = undefined;

    // A backup older than the target is rejected; equal-generation divergent manifests conflict.
    await publishBytes(restoreFault.root, 'manifest.json', Buffer.from(JSON.stringify({ version: 3, generation: 6, segments: [], baseSegmentCount: 0 })), false);
    await assert.rejects(() => restoreFault.restoreBackup(backup.root), /stale_backup_restore_rejected/);
    await publishBytes(restoreFault.root, 'manifest.json', Buffer.from(JSON.stringify({ version: 3, generation: 5, segments: [], baseSegmentCount: 0 })), false);
    await assert.rejects(() => restoreFault.restoreBackup(backup.root), /same_generation_backup_conflict/);

    // A pre-existing segment basename with different bytes is never overwritten by restore.
    collisionRestore = await NativeReceiptArchive.open(native, collisionRestorePath);
    await publishBytes(collisionRestore.root, 'manifest.json', Buffer.from(JSON.stringify({ version: 2, generation: 0, segments: [] })), true);
    const backupFirstSegment = (await backup.verify()).segments[0];
    await publishBytes(collisionRestore.root, backupFirstSegment.file, Buffer.from('collision'), true);
    await assert.rejects(() => collisionRestore.restoreBackup(backup.root), /restore_segment_name_collision/);
    assert.equal((await collisionRestore.verify()).generation, 0);

    faultArchive = await NativeReceiptArchive.open(native, faultPath);
    await publishBytes(faultArchive.root, 'manifest.json', Buffer.from(JSON.stringify({ version: 2, generation: 0, segments: [] })), true);
    const archiveFaultPoints = [
      'after_segment_write', 'after_segment_file_sync', 'after_segment_close',
      'before_segment_publish', 'after_segment_publish_before_directory_sync', 'after_segment_directory_sync',
      'after_manifest_write', 'after_manifest_file_sync', 'after_manifest_close', 'before_manifest_publish',
      'after_manifest_publish_before_directory_sync', 'after_manifest_directory_sync'
    ];
    let expectedGeneration = 0;
    for (let i = 0; i < archiveFaultPoints.length; i++) {
      const point = archiveFaultPoints[i];
      let failOnce = true;
      faultArchive.fault = observed => {
        if (observed === point && failOnce) { failOnce = false; throw new Error('injected_' + point); }
      };
      const candidate = { ...receipt, txId: 'native-fault-' + i, baseRevision: 20 + i, outcome: 'fault-revision-' + i };
      await assert.rejects(() => faultArchive.append(candidate), new RegExp('injected_' + point));
      const afterFailure = await faultArchive.verify();
      const publishedManifest = point.startsWith('after_manifest_publish_') || point === 'after_manifest_directory_sync';
      assert.equal(afterFailure.generation, expectedGeneration + (publishedManifest ? 1 : 0), point + ' manifest authority');
      const retryResult = await faultArchive.append(candidate);
      assert.equal(retryResult, publishedManifest ? 'replayed' : 'committed', point + ' retry reconciliation');
      expectedGeneration++;
      assert.equal((await faultArchive.verify()).generation, expectedGeneration, point + ' final generation');
      assert.ok(!(await faultArchive.root.listAsync()).includes('.receipt-writer.lock'), point + ' releases writer lock');
    }
    faultArchive.fault = undefined;

    // Compaction outputs are not authoritative until the compacted manifest is published.
    let failCompactSegmentPublish = true;
    archive.fault = point => {
      if (point === 'after_compact_segment_publish_before_directory_sync' && failCompactSegmentPublish) {
        failCompactSegmentPublish = false; throw new Error('injected_compact_segment_publish');
      }
    };
    await assert.rejects(() => archive.compact(), /injected_compact_segment_publish/);
    assert.equal((await archive.verify()).generation, 5);

    let failCompactSegmentsSync = true;
    archive.fault = point => {
      if (point === 'after_compact_segments_directory_sync' && failCompactSegmentsSync) {
        failCompactSegmentsSync = false; throw new Error('injected_compact_segments_sync');
      }
    };
    await assert.rejects(() => archive.compact(), /injected_compact_segments_sync/);
    assert.equal((await archive.verify()).generation, 5);

    let failCompactManifestAck = true;
    archive.fault = point => {
      if (point === 'after_compact_manifest_publish_before_directory_sync' && failCompactManifestAck) {
        failCompactManifestAck = false; throw new Error('injected_compact_manifest_ack');
      }
    };
    const compacted = await archive.compact();
    archive.fault = undefined;
    assert.equal(compacted.generation, 6);
    assert.equal(compacted.baseSegmentCount, compacted.segments.length);
    assert.equal((await archive.verify()).segments.length, 1);
    assert.equal((await archive.lookup('native-tx-1')).outcome, 'revision-8');

    // Complete archive-facade orphan inventory capability path: the verified manifest
    // is authoritative, candidate names are classified, and inspection never mutates.
    const inventoryManifestBefore = Buffer.from(await (async () => {
      const handle = await archive.root.openReadAsync('manifest.json');
      try { const chunks = []; while (true) { const chunk = await handle.readAsync(64 * 1024); if (!chunk.length) break; chunks.push(chunk); } return Buffer.concat(chunks); }
      finally { await handle.closeAsync(); }
    })());
    const inventoryStage = '.stage-00000000-0000-4000-8000-000000000011.tmp';
    const inventoryStageHandle = await archive.root.createExclusiveAsync(inventoryStage);
    await writeAll(inventoryStageHandle, Buffer.from('orphan-inventory-candidate'));
    await inventoryStageHandle.syncAsync();
    await inventoryStageHandle.closeAsync();
    const inventoryNamesBefore = (await archive.root.listAsync()).sort();
    const inventoryReport = await archive.inspectOrphans();
    assert.equal(inventoryReport.generation, compacted.generation);
    assert.equal(inventoryReport.destructiveActionsTaken, false);
    assert.ok(inventoryReport.artifacts.some(item => item.name === inventoryStage && item.status === 'unreferenced-candidate'));
    assert.ok(inventoryReport.artifacts.some(item => item.name === compacted.segments[0].file && item.status === 'manifest-referenced'));
    assert.ok(inventoryReport.artifacts.every(item => item.action === 'retain-pending-identity-safe-recovery'));
    assert.deepEqual((await archive.root.listAsync()).sort(), inventoryNamesBefore, 'inventory does not alter archive names');
    const inventoryManifestAfter = await (async () => {
      const handle = await archive.root.openReadAsync('manifest.json');
      try { const chunks = []; while (true) { const chunk = await handle.readAsync(64 * 1024); if (!chunk.length) break; chunks.push(chunk); } return Buffer.concat(chunks); }
      finally { await handle.closeAsync(); }
    })();
    assert.deepEqual(inventoryManifestAfter, inventoryManifestBefore, 'inventory preserves authoritative manifest bytes');

    // Every inventory fault boundary fails closed and leaves candidates intact.
    for (const faultPoint of [
      'before_orphan_inventory_verify', 'after_orphan_inventory_verify',
      'before_orphan_inventory_list', 'after_orphan_inventory_list',
      'before_orphan_inventory_manifest_recheck', 'after_orphan_inventory_manifest_recheck'
    ]) {
      let injected = false;
      archive.fault = async observed => {
        if (observed === faultPoint && !injected) { injected = true; throw new Error('injected_' + faultPoint); }
      };
      await assert.rejects(() => archive.inspectOrphans(), new RegExp('injected_' + faultPoint));
      assert.equal(injected, true, faultPoint + ' reached');
      assert.deepEqual((await archive.root.listAsync()).sort(), inventoryNamesBefore, faultPoint + ' preserves candidates');
    }
    archive.fault = undefined;

    // A manifest change injected between inventory and the final manifest recheck is rejected.
    const originalInventoryManifest = JSON.parse(inventoryManifestBefore.toString('utf8'));
    let changedInventoryManifest = false;
    archive.fault = async point => {
      if (point === 'before_orphan_inventory_manifest_recheck' && !changedInventoryManifest) {
        changedInventoryManifest = true;
        await archive.root.unlinkAsync('manifest.json');
        const changed = { ...originalInventoryManifest, generation: originalInventoryManifest.generation + 1 };
        await publishBytes(archive.root, 'manifest.json', Buffer.from(JSON.stringify(changed)), true);
      }
    };
    await assert.rejects(() => archive.inspectOrphans(), /orphan_inventory_manifest_changed/);
    assert.equal(changedInventoryManifest, true);
    archive.fault = undefined;
    await archive.root.unlinkAsync('manifest.json');
    await publishBytes(archive.root, 'manifest.json', inventoryManifestBefore, true);
    assert.deepEqual(await archive.verify(), originalInventoryManifest, 'test restores the original verified manifest');
    await archive.root.unlinkAsync(inventoryStage);
    await archive.root.syncAsync();

    process.stdout.write('NATIVE_RECEIPT_STAGE: compaction-and-backup-restore-complete\n');
    // An owner record without verifiable boot/process identity is preserved
    // and fails closed immediately; it is never treated as proof of staleness.
    await archive.root.mkdirAsync('.receipt-writer.lock');
    const staleLock = await archive.root.openChildAsync('.receipt-writer.lock');
    const staleOwner = await staleLock.createExclusiveAsync('owner.json');
    await writeAll(staleOwner, Buffer.from(JSON.stringify({
      token: 'abandoned-owner-token', pid: 99999999, acquiredAt: '2000-01-01T00:00:00.000Z'
    })));
    await staleOwner.syncAsync();
    await staleOwner.closeAsync();
    await staleLock.syncAsync();
    await staleLock.closeAsync();
    await archive.root.syncAsync();
    await assert.rejects(
      () => withNativeWriterLock(archive.root, async () => 'must_not_run', { timeoutMs: 25, pollMs: 5 }),
      /writer_lock_owner_invalid_fail_closed/
    );
    assert.ok((await archive.root.listAsync()).includes('.receipt-writer.lock'), 'stale-looking lock is preserved');
    const manualLock = await archive.root.openChildAsync('.receipt-writer.lock');
    await manualLock.unlinkAsync('owner.json');
    await manualLock.closeAsync();
    await archive.root.rmdirAsync('.receipt-writer.lock');
    await archive.root.syncAsync();

    process.stdout.write('NATIVE_RECEIPT_STAGE: stale-writer-lock-check-complete\n');
    // Staging cleanup is limited to private-root regular files and serialized by the writer lock.
    const abandonedStage = '.stage-00000000-0000-4000-8000-000000000001.tmp';
    const stageHandle = await archive.root.createExclusiveAsync(abandonedStage);
    await writeAll(stageHandle, Buffer.from('abandoned staging bytes\\n'));
    await stageHandle.syncAsync();
    await stageHandle.closeAsync();
    await withNativeWriterLock(archive.root, async () => {
      await assert.rejects(
        () => archive.cleanupStagingOrphans({ timeoutMs: 25, pollMs: 5 }),
        /writer_lock_timeout_fail_closed/
      );
    });
    assert.ok((await archive.root.listAsync()).includes(abandonedStage), 'lock contention preserves staging candidate');
    assert.deepEqual(await archive.cleanupStagingOrphans(), [abandonedStage]);
    assert.ok(!(await archive.root.listAsync()).includes(abandonedStage), 'service-private cleanup removes abandoned regular stage');

    const stageDirectory = '.stage-00000000-0000-4000-8000-000000000002.tmp';
    await archive.root.mkdirAsync(stageDirectory, 0o700);
    await assert.rejects(() => archive.cleanupStagingOrphans());
    assert.ok((await archive.root.listAsync()).includes(stageDirectory));
    await archive.root.rmdirAsync(stageDirectory);

    const stageSymlink = '.stage-00000000-0000-4000-8000-000000000003.tmp';
    fs.symlinkSync('manifest.json', path.join(rootPath, stageSymlink));
    await assert.rejects(() => archive.cleanupStagingOrphans());
    assert.equal(fs.lstatSync(path.join(rootPath, stageSymlink)).isSymbolicLink(), true);
    fs.unlinkSync(path.join(rootPath, stageSymlink));

    process.stdout.write('NATIVE_RECEIPT_STAGE: staging-cleanup-complete\n');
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
    if (restoreFault) { try { await restoreFault.close(); } catch {} }
    if (collisionRestore) { try { await collisionRestore.close(); } catch {} }
    if (backupFault) { try { await backupFault.close(); } catch {} }
    if (restored) { try { await restored.close(); } catch {} }
    if (backup) { try { await backup.close(); } catch {} }
    if (archive) { try { await archive.close(); } catch {} }
    for (const dir of [rootPath, backupPath, restorePath, faultPath, backupFaultPath, restoreFaultPath, collisionRestorePath]) fs.rmSync(dir, { recursive: true, force: true });
  }
  process.stdout.write('PASS: native descriptor archive append/verify/replay/conflict, cross-capability writer lock, backup/restore, compaction and digest rejection\n');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
