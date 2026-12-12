'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NativeReceiptArchive, publishBytes } = require('../helpers/nativeReceiptArchive.cjs');
const { quarantineManifestUnreferenced } = require('../helpers/nativeManifestBoundQuarantine.cjs');

const addonPath = process.env.NATIVE_DIRFD_ADDON;
if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled native capability addon');
const native = require(addonPath);

async function writeFile(directory, name, bytes) {
  const file = await directory.createExclusiveAsync(name, 0o600);
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const count = await file.writeAsync(bytes.subarray(offset));
      if (!count) throw new Error('fixture_write_no_progress');
      offset += count;
    }
    await file.syncAsync();
  } finally { await file.closeAsync(); }
  await directory.syncAsync();
}
async function readFile(directory, name) {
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
async function fixture() {
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-manifest-quarantine-'));
  fs.chmodSync(rootPath, 0o700);
  const initial = await native.openTrustedAsync(rootPath);
  await initial.mkdirAsync('quarantine', 0o700);
  await initial.mkdirAsync('journal', 0o700);
  await initial.syncAsync();
  await initial.closeAsync();

  const archive = await NativeReceiptArchive.open(native, rootPath);
  const quarantine = await archive.root.openChildAsync('quarantine');
  const journal = await archive.root.openChildAsync('journal');
  const receipt = {
    txId: 'manifest-quarantine-fixture-0001',
    actorId: 'owner-fixture',
    fingerprint: 'fixture-fingerprint',
    endpoint: '/fixture/append',
    method: 'POST',
    baseRevision: 1,
    committedAt: new Date('2026-01-01T00:00:00.000Z').toISOString(),
    outcome: 'committed'
  };
  await publishBytes(archive.root, 'manifest.json', Buffer.from(JSON.stringify({ version: 2, generation: 0, segments: [] })), true);
  await archive.append(receipt);
  return { rootPath, archive, quarantine, journal };
}
async function closeFixture(f) {
  for (const capability of [f.journal, f.quarantine]) {
    try { await capability.closeAsync(); } catch {}
  }
  try { await f.archive.close(); } catch {}
}

async function run() {
  // A manifest-referenced segment is never eligible, even with a valid name.
  {
    const f = await fixture();
    try {
      const manifest = await f.archive.loadManifest();
      const referenced = manifest.segments[0].file;
      await assert.rejects(
        quarantineManifestUnreferenced({
          archive: f.archive, quarantine: f.quarantine, journal: f.journal,
          sourceName: referenced, quarantineName: 'referenced-object'
        }),
        /manifest_quarantine_referenced_object_rejected/
      );
      assert.ok((await f.archive.root.listAsync()).includes(referenced));
      assert.deepEqual(await f.quarantine.listAsync(), []);
      assert.deepEqual(await f.journal.listAsync(), []);
    } finally { await closeFixture(f); fs.rmSync(f.rootPath, { recursive: true, force: true }); }
  }

  // An unreferenced segment is moved only after manifest verification and
  // durable intent publication; its bytes remain intact in quarantine.
  {
    const f = await fixture();
    const bytes = Buffer.from('unreferenced-compaction-segment-fixture');
    try {
      await writeFile(f.archive.root, 'compact-orphan-0001.ndjson', bytes);
      const result = await quarantineManifestUnreferenced({
        archive: f.archive, quarantine: f.quarantine, journal: f.journal,
        sourceName: 'compact-orphan-0001.ndjson', quarantineName: 'compact-orphan-0001'
      });
      assert.equal(result.status, 'moved');
      assert.equal(result.cleanupEnabled, false);
      assert.ok(!(await f.archive.root.listAsync()).includes('compact-orphan-0001.ndjson'));
      assert.deepEqual(await readFile(f.quarantine, 'compact-orphan-0001'), bytes);
      assert.deepEqual((await f.journal.listAsync()).sort(), ['qj-000000000001.rec', 'qj-000000000002.rec']);
    } finally { await closeFixture(f); fs.rmSync(f.rootPath, { recursive: true, force: true }); }
  }

  // A failure before the move leaves the source intact and journal replay
  // remains fail-closed; this is a process-local injected boundary, not power loss.
  {
    const f = await fixture();
    const bytes = Buffer.from('orphan-preserved-on-injected-failure');
    try {
      await writeFile(f.archive.root, 'segment-orphan-0002.ndjson', bytes);
      await assert.rejects(
        quarantineManifestUnreferenced({
          archive: f.archive, quarantine: f.quarantine, journal: f.journal,
          sourceName: 'segment-orphan-0002.ndjson', quarantineName: 'segment-orphan-0002',
          fault: async point => { if (point === 'before_quarantine_rename') throw new Error('injected_before_move'); }
        }),
        /injected_before_move/
      );
      assert.deepEqual(await readFile(f.archive.root, 'segment-orphan-0002.ndjson'), bytes);
      assert.deepEqual(await f.quarantine.listAsync(), []);
      assert.ok((await f.journal.listAsync()).includes('qj-000000000001.rec'));
    } finally { await closeFixture(f); fs.rmSync(f.rootPath, { recursive: true, force: true }); }
  }
}

run().catch(error => { process.stderr.write(String(error.stack || error) + '\\n'); process.exitCode = 1; });
