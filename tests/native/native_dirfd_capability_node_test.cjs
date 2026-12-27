'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

async function main() {

const addonPath = process.env.NATIVE_DIRFD_ADDON;
if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled addon');
const native = require(addonPath);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-addon-'));
const archive = path.join(root, 'archive');
const displaced = path.join(root, 'displaced');
const attacker = path.join(root, 'attacker');
fs.mkdirSync(archive, { mode: 0o700 });
fs.mkdirSync(attacker, { mode: 0o700 });

let dir;
try {
  dir = native.openTrusted(archive);
  assert.equal(typeof dir.assertPrivate, 'function');
  dir.assertPrivate();
  dir.mkdir('nested');
  const staged = dir.createExclusive('state.tmp');
  assert.equal(staged.write(Buffer.from('native descriptor capability')), 28);
  staged.sync();
  staged.close();
  dir.publish('state.tmp', 'state.dat', true);

  const read = dir.openRead('state.dat');
  assert.equal(read.read(128).toString(), 'native descriptor capability');
  read.close();

  assert.deepEqual(dir.list().sort(), ['nested', 'state.dat']);
  assert.throws(() => dir.openChild('nested' + String.fromCharCode(0) + 'suffix'), { code: 'EINVAL' });
  // Linux permits arbitrary filename bytes; the Node-API bridge must not silently
  // replace invalid UTF-8 and then open a different byte sequence.
  const invalidUtf8Path = Buffer.concat([Buffer.from(path.join(archive, 'invalid-utf8-')), Buffer.from([0xff])]);
  fs.writeFileSync(invalidUtf8Path, 'invalid-name');
  assert.throws(() => dir.listEntries(), { code: 'NATIVE_FS_ERROR' });
  fs.unlinkSync(invalidUtf8Path);

  // Persistent lock inode: flock serializes independent opens and release never unlinks the file.
  const lockPath = path.join(archive, 'journal.lock');
  const lockOne = dir.openLock('journal.lock');
  assert.equal(fs.statSync(lockPath).isFile(), true);
  assert.throws(() => dir.openLock('journal.lock'), { code: 'EBUSY' });
  lockOne.close();
  const lockTwo = dir.openLock('journal.lock');
  lockTwo.close();
  assert.equal(fs.statSync(lockPath).isFile(), true, 'lock inode remains present after release');

  // Pinned deletion must fail closed when the parent namespace lock is absent.
  const unlockedParent = native.openTrusted(archive);
  const unlockedPinned = unlockedParent.openRead('state.dat');
  assert.throws(() => unlockedParent.unlinkPinned('state.dat', unlockedPinned), { code: 'ENOLCK' },
    'pinned deletion must refuse to run without the namespace flock');
  unlockedPinned.close();
  unlockedParent.close();

  // Pinned deletion is available only under the private directory's cross-process lock.
  dir.lockExclusive();
  try {
    const absentPinned = dir.openRead('state.dat');
    assert.equal(dir.unlinkPinned('absent-entry', absentPinned), 'absent');
    absentPinned.close();
    const pinnedDeletePath = path.join(archive, 'pinned-delete.txt');
    const pinnedDelete = dir.createExclusive('pinned-delete.txt');
    pinnedDelete.write(Buffer.from('pinned payload'));
    pinnedDelete.sync();
    pinnedDelete.close();
    const pinnedDeleteRead = dir.openRead('pinned-delete.txt');
    assert.equal(dir.unlinkPinned('pinned-delete.txt', pinnedDeleteRead), 'removed');
    pinnedDeleteRead.close();
    assert.equal(fs.existsSync(pinnedDeletePath), false, 'pinned unlink removes the exact opened inode');

    // Caller-named tombstones survive the move operation and can be reconciled
    // in a later process; the native primitive never auto-unlinks them.
    const journaledSource = dir.createExclusive('journaled-delete.txt');
    journaledSource.write(Buffer.from('durable tombstone payload'));
    journaledSource.sync();
    journaledSource.close();
    const journaledPinned = dir.openRead('journaled-delete.txt');
    const journaledTombstone = '.re-tombstone-test-' + require('node:crypto').randomUUID();
    assert.equal(
      dir.movePinnedToTombstone('journaled-delete.txt', journaledTombstone, journaledPinned),
      'moved'
    );
    journaledPinned.close();
    assert.equal(fs.existsSync(path.join(archive, 'journaled-delete.txt')), false);
    assert.equal(fs.readFileSync(path.join(archive, journaledTombstone), 'utf8'), 'durable tombstone payload');
    const tombstonePinned = dir.openRead(journaledTombstone);
    assert.equal(dir.unlinkPinnedTombstone(journaledTombstone, tombstonePinned), 'removed');
    tombstonePinned.close();
    assert.equal(fs.existsSync(path.join(archive, journaledTombstone)), false);

    const replacedPath = path.join(archive, 'pinned-replaced.txt');
    const savedOriginalPath = path.join(archive, 'pinned-replaced-original.txt');
    const original = dir.createExclusive('pinned-replaced.txt');
    original.write(Buffer.from('original inode'));
    original.sync();
    original.close();
    const originalPinned = dir.openRead('pinned-replaced.txt');
    fs.renameSync(replacedPath, savedOriginalPath);
    fs.writeFileSync(replacedPath, 'replacement inode', { mode: 0o600 });
    assert.equal(dir.unlinkPinned('pinned-replaced.txt', originalPinned), 'stale',
      'a replacement basename must never be unlinked as the pinned object');
    assert.equal(fs.readFileSync(replacedPath, 'utf8'), 'replacement inode');
    assert.equal(fs.readFileSync(savedOriginalPath, 'utf8'), 'original inode');
    originalPinned.close();
    fs.unlinkSync(replacedPath);
    fs.unlinkSync(savedOriginalPath);

    dir.mkdir('pinned-rmdir');
    const pinnedDirectory = dir.openChild('pinned-rmdir');
    assert.equal(dir.rmdirPinned('pinned-rmdir', pinnedDirectory), 'removed');
    pinnedDirectory.close();
    assert.equal(fs.existsSync(path.join(archive, 'pinned-rmdir')), false,
      'pinned rmdir removes the exact opened empty directory');

    dir.mkdir('pinned-rmdir-nonempty');
    fs.writeFileSync(path.join(archive, 'pinned-rmdir-nonempty', 'keep.txt'), 'keep');
    const nonemptyDirectory = dir.openChild('pinned-rmdir-nonempty');
    assert.equal(dir.rmdirPinned('pinned-rmdir-nonempty', nonemptyDirectory), 'stale');
    nonemptyDirectory.close();
    assert.equal(fs.readFileSync(path.join(archive, 'pinned-rmdir-nonempty', 'keep.txt'), 'utf8'), 'keep',
      'nonempty directory must be restored and preserved');
    fs.unlinkSync(path.join(archive, 'pinned-rmdir-nonempty', 'keep.txt'));
    fs.rmdirSync(path.join(archive, 'pinned-rmdir-nonempty'));
  } finally {
    dir.unlock();
  }

  const initialEntries = dir.listEntries();
  const nestedMetadata = initialEntries.find(entry => entry.name === 'nested');
  assert.equal(nestedMetadata.identityVersion, 3, 'native identity ABI v3 is emitted');
  for (const key of ['dev64', 'ino64', 'size64', 'mtimeSec64', 'ctimeSec64']) {
    assert.equal(typeof nestedMetadata[key], 'bigint', key + ' must cross Node-API as BigInt');
  }
  assert.equal(nestedMetadata.dev64, BigInt(nestedMetadata.dev));
  assert.equal(nestedMetadata.ino64, BigInt(nestedMetadata.ino));
  assert.equal(nestedMetadata.size64, BigInt(nestedMetadata.size));
  assert.equal(nestedMetadata.type, 'directory');

  const mountIdentity = dir.getMountIdentity();
  assert.equal(mountIdentity.identityAbiVersion, 4, 'participant mount identity ABI v4 is emitted');
  assert.equal(mountIdentity.mntIdUniqueValid, true, 'unique mount ID validity is explicit');
  assert.equal(typeof mountIdentity.mntIdUnique, 'bigint', '64-bit unique mount ID crosses Node-API as BigInt');
  assert.deepEqual(dir.getMountIdentity(), mountIdentity, 'repeated descriptor queries preserve the unique mount identity');
  const nestedMountDirectory = dir.openChild('nested');
  assert.equal(nestedMountDirectory.getMountIdentity().mntIdUnique, mountIdentity.mntIdUnique,
    'ordinary child directories on the same mount share the same unique mount ID');
  nestedMountDirectory.close();

  const directoryIdentity = dir.getDirectoryIdentity();
  assert.equal(directoryIdentity.identityAbiVersion, 5, 'descriptor-bound directory identity ABI v5 is emitted');
  assert.equal(directoryIdentity.identityValid, true, 'directory identity validity is explicit');
  assert.equal(typeof directoryIdentity.dev64, 'bigint', '64-bit device identity crosses Node-API as BigInt');
  assert.equal(typeof directoryIdentity.ino64, 'bigint', '64-bit inode identity crosses Node-API as BigInt');
  assert.equal((directoryIdentity.mode & 0o170000), 0o040000, 'identity is for a directory descriptor');
  assert.deepEqual(dir.getDirectoryIdentity(), directoryIdentity,
    'repeated fstat identity reads remain stable on the same retained descriptor');



  // Archive-only component API accepts valid Unicode while the original receipt
  // capability retains its unchanged ASCII allowlist.
  fs.mkdirSync(path.join(archive, 'café'), { mode: 0o700 });
  fs.writeFileSync(path.join(archive, 'résumé.txt'), 'unicode archive payload');
  const unicodeDirMetadata = dir.listEntries().find(entry => entry.name === 'café');
  const unicodeFileMetadata = dir.listEntries().find(entry => entry.name === 'résumé.txt');
  assert.ok(unicodeDirMetadata && unicodeFileMetadata);
  assert.throws(() => dir.openChild('café'), { code: 'EINVAL' });
  const unicodeChild = dir.openChildArchive('café', unicodeDirMetadata);
  dir.assertChildArchiveIdentity('café', unicodeChild);
  unicodeChild.close();
  const unicodeRead = dir.openReadArchive('résumé.txt', unicodeFileMetadata);
  assert.equal(unicodeRead.read(128).toString(), 'unicode archive payload');
  dir.assertArchiveEntryIdentity('résumé.txt', unicodeRead);
  unicodeRead.close();
  fs.rmdirSync(path.join(archive, 'café'));
  fs.unlinkSync(path.join(archive, 'résumé.txt'));

  // Archive enumeration rejects C0/C1 controls, backslash and colon components.
  for (const invalidName of ['control-\\u0001.txt', 'control-\\u007f.txt', 'control-\\u0085.txt', 'back\\\\slash.txt', 'drive:name.txt']) {
    const invalidPath = path.join(archive, invalidName);
    fs.writeFileSync(invalidPath, 'invalid archive component');
    assert.throws(() => dir.listEntries(), error => ['NATIVE_FS_ERROR', 'EINVAL'].includes(error.code), 'invalid archive component must fail closed');
    fs.unlinkSync(invalidPath);
  }
  const pinnedNested = dir.openChild('nested');
  pinnedNested.assertIdentity(nestedMetadata);
  dir.assertChildIdentity('nested', pinnedNested);
  pinnedNested.close();

  // Deterministic directory replacement after metadata enumeration must fail closed.
  dir.mkdir('enumeration-race');
  const directorySnapshot = dir.listEntries().find(entry => entry.name === 'enumeration-race');
  assert.ok(directorySnapshot && directorySnapshot.type === 'directory');
  const staleDirectoryTimestamp = {
    ...directorySnapshot,
    ctimeNsec: (directorySnapshot.ctimeNsec + 1) % 1_000_000_000
  };
  assert.equal(staleDirectoryTimestamp.ctimeMs, directorySnapshot.ctimeMs,
    'nanosecond collision fixture must preserve the legacy millisecond projection');
  const exactDirectory = dir.openChild('enumeration-race');
  assert.throws(() => exactDirectory.assertIdentity({
    ...directorySnapshot,
    ino64: directorySnapshot.ino64 + (1n << 53n)
  }), { code: 'ESTALE' }, 'BigInt identity comparisons must preserve values above Number.MAX_SAFE_INTEGER');
  const missingExactIdentity = { ...directorySnapshot };
  delete missingExactIdentity.ino64;
  assert.throws(() => exactDirectory.assertIdentity(missingExactIdentity), { code: 'EINVAL' },
    'destructive identity assertion must reject metadata without exact BigInt identity');
  assert.throws(() => exactDirectory.assertIdentity(staleDirectoryTimestamp), { code: 'ESTALE' },
    'generic directory identity must reject distinct nanoseconds hidden by the same millisecond projection');
  const legacyDirectoryIdentity = { ...directorySnapshot };
  delete legacyDirectoryIdentity.identityVersion;
  assert.throws(() => exactDirectory.assertIdentity(legacyDirectoryIdentity), { code: 'EINVAL' },
    'destructive identity assertions must reject unversioned legacy millisecond metadata');
  exactDirectory.close();
  assert.throws(
    () => dir.openChildArchive('enumeration-race', staleDirectoryTimestamp),
    { code: 'ESTALE' },
    'archive directory open must compare exact nanoseconds, not rounded millisecond timestamps'
  );
  fs.renameSync(path.join(archive, 'enumeration-race'), path.join(archive, 'enumeration-race-original'));
  fs.mkdirSync(path.join(archive, 'enumeration-race'), { mode: 0o700 });
  assert.throws(() => dir.openChildArchive('enumeration-race', directorySnapshot), { code: 'ESTALE' },
    'archive child open must atomically reject a replaced directory entry');
  const substitutedDirectory = dir.openChild('enumeration-race');
  assert.throws(() => substitutedDirectory.assertIdentity(directorySnapshot), { code: 'ESTALE' });
  substitutedDirectory.close();
  fs.rmSync(path.join(archive, 'enumeration-race'), { recursive: true, force: true });
  fs.rmSync(path.join(archive, 'enumeration-race-original'), { recursive: true, force: true });

  // Deterministic file replacement after metadata enumeration must fail identity verification.
  fs.writeFileSync(path.join(archive, 'enumeration-file.txt'), 'original');
  const fileSnapshot = dir.listEntries().find(entry => entry.name === 'enumeration-file.txt');
  assert.ok(fileSnapshot && fileSnapshot.type === 'file');
  const staleFileTimestamp = {
    ...fileSnapshot,
    mtimeNsec: (fileSnapshot.mtimeNsec + 1) % 1_000_000_000
  };
  assert.equal(staleFileTimestamp.mtimeMs, fileSnapshot.mtimeMs,
    'nanosecond collision fixture must preserve the legacy millisecond projection');
  const exactFile = dir.openRead('enumeration-file.txt');
  assert.throws(() => exactFile.assertIdentity(staleFileTimestamp), { code: 'ESTALE' },
    'generic file identity must reject distinct nanoseconds hidden by the same millisecond projection');
  exactFile.close();
  assert.throws(
    () => dir.openReadArchive('enumeration-file.txt', staleFileTimestamp),
    { code: 'ESTALE' },
    'archive file open must compare exact nanoseconds, not rounded millisecond timestamps'
  );
  fs.renameSync(path.join(archive, 'enumeration-file.txt'), path.join(archive, 'enumeration-file-original.txt'));
  fs.writeFileSync(path.join(archive, 'enumeration-file.txt'), 'replacement');
  assert.throws(() => dir.openReadArchive('enumeration-file.txt', fileSnapshot), { code: 'ESTALE' },
    'archive read open must atomically reject a replaced file entry');
  const substitutedFile = dir.openRead('enumeration-file.txt');
  assert.throws(() => substitutedFile.assertIdentity(fileSnapshot), { code: 'ESTALE' });
  substitutedFile.close();
  fs.unlinkSync(path.join(archive, 'enumeration-file.txt'));
  fs.renameSync(path.join(archive, 'enumeration-file-original.txt'), path.join(archive, 'enumeration-file.txt'));
  dir.unlink('enumeration-file.txt');

  // A symlink substituted after enumeration is rejected by openat2 RESOLVE_NO_SYMLINKS.
  dir.mkdir('enumeration-link');
  const linkSnapshot = dir.listEntries().find(entry => entry.name === 'enumeration-link');
  assert.ok(linkSnapshot && linkSnapshot.type === 'directory');
  fs.renameSync(path.join(archive, 'enumeration-link'), path.join(archive, 'enumeration-link-original'));
  fs.symlinkSync(attacker, path.join(archive, 'enumeration-link'));
  assert.throws(() => dir.openChild('enumeration-link'), error => ['ELOOP', 'EXDEV'].includes(error.code));
  fs.unlinkSync(path.join(archive, 'enumeration-link'));
  fs.renameSync(path.join(archive, 'enumeration-link-original'), path.join(archive, 'enumeration-link'));
  dir.rmdir('enumeration-link');

  assert.throws(() => dir.openChild('../attacker'), { code: 'EINVAL' });
  fs.symlinkSync('/etc/passwd', path.join(archive, 'link'));
  assert.throws(() => dir.openRead('link'), error => ['ELOOP', 'EXDEV'].includes(error.code));

  fs.renameSync(archive, displaced);
  fs.symlinkSync(attacker, archive);
  assert.deepEqual(dir.getDirectoryIdentity(), directoryIdentity,
    'retained directory identity remains bound to the opened descriptor after pathname substitution');

  const after = dir.createExclusive('after-substitution.tmp');
  after.close();
  dir.unlink('after-substitution.tmp');
  dir.unlink('link');
  dir.unlink('state.dat');
  dir.sync();

  const asyncFile = dir.createExclusive('async.dat');
  const asyncPayload = Buffer.from('asynchronous descriptor operation');
  assert.equal(await asyncFile.writeAsync(asyncPayload), asyncPayload.length);
  await asyncFile.syncAsync();
  await asyncFile.close();
  const asyncRead = dir.openRead('async.dat');
  assert.equal((await asyncRead.readAsync(128)).toString(), asyncPayload.toString());
  await asyncRead.close();
  await dir.syncAsync();

  /* Every archive-facing directory operation also has a nonblocking variant. */
  const asyncRoot = await native.openTrustedAsync(displaced);
  asyncRoot.assertPrivate();
  const sharedDir = path.join(root, 'shared-permissions');
  fs.mkdirSync(sharedDir, { mode: 0o755 });
  fs.chmodSync(sharedDir, 0o755);
  const sharedCapability = await native.openTrustedAsync(sharedDir);
  assert.throws(() => sharedCapability.assertPrivate(), { code: 'EPERM' });
  await sharedCapability.closeAsync();
  await asyncRoot.mkdirAsync('async-child');
  const asyncChild = await asyncRoot.openChildAsync('async-child');
  const asyncStage = await asyncChild.createExclusiveAsync('staged.tmp');
  const asyncStageBytes = Buffer.from('fully asynchronous directory API');
  assert.equal(await asyncStage.writeAsync(asyncStageBytes), asyncStageBytes.length);
  await asyncStage.syncAsync();
  await asyncStage.closeAsync();
  await asyncChild.publishAsync('staged.tmp', 'published.dat', true);
  assert.ok((await asyncChild.listAsync()).includes('published.dat'));
  const asyncChildRead = await asyncChild.openReadAsync('published.dat');
  assert.equal((await asyncChildRead.readAsync(128)).toString(), asyncStageBytes.toString());
  await asyncChildRead.closeAsync();
  // Positional reads are repeatable and stay bound to the opened inode.
  const pinnedRead = await asyncChild.openReadAsync('published.dat');
  await asyncChild.assertEntryIdentity('published.dat', pinnedRead);
  assert.deepEqual(await pinnedRead.readAtAsync(0, 128), asyncStageBytes);
  assert.deepEqual(await pinnedRead.readAtAsync(0, 128), asyncStageBytes);
  const publishedPath = path.join(displaced, 'async-child', 'published.dat');
  const displacedPath = path.join(displaced, 'async-child', 'published-original.dat');
  fs.renameSync(publishedPath, displacedPath);
  fs.writeFileSync(publishedPath, 'replacement inode');
  assert.throws(() => asyncChild.assertEntryIdentity('published.dat', pinnedRead), { code: 'ESTALE' });
  assert.deepEqual(await pinnedRead.readAtAsync(0, 128), asyncStageBytes,
    'pinned descriptor still reads original bytes after pathname replacement');
  fs.unlinkSync(publishedPath);
  fs.renameSync(displacedPath, publishedPath);
  await asyncChild.assertEntryIdentity('published.dat', pinnedRead);
  await pinnedRead.closeAsync();
  // Take a fresh metadata snapshot after the intentional rename/restore race.
  // Renames legitimately change ctime, so isolate the in-place mutation test.
  const mutationRead = await asyncChild.openReadAsync('published.dat');
  assert.equal(typeof mutationRead.assertUnchanged, 'function');
  mutationRead.assertUnchanged();
  const mutateFd = fs.openSync(publishedPath, 'r+');
  try {
    const mutation = Buffer.alloc(asyncStageBytes.length, 0x42);
    fs.writeSync(mutateFd, mutation, 0, mutation.length, 0);
    fs.fsyncSync(mutateFd);
  } finally { fs.closeSync(mutateFd); }
  assert.throws(() => mutationRead.assertUnchanged(), { code: 'ESTALE' },
    'in-place mutation of the pinned inode must be detected even when its pathname is unchanged');
  await mutationRead.closeAsync();
  await assert.rejects(asyncChildRead.readAsync(1), { code: 'EBADF' });
  await asyncChild.unlinkAsync('published.dat');
  await asyncChild.syncAsync();
  await asyncChild.closeAsync();
  await assert.rejects(asyncChild.listAsync(), { code: 'EBADF' });
  // Cross-directory quarantine primitive: only move the exact inode that was opened.
  await asyncRoot.mkdirAsync('quarantine-source');
  await asyncRoot.mkdirAsync('quarantine-target');
  const quarantineSource = await asyncRoot.openChildAsync('quarantine-source');
  const quarantineTarget = await asyncRoot.openChildAsync('quarantine-target');
  try {
    const corruptBytes = Buffer.from('pinned corrupt-state evidence');
    const corruptStage = await quarantineSource.createExclusiveAsync('state-corrupt.json');
    assert.equal(await corruptStage.writeAsync(corruptBytes), corruptBytes.length);
    await corruptStage.syncAsync();
    await corruptStage.closeAsync();

    const corruptPinned = await quarantineSource.openReadAsync('state-corrupt.json');
    corruptPinned.assertUnchanged();
    assert.equal(typeof quarantineSource.publishFileBetween, 'function');
    quarantineSource.publishFileBetween(
      'state-corrupt.json', corruptPinned, quarantineTarget, 'state-corrupt.json', true
    );
    await quarantineSource.syncAsync();
    await quarantineTarget.syncAsync();
    await quarantineTarget.assertEntryIdentity('state-corrupt.json', corruptPinned);
    const quarantinedRead = await quarantineTarget.openReadAsync('state-corrupt.json');
    assert.deepEqual(await quarantinedRead.readAsync(128), corruptBytes);
    await quarantinedRead.closeAsync();
    await corruptPinned.closeAsync();

    // A name replacement after pinning must not move the attacker's replacement.
    const raceBytes = Buffer.from('original pinned corrupt state');
    const raceStage = await quarantineSource.createExclusiveAsync('race.json');
    await raceStage.writeAsync(raceBytes);
    await raceStage.syncAsync();
    await raceStage.closeAsync();
    const racePinned = await quarantineSource.openReadAsync('race.json');
    racePinned.assertUnchanged();
    const racePath = path.join(displaced, 'quarantine-source', 'race.json');
    fs.renameSync(racePath, racePath + '.displaced');
    fs.writeFileSync(racePath, 'replacement must remain in source', { mode: 0o600 });
    assert.throws(
      () => quarantineSource.publishFileBetween(
        'race.json', racePinned, quarantineTarget, 'race-quarantined.json', true
      ),
      { code: 'ESTALE' },
      'quarantine must fail rather than move a replacement directory entry'
    );
    assert.equal(fs.readFileSync(racePath, 'utf8'), 'replacement must remain in source');
    await assert.rejects(quarantineTarget.openReadAsync('race-quarantined.json'), { code: 'ENOENT' });
    await racePinned.closeAsync();
    await quarantineSource.unlinkAsync('race.json');
    await quarantineSource.unlinkAsync('race.json.displaced');
    await quarantineTarget.unlinkAsync('state-corrupt.json');
    await quarantineSource.syncAsync();
    await quarantineTarget.syncAsync();
  } finally {
    await quarantineSource.closeAsync();
    await quarantineTarget.closeAsync();
  }
  await asyncRoot.rmdirAsync('quarantine-source');
  await asyncRoot.rmdirAsync('quarantine-target');
  await asyncRoot.rmdirAsync('async-child');
  await asyncRoot.closeAsync();

  /* Exercise per-Worker addon state and asynchronous work completion. */
  const workerSource = String.raw`const { parentPort, workerData } = require('node:worker_threads');
    const native = require(workerData.addonPath);
    (async () => {
      const d = await native.openTrustedAsync(workerData.root);
      const f = await d.createExclusiveAsync(workerData.name);
      const p = f.writeAsync(Buffer.alloc(workerData.size, 0x5a));
      parentPort.postMessage('queued');
      await p; await f.syncAsync(); await f.closeAsync(); await d.syncAsync(); await d.closeAsync();
      parentPort.postMessage('done');
    })().catch(e => { parentPort.postMessage({ error: e.message, code: e.code }); });`;
  const addonResolved = require.resolve(addonPath);
  const worker = new Worker(workerSource, { eval: true, workerData: { addonPath: addonResolved, root: displaced, name: 'worker.dat', size: 2 * 1024 * 1024 } });
  const messages = [];
  await new Promise((resolve, reject) => {
    worker.on('message', message => { messages.push(message); if (message === 'done') resolve(); else if (message && message.error) reject(new Error(message.error)); });
    worker.on('error', reject);
    worker.on('exit', code => { if (code !== 0 && !messages.includes('done')) reject(new Error('Worker exited ' + code)); });
  });
  assert.ok(messages.includes('queued') && messages.includes('done'));
  await worker.terminate();

  /* Terminate a Worker while N-API async filesystem work is queued/running. */
  const cancelSource = String.raw`const { parentPort, workerData } = require('node:worker_threads');
    const native = require(workerData.addonPath);
    (async () => {
      const d = await native.openTrustedAsync(workerData.root);
      const f = await d.createExclusiveAsync(workerData.name);
      const pending = [];
      for (let i = 0; i < 8; i++) pending.push(f.writeAsync(Buffer.alloc(4 * 1024 * 1024, 0x6b)));
      parentPort.postMessage('queued');
      await new Promise(() => {});
    })().catch(e => parentPort.postMessage({ error: e.message, code: e.code }));`;
  const cancelWorker = new Worker(cancelSource, { eval: true, workerData: { addonPath: addonResolved, root: displaced, name: 'worker-cancel.tmp' } });
  await new Promise((resolve, reject) => {
    cancelWorker.on('message', message => {
      if (message === 'queued') resolve();
      else if (message && message.error) reject(new Error(message.error));
    });
    cancelWorker.on('error', reject);
  });
  const cancelledExitCode = await cancelWorker.terminate();
  assert.equal(cancelledExitCode, 1);

  dir.close();
  assert.throws(() => dir.openChild('nested'), { code: 'EBADF' });
} finally {
  if (dir) { try { dir.close(); } catch {} }
  fs.rmSync(root, { recursive: true, force: true });
}
process.stdout.write('PASS: Node-API opaque capabilities, sync/async I/O, async fsync, Worker lifecycle, traversal/symlink rejection and closed-state checks passed\n');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
