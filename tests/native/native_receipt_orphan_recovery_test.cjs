'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NativeReceiptArchive, publishBytes } = require('../helpers/nativeReceiptArchive.cjs');
const { inspectOrphanArtifacts } = require('../helpers/nativeReceiptOrphanRecovery.cjs');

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
      'verify-run-abandoned.tmp',
      'unrelated-notes.txt'
    ];
    for (const name of files) {
      if (name.startsWith('.stage-')) {
        const file = await archive.root.createExclusiveAsync(name);
        try {
          const bytes = Buffer.from('fixture\\n');
          const written = await file.writeAsync(bytes);
          assert.equal(written, bytes.length);
          await file.syncAsync();
        } finally { await file.closeAsync(); }
      } else {
        await publishBytes(archive.root, name, Buffer.from('fixture\\n'), true);
      }
    }
    const manifest = {
      version: 3,
      generation: 1,
      segments: [{ file: files[0], sha256: '0'.repeat(64) }],
      baseSegmentCount: 0
    };
    const report = await inspectOrphanArtifacts(archive.root, manifest);
    assert.equal(report.generation, 1);
    assert.equal(report.referencedCount, 1);
    assert.equal(report.unreferencedCount, 5);
    assert.equal(report.destructiveActionsTaken, false);
    assert.equal(report.artifacts.find(item => item.name === files[0]).status, 'manifest-referenced');
    for (const name of files.slice(1, 6)) {
      assert.equal(report.artifacts.find(item => item.name === name).status, 'unreferenced-candidate');
    }
    const after = await archive.root.listAsync();
    for (const name of files) assert.ok(after.includes(name), name + ' must be retained');
    assert.ok(!report.artifacts.some(item => item.name === files[6]), 'unrelated files are not archive candidates');
    process.stdout.write('PASS: orphan inventory classifies manifest authority and retains every candidate without deletion\n');
  } finally {
    if (archive) await archive.close();
    fs.rmSync(rootPath, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
