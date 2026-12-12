'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NativeReceiptArchive, publishBytes } = require('../helpers/nativeReceiptArchive.cjs');
const { createRun, mergeRuns } = require('../helpers/nativeReceiptExternalSort.cjs');

async function main() {
  // An exclusive-create collision is an object owned by somebody else.
  // Failure cleanup must never unlink that pre-existing name.
  const attemptedDeletes = [];
  const collisionRoot = {
    async createExclusiveAsync(name) {
      assert.equal(name, 'verify-run-collision.tmp');
      const error = new Error('already exists');
      error.code = 'EEXIST';
      throw error;
    },
    async unlinkAsync(name) { attemptedDeletes.push(name); }
  };
  await assert.rejects(
    () => createRun(collisionRoot, [['collision-id', 'identity']], () => 'verify-run-collision.tmp'),
    error => error.code === 'EEXIST'
  );
  await assert.rejects(
    () => mergeRuns(collisionRoot, 'left.tmp', 'right.tmp', () => 'verify-run-collision.tmp'),
    error => error.code === 'EEXIST'
  );
  assert.deepEqual(attemptedDeletes, [], 'exclusive-create collision must never unlink a pre-existing object');
  const addonPath = process.env.NATIVE_DIRFD_ADDON;
  if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled addon');
  const native = require(addonPath);
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-external-sort-'));
  fs.chmodSync(rootPath, 0o700);
  let archive;
  try {
    archive = await NativeReceiptArchive.open(native, rootPath);
    const refs = [];
    const total = 250001;
    const perSegment = 10000;
    for (let start = 0, index = 0; start < total; start += perSegment, index++) {
      const end = Math.min(total, start + perSegment);
      const rows = [];
      for (let n = start; n < end; n++) {
        const receipt = {
          txId: 'external-sort-' + String(n).padStart(9, '0'),
          actorId: 'owner-1',
          fingerprint: 'fp-' + n,
          endpoint: '/api/offline/sync',
          method: 'POST',
          baseRevision: n,
          committedAt: '2026-12-12T00:00:00.000Z',
          outcome: 'revision-' + (n + 1)
        };
        rows.push(JSON.stringify(receipt) + '\n');
      }
      const bytes = Buffer.from(rows.join(''), 'utf8');
      const file = 'large-' + String(index).padStart(5, '0') + '.ndjson';
      await publishBytes(archive.root, file, bytes, true);
      refs.push({ file, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    const manifest = { version: 3, generation: refs.length, segments: refs, baseSegmentCount: 0 };
    await publishBytes(archive.root, 'manifest.json', Buffer.from(JSON.stringify(manifest)), false);
    const verified = await archive.verify();
    assert.equal(verified.generation, refs.length);
    assert.equal(verified.segments.length, refs.length);
    const leftovers = (await archive.root.listAsync()).filter(name => name.startsWith('.verify-work-'));
    assert.deepEqual(leftovers, [], 'private external-sort workspace is removed after successful verification');

    archive.fault = async point => {
      if (point === 'after_manifest_read') throw new Error('injected_manifest_read_failure');
    };
    await assert.rejects(() => archive.verify(), /manifest_missing_or_unreadable/);
    archive.fault = async point => {
      if (point === 'after_segment_read') throw new Error('segment_read_injected_failure');
    };
    await assert.rejects(() => archive.verify(), /segment_read_injected_failure/);
    assert.deepEqual((await archive.root.listAsync()).filter(name => name.startsWith('.verify-work-')), [],
      'manifest and segment read failures do not leave sort workspaces');
    archive.fault = undefined;
    const duplicateA = {
      txId: 'cross-run-duplicate', actorId: 'owner-1', fingerprint: 'same-fingerprint',
      endpoint: '/api/offline/sync', method: 'POST', baseRevision: 7,
      committedAt: '2026-12-12T00:00:00.000Z', outcome: 'revision-8'
    };
    const duplicateB = { ...duplicateA, outcome: 'revision-9' };
    const fillerRows = Array.from({ length: 4095 }, (_, index) => ({
      txId: 'filler-' + String(index).padStart(5, '0'), actorId: 'owner-1',
      fingerprint: 'filler-fp-' + index, endpoint: '/api/offline/sync', method: 'POST',
      baseRevision: index, committedAt: '2026-12-12T00:00:00.000Z', outcome: 'filler'
    }));
    async function fixtureSegment(file, receipts) {
      const bytes = Buffer.from(receipts.map(receipt => JSON.stringify(receipt)).join('\n') + '\n');
      await publishBytes(archive.root, file, bytes, true);
      return { file, sha256: createHash('sha256').update(bytes).digest('hex') };
    }
    const duplicateRefs = [
      await fixtureSegment('duplicate-first-run.ndjson', [...fillerRows, duplicateA]),
      await fixtureSegment('duplicate-second-run.ndjson', [duplicateB])
    ];
    await publishBytes(archive.root, 'manifest.json', Buffer.from(JSON.stringify({
      version: 3, generation: refs.length + 1, segments: duplicateRefs, baseSegmentCount: 0
    })), false);
    const sortFaultPoints = [
      'after_sort_workspace_open',
      'after_sort_run_write',
      'after_sort_run_sync',
      'after_sort_run_close',
      'after_sort_merge_write',
      'after_sort_merge_sync',
      'after_sort_merge_close'
    ];
    for (const pointName of sortFaultPoints) {
      let injected = false;
      archive.fault = async point => {
        if (!injected && point === pointName) {
          injected = true;
          throw new Error('injected_' + pointName);
        }
      };
      await assert.rejects(() => archive.verify(), new RegExp('injected_' + pointName));
      assert.equal(injected, true, pointName + ' hook must be reached');
      assert.deepEqual((await archive.root.listAsync()).filter(name => name.startsWith('.verify-work-')), [],
        pointName + ' failure closes and removes the private workspace');
    }
    archive.fault = undefined;

    const cleanupRefs = [
      await fixtureSegment('cleanup-first-run.ndjson', fillerRows),
      await fixtureSegment('cleanup-second-run.ndjson', [
        { ...fillerRows[0], txId: 'cleanup-extra-1' },
        { ...fillerRows[1], txId: 'cleanup-extra-2' }
      ])
    ];
    await publishBytes(archive.root, 'manifest.json', Buffer.from(JSON.stringify({
      version: 3, generation: refs.length + 2, segments: cleanupRefs, baseSegmentCount: 0
    })), false);
    archive.fault = async point => {
      if (point === 'before_sort_workspace_cleanup') throw new Error('injected_sort_cleanup_failure');
    };
    await assert.rejects(() => archive.verify(), /verify_workspace_cleanup_failed/);
    assert.deepEqual((await archive.root.listAsync()).filter(name => name.startsWith('.verify-work-')), [],
      'cleanup-boundary failure still removes the private workspace');
    archive.fault = undefined;
    await publishBytes(archive.root, 'manifest.json', Buffer.from(JSON.stringify({
      version: 3, generation: refs.length + 1, segments: duplicateRefs, baseSegmentCount: 0
    })), false);

    await assert.rejects(() => archive.verify(), /duplicate_id/);
    assert.deepEqual((await archive.root.listAsync()).filter(name => name.startsWith('.verify-work-')), [],
      'duplicate rejection removes its private sort workspace');

    const conflict = { ...duplicateA, actorId: 'different-owner' };
    const conflictRefs = [
      await fixtureSegment('conflict-first-run.ndjson', [...fillerRows, duplicateA]),
      await fixtureSegment('conflict-second-run.ndjson', [conflict])
    ];
    await publishBytes(archive.root, 'manifest.json', Buffer.from(JSON.stringify({
      version: 3, generation: refs.length + 2, segments: conflictRefs, baseSegmentCount: 0
    })), false);
    await assert.rejects(() => archive.verify(), /duplicate_id_identity_conflict/);
    assert.deepEqual((await archive.root.listAsync()).filter(name => name.startsWith('.verify-work-')), [],
      'identity-conflict rejection removes its private sort workspace');

    // A malformed segment interrupts verification after workspace creation.
    const malformedBytes = Buffer.from('{"txId":\n');
    const malformedName = 'malformed-recovery.ndjson';
    const malformedFile = await archive.root.createExclusiveAsync(malformedName);
    await malformedFile.writeAsync(malformedBytes);
    await malformedFile.syncAsync();
    await malformedFile.closeAsync();
    const malformedRef = { file: malformedName, sha256: createHash('sha256').update(malformedBytes).digest('hex') };
    await publishBytes(archive.root, 'manifest.json', Buffer.from(JSON.stringify({
      version: 3, generation: refs.length + 3, segments: [malformedRef], baseSegmentCount: 0
    })), false);
    await assert.rejects(() => archive.verify(), /segment_invalid_json/);
    assert.deepEqual((await archive.root.listAsync()).filter(name => name.startsWith('.verify-work-')), [],
      'interrupted verification removes its private workspace');

    process.stdout.write('PASS: descriptor-backed external sort verifies 250001 unique receipts above the former in-memory ceiling\n');
  } finally {
    if (archive) await archive.close();
    fs.rmSync(rootPath, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
