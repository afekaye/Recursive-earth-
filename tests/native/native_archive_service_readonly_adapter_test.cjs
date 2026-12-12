'use strict';

// Test-only read-only adapter gate. This exercises the existing bootstrap/verify
// boundary without adding production IPC operations or changing archive formats.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NativeReceiptArchive, publishBytes } = require('../helpers/nativeReceiptArchive.cjs');
const { prepareArchive } = require('../helpers/nativeArchiveService.cjs');

const addonPath = process.env.NATIVE_DIRFD_ADDON;
if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled native capability addon');
const native = require(addonPath);

async function readBytes(directory, name) {
  const file = await directory.openReadAsync(name);
  try {
    const chunks = [];
    for (;;) {
      const chunk = await file.readAsync(4096);
      if (!chunk.length) break;
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } finally { await file.closeAsync(); }
}

async function snapshot(root) {
  // Read leases intentionally create this coordination directory; it is not archive payload.
  const rootNames = (await root.listAsync()).filter(name => name !== '.receipt-readers').sort();
  const quarantine = await root.openChildAsync('quarantine');
  const journal = await root.openChildAsync('journal');
  const capabilityJournal = await root.openChildAsync('capability-journal');
  try {
    return {
      rootNames,
      manifest: await readBytes(root, 'manifest.json'),
      quarantineNames: (await quarantine.listAsync()).sort(),
      journalNames: (await journal.listAsync()).sort(),
      capabilityJournalNames: (await capabilityJournal.listAsync()).sort()
    };
  } finally {
    await quarantine.closeAsync();
    await journal.closeAsync();
    await capabilityJournal.closeAsync();
  }
}

async function close(resources) {
  for (const item of [resources?.capabilityJournal, resources?.journal, resources?.quarantine, resources?.archive?.root]) {
    try { await item?.closeAsync(); } catch {}
  }
}

async function main() {
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-archive-readonly-adapter-'));
  fs.chmodSync(rootPath, 0o700);
  const archive = await NativeReceiptArchive.open(native, rootPath);
  await publishBytes(archive.root, 'manifest.json',
    Buffer.from(JSON.stringify({ version: 2, generation: 0, segments: [] })), true);
  await archive.root.mkdirAsync('quarantine', 0o700);
  await archive.root.mkdirAsync('journal', 0o700);
  await archive.root.mkdirAsync('capability-journal', 0o700);
  await archive.root.syncAsync();
  await archive.root.closeAsync();

  try {
    const before = await native.openTrustedAsync(rootPath);
    const baseline = await snapshot(before);
    await before.closeAsync();

    const first = await prepareArchive({ native, rootPath });
    try {
      assert.equal(first.state.status, 'empty');
      assert.equal(first.readOnly, false);
      assert.equal(first.state.cleanupEnabled, false);
      const firstSnapshot = await snapshot(first.archive.root);
      assert.deepEqual(firstSnapshot.rootNames, baseline.rootNames, 'bootstrap changed archive root entries: baseline=' + JSON.stringify(baseline.rootNames) + ' observed=' + JSON.stringify(firstSnapshot.rootNames));
    } finally { await close(first); }

    // A second read-only bootstrap must return the same state and preserve the
    // exact manifest bytes and both evidence directories.
    const second = await prepareArchive({ native, rootPath });
    try {
      assert.equal(second.state.status, 'empty');
      assert.equal(second.readOnly, false);
      assert.equal(second.state.cleanupEnabled, false);
      assert.deepEqual(await snapshot(second.archive.root), baseline);
      const verified = await second.archive.verify();
      assert.equal(verified.generation, 0);
      assert.deepEqual(await snapshot(second.archive.root), baseline);
    } finally { await close(second); }

    process.stdout.write('PASS: isolated archive read-only bootstrap/verify adapter preserves manifest bytes, directory entries and quarantine/journal evidence across repeated reads; cleanup remains disabled.\\n');
  } finally {
    fs.rmSync(rootPath, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
