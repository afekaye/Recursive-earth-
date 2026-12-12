'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { NativeReceiptArchive, publishBytes } = require('../helpers/nativeReceiptArchive.cjs');

async function main() {
  const addonPath = process.env.NATIVE_DIRFD_ADDON;
  if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled addon');
  const native = require(addonPath);
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-orphan-inventory-'));
  fs.chmodSync(rootPath, 0o700);
  let archive;
  try {
    archive = await NativeReceiptArchive.open(native, rootPath);
    const files = [
      'segment-00000001-committed.ndjson',
      'segment-00000002-orphan.ndjson',
      'backup-opaque-00000001.ndjson',
      'compact-00000002-opaque-00000000.ndjson',
      '.stage-abandoned.tmp',
      'verify-run-abandoned.tmp', '.verify-work-12345678-1234-4234-8234-123456789abc',
      'unrelated-notes.txt'
    ];
    const receipt = {
      txId: 'orphan-inventory-committed', actorId: 'owner-1', fingerprint: 'fp-1',
      endpoint: '/api/offline/sync', method: 'POST', baseRevision: 0,
      committedAt: '2026-12-12T00:00:00.000Z', outcome: 'revision-1'
    };
    const committedBytes = Buffer.from(JSON.stringify(receipt) + '\n');
    await publishBytes(archive.root, files[0], committedBytes, true);
    for (const name of files.slice(1)) {
      if (name.startsWith('.verify-work-')) {
        await archive.root.mkdirAsync(name, 0o700);
      } else if (name.startsWith('.stage-')) {
        const file = await archive.root.createExclusiveAsync(name);
        try {
          const bytes = Buffer.from('fixture\n');
          const written = await file.writeAsync(bytes);
          assert.equal(written, bytes.length);
          await file.syncAsync();
        } finally { await file.closeAsync(); }
      } else {
        await publishBytes(archive.root, name, Buffer.from('fixture\n'), true);
      }
    }
    const manifest = {
      version: 3,
      generation: 1,
      segments: [{ file: files[0], sha256: require('node:crypto').createHash('sha256').update(committedBytes).digest('hex') }],
      baseSegmentCount: 0
    };
    const sentinelPath = path.join(rootPath, 'outside-sentinel.txt');
    fs.writeFileSync(sentinelPath, 'must-not-be-touched');
    const racedCandidate = 'segment-raced-replacement.ndjson';
    fs.writeFileSync(path.join(rootPath, racedCandidate), 'original candidate');
    await publishBytes(archive.root, 'manifest.json', Buffer.from(JSON.stringify(manifest)), false);
    // Abruptly terminate a separate process after staging-file sync but before publish.
    const crashStageName = '.stage-crash-before-publish.tmp';
    const crashed = spawnSync(process.execPath, [__filename, '--crash-stage-child', rootPath, crashStageName], {
      env: process.env, encoding: 'utf8', timeout: 10000
    });
    assert.equal(crashed.status, 73, crashed.stderr || 'staging child should exit at the simulated crash point');
    const crashSegmentName = 'segment-crash-before-manifest.ndjson';
    const crashedSegment = spawnSync(process.execPath, [__filename, '--crash-segment-child', rootPath, crashSegmentName], {
      env: process.env, encoding: 'utf8', timeout: 10000
    });
    assert.equal(crashedSegment.status, 74, crashedSegment.stderr || 'segment child should exit after publish but before manifest commit');
    files.push(crashStageName, crashSegmentName);
    const report = await archive.inspectOrphans();
    assert.equal(report.generation, 1);
    assert.equal(report.referencedCount, 1);
    assert.equal(report.unreferencedCount, 9);
    assert.equal(report.destructiveActionsTaken, false);
    assert.equal(report.artifacts.find(item => item.name === files[0]).status, 'manifest-referenced');
    assert.equal(report.artifacts.find(item => item.name === crashStageName).status, 'unreferenced-candidate');
    assert.equal(report.artifacts.find(item => item.name === crashSegmentName).status, 'unreferenced-candidate');
    for (const name of files.slice(1, 7)) {
      assert.equal(report.artifacts.find(item => item.name === name).status, 'unreferenced-candidate');
    }
    const after = await archive.root.listAsync();
    for (const name of files) assert.ok(after.includes(name), name + ' must be retained');
    assert.ok(!report.artifacts.some(item => item.name === files[7]), 'unrelated files are not archive candidates');
    assert.ok(!after.includes('.receipt-writer.lock'), 'inventory releases the native writer lock');
    // Inject failures at every read-only inventory boundary. Candidate artifacts
    // must remain untouched and the native writer lock must always be released.
    const nativeRoot = archive.root;
    archive.root = new Proxy(nativeRoot, {
      get(target, property) {
        if (property === 'unlinkAsync') return async name => {
          if (files.includes(name)) throw new Error('candidate_unlink_forbidden');
          return target.unlinkAsync(name);
        };
        if (property === 'rmdirAsync') return async name => {
          if (files.includes(name)) throw new Error('candidate_rmdir_forbidden');
          return target.rmdirAsync(name);
        };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      }
    });
    const faultPoints = [
      'before_orphan_inventory_verify',
      'after_orphan_inventory_verify',
      'before_orphan_inventory_list',
      'after_orphan_inventory_list',
      'before_orphan_inventory_manifest_recheck',
      'after_orphan_inventory_manifest_recheck'
    ];
    for (const point of faultPoints) {
      archive.fault = async current => { if (current === point) throw new Error('injected:' + point); };
      await assert.rejects(() => archive.inspectOrphans(), new RegExp('injected:' + point));
      const retained = await archive.root.listAsync();
      for (const name of files) assert.ok(retained.includes(name), point + ' must retain ' + name);
      assert.ok(!retained.includes('.receipt-writer.lock'), point + ' must release writer lock');
    }
    // Replace a candidate name with a symlink after enumeration but before the
    // inventory returns. The report is diagnostic only: no symlink target is followed
    // and no name is unlinked based on the stale listing.
    archive.fault = async point => {
      if (point === 'after_orphan_inventory_list') {
        fs.renameSync(path.join(rootPath, racedCandidate), path.join(rootPath, racedCandidate + '.saved'));
        fs.symlinkSync(sentinelPath, path.join(rootPath, racedCandidate));
      }
    };
    const racedReport = await archive.inspectOrphans();
    assert.equal(racedReport.artifacts.find(item => item.name === racedCandidate).status, 'unreferenced-candidate');
    assert.ok(fs.lstatSync(path.join(rootPath, racedCandidate)).isSymbolicLink());
    assert.equal(fs.readFileSync(sentinelPath, 'utf8'), 'must-not-be-touched');
    assert.equal(fs.readFileSync(path.join(rootPath, racedCandidate + '.saved'), 'utf8'), 'original candidate');

    archive.fault = undefined;
    archive.root = nativeRoot;
    process.stdout.write('PASS: locked orphan inventory remains read-only under injected verify/list/recheck failures; all candidates retained and lock released\\n');
  } finally {
    if (archive) await archive.close();
    fs.rmSync(rootPath, { recursive: true, force: true });
  }
}
if (process.argv[2] === '--crash-stage-child' || process.argv[2] === '--crash-segment-child') {
  (async () => {
    const native = require(process.env.NATIVE_DIRFD_ADDON);
    const directory = await native.openTrustedAsync(process.argv[3]);
    const isSegmentCrash = process.argv[2] === '--crash-segment-child';
    const stageName = isSegmentCrash ? '.stage-crash-segment.tmp' : process.argv[4];
    const file = await directory.createExclusiveAsync(stageName);
    const bytes = Buffer.from('durable but unpublished staging payload\\n');
    const written = await file.writeAsync(bytes);
    assert.equal(written, bytes.length);
    await file.syncAsync();
    await file.closeAsync();
    if (isSegmentCrash) await directory.publishAsync(stageName, process.argv[4], true);
    await directory.syncAsync();
    // Exit without publishing the manifest or cleaning up an uncommitted artifact.
    process.exit(isSegmentCrash ? 74 : 73);
  })().catch(error => { console.error(error); process.exitCode = 1; });
} else {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}