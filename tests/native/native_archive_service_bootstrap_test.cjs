'use strict';
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NativeReceiptArchive, publishBytes } = require('../helpers/nativeReceiptArchive.cjs');
const { quarantineCandidate } = require('../helpers/nativeArchiveQuarantineJournal.cjs');
const { prepareArchive } = require('../helpers/nativeArchiveService.cjs');

const CRASH = 86;
async function createFixture() {
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-archive-service-start-'));
  fs.chmodSync(rootPath, 0o700);
  const native = require(process.env.NATIVE_DIRFD_ADDON);
  const archive = await NativeReceiptArchive.open(native, rootPath);
  await publishBytes(archive.root, 'manifest.json',
    Buffer.from(JSON.stringify({ version: 2, generation: 0, segments: [] })), true);
  await archive.root.mkdirAsync('quarantine', 0o700);
  await archive.root.mkdirAsync('journal', 0o700);
  await publishBytes(archive.root, 'candidate.dat', Buffer.from('quarantine-restart-original'), true);
  await archive.root.closeAsync();
  return { rootPath, native };
}
async function crashAfterRename(rootPath) {
  const native = require(process.env.NATIVE_DIRFD_ADDON);
  const archive = await native.openTrustedAsync(rootPath);
  const quarantine = await archive.openChildAsync('quarantine');
  const journal = await archive.openChildAsync('journal');
  await quarantineCandidate({
    archive, quarantine, journal,
    sourceName: 'candidate.dat',
    quarantineName: 'candidate.dat',
    manifestGeneration: 0,
    fault: async point => { if (point === 'quarantine_renamed') process.exit(CRASH); }
  });
  process.exit(0);
}
async function close(resources) {
  for (const item of [resources?.capabilityJournal, resources?.journal, resources?.quarantine, resources?.archive?.root]) {
    try { await item?.closeAsync(); } catch {}
  }
}
async function main() {
  if (process.argv[2] === '--crash-child') {
    await crashAfterRename(process.argv[3]);
    return;
  }
  const fixture = await createFixture();
  try {
    const child = spawnSync(process.execPath, [__filename, '--crash-child', fixture.rootPath], {
      env: process.env, encoding: 'utf8', timeout: 10000
    });
    assert.equal(child.status, CRASH, child.stderr || 'child must exit after quarantine rename');
    const first = await prepareArchive({ native: fixture.native, rootPath: fixture.rootPath });
    try {
      assert.equal(first.state.status, 'moved');
      assert.equal(first.readOnly, false);
      assert.equal(first.state.cleanupEnabled, false);
    } finally { await close(first); }

    // A second process start must replay the completed journal without
    // repeating the move or changing the recorded state.
    const second = await prepareArchive({ native: fixture.native, rootPath: fixture.rootPath });
    try {
      assert.equal(second.state.status, 'moved');
      assert.equal(second.readOnly, false);
      const quarantine = await second.archive.root.openChildAsync('quarantine');
      const file = await quarantine.openReadAsync('candidate.dat');
      try {
        const bytes = await file.readAsync(4096);
        assert.equal(bytes.toString(), 'quarantine-restart-original');
      } finally { await file.closeAsync(); await quarantine.closeAsync(); }
    } finally { await close(second); }
    process.stdout.write('PASS: service bootstrap validates the archive, replays a crash-left quarantine INTENT, commits MOVED once, and is stable on repeated restart; cleanup remains disabled.\n');
  } finally {
    fs.rmSync(fixture.rootPath, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
