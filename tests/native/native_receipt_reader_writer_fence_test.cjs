'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NativeReceiptArchive, publishBytes, withNativeReadLease, withNativeWriterLock } = require('../helpers/nativeReceiptArchive.cjs');

function startChild(mode, rootPath, addonPath) {
  const helperPath = require.resolve('../helpers/nativeReceiptArchive.cjs');
  const fenceName = mode === 'reader' ? 'withNativeReadLease' : 'withNativeWriterLock';
  const script = [
    "const native = require(process.env.NATIVE_DIRFD_ADDON);",
    "const helper = require(" + JSON.stringify(helperPath) + ");",
    "(async () => {",
    "const root = await native.openTrustedAsync(process.argv[1]);",
    "await helper." + fenceName + "(root, async () => { require('node:fs').writeSync(1, 'READY'); await new Promise(resolve => process.stdin.once('data', resolve)); });",
    "await root.closeAsync();",
    "})().catch(error => { console.error(error); process.exit(1); });"
  ].join("\n");
  const child = spawn(process.execPath, ['-e', script, rootPath], {
    env: { ...process.env, NATIVE_DIRFD_ADDON: addonPath },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk.toString(); });
  child.stderr.on('data', chunk => { stderr += chunk.toString(); });
  const ready = new Promise((resolve, reject) => {
    const check = () => { if (stdout.includes('READY')) resolve(); };
    child.stdout.on('data', check);
    child.once('error', reject);
    child.once('exit', code => { if (code !== 0) reject(new Error('fence_child_failed: ' + stderr)); });
  });
  return { child, ready };
}
function waitExit(child) {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('fence_child_exit_' + code)));
  });
}
async function main() {
  const addonPath = process.env.NATIVE_DIRFD_ADDON;
  if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled addon');
  const native = require(addonPath);
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-rw-fence-'));
  fs.chmodSync(rootPath, 0o700);
  let archive, child;
  try {
    archive = await NativeReceiptArchive.open(native, rootPath);
    await publishBytes(archive.root, 'manifest.json', Buffer.from(JSON.stringify({
      version: 2, generation: 0, segments: []
    })), true);

    // Deterministically pause a reader after its lease directory appears but
    // before owner.json is written. A concurrent writer must wait and rescan;
    // it must not fail with ENOENT or mistake the initializing reader for no reader.
    let announceLease, releaseLease;
    const leaseDirectoryReady = new Promise(resolve => { announceLease = resolve; });
    const leaseGate = new Promise(resolve => { releaseLease = resolve; });
    const initializingReader = withNativeReadLease(archive.root, async () => 'reader-finished', {
      afterLeaseDirectoryCreate: async () => {
        announceLease();
        await leaseGate;
      }
    });
    await leaseDirectoryReady;
    let initializingWriterFinished = false;
    const initializingWriter = withNativeWriterLock(archive.root, async () => {
      initializingWriterFinished = true;
      return 'writer-finished';
    }, { timeoutMs: 2000 });
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(initializingWriterFinished, false, 'writer waits while reader lease owner is initializing');
    releaseLease();
    assert.equal(await initializingReader, 'reader-finished');
    assert.equal(await initializingWriter, 'writer-finished');
    assert.equal(initializingWriterFinished, true);

    // Pause after the complete owner JSON has been written to a private staging
    // file but before sync/publish. The final owner.json name must remain absent,
    // and a concurrent writer must treat the lease as initializing and wait.
    let announceOwnerStage, releaseOwnerStage;
    const ownerStageReady = new Promise(resolve => { announceOwnerStage = resolve; });
    const ownerStageGate = new Promise(resolve => { releaseOwnerStage = resolve; });
    let stagedLeaseName;
    const stagedReader = withNativeReadLease(archive.root, async () => 'staged-reader-finished', {
      afterLeaseOwnerStagedWrite: async leaseName => {
        stagedLeaseName = leaseName;
        announceOwnerStage();
        await ownerStageGate;
      }
    });
    await ownerStageReady;
    assert.equal(fs.existsSync(path.join(rootPath, '.receipt-readers', stagedLeaseName, 'owner.json')), false,
      'owner.json final name is not visible while its complete JSON exists only in the staging file');
    assert.ok(fs.readdirSync(path.join(rootPath, '.receipt-readers', stagedLeaseName)).some(name => name.startsWith('.stage-')),
      'private staged owner record exists before atomic publication');
    let stagedWriterFinished = false;
    const stagedWriter = withNativeWriterLock(archive.root, async () => {
      stagedWriterFinished = true;
      return 'staged-writer-finished';
    }, { timeoutMs: 2000 });
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(stagedWriterFinished, false, 'writer waits while reader owner JSON is staged but not published');
    releaseOwnerStage();
    assert.equal(await stagedReader, 'staged-reader-finished');
    assert.equal(await stagedWriter, 'staged-writer-finished');
    assert.equal(stagedWriterFinished, true);

    child = startChild('reader', rootPath, addonPath);
    await child.ready;
    let writeFinished = false;
    const write = archive.append({
      txId: 'cross-process-reader-fence', actorId: 'owner', fingerprint: 'fence-fp',
      endpoint: '/api/offline/sync', method: 'POST', baseRevision: 0,
      committedAt: '2026-12-12T00:00:00.000Z', outcome: 'revision-1'
    }).then(value => { writeFinished = true; return value; });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(writeFinished, false, 'writer waits for remote reader lease');
    child.child.stdin.end('release');
    await waitExit(child.child);
    child = undefined;
    assert.equal(await write, 'committed');

    child = startChild('writer', rootPath, addonPath);
    await child.ready;
    let readFinished = false;
    const read = archive.verify().then(value => { readFinished = true; return value; });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(readFinished, false, 'reader waits for remote writer marker');
    child.child.stdin.end('release');
    await waitExit(child.child);
    child = undefined;
    assert.equal((await read).generation, 1);
    process.stdout.write('PASS: reader and writer leases fence both directions across independent OS processes\n');
  } finally {
    if (child) {
      try { child.child.kill('SIGKILL'); } catch {}
      try { await waitExit(child.child); } catch {}
    }
    if (archive) { try { await archive.close(); } catch {} }
    fs.rmSync(rootPath, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
