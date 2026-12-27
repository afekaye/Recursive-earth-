'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (status=${result.status}): ${result.stderr || result.stdout}`);
  }
  return result;
}

function main() {
  if (process.platform !== 'linux') throw new Error('bind-mount qualification requires Linux');
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) {
    throw new Error('bind-mount qualification must run as root inside a private mount namespace');
  }
  const addonPath = process.env.NATIVE_DIRFD_ADDON;
  if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled native addon');
  const native = require(addonPath);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-bind-mount-v4-'));
  const source = path.join(root, 'source');
  const target = path.join(root, 'target');
  fs.mkdirSync(source, { mode: 0o700 });
  fs.mkdirSync(target, { mode: 0o700 });
  fs.writeFileSync(path.join(source, 'source-marker'), 'source');
  fs.writeFileSync(path.join(target, 'target-marker'), 'target');

  let sourceDir;
  let pinnedTargetDir;
  let mountedTargetDir;
  let mounted = false;
  try {
    sourceDir = native.openTrusted(source);
    pinnedTargetDir = native.openTrusted(target);
    const sourceBefore = sourceDir.getMountIdentity();
    const pinnedBefore = pinnedTargetDir.getMountIdentity();
    assert.equal(sourceBefore.identityAbiVersion, 4);
    assert.equal(sourceBefore.mntIdUniqueValid, true);
    assert.equal(typeof sourceBefore.mntIdUnique, 'bigint');
    assert.equal(pinnedBefore.mntIdUnique, sourceBefore.mntIdUnique,
      'source and target initially share the same parent mount');

    run('mount', ['--bind', source, target]);
    mounted = true;

    const sourceStat = fs.statSync(source);
    const mountedTargetStat = fs.statSync(target);
    assert.equal(mountedTargetStat.dev, sourceStat.dev,
      'bind-mounted target must retain the source device identity');
    assert.equal(mountedTargetStat.ino, sourceStat.ino,
      'bind-mounted target must expose the exact source inode');
    assert.equal(fs.existsSync(path.join(target, 'source-marker')), true);
    assert.equal(fs.existsSync(path.join(target, 'target-marker')), false);

    mountedTargetDir = native.openTrusted(target);
    const sourceAfter = sourceDir.getMountIdentity();
    const pinnedAfter = pinnedTargetDir.getMountIdentity();
    const mountedAfter = mountedTargetDir.getMountIdentity();
    assert.equal(sourceAfter.mntIdUnique, sourceBefore.mntIdUnique,
      'source descriptor remains on its original mount');
    assert.equal(pinnedAfter.mntIdUnique, pinnedBefore.mntIdUnique,
      'the descriptor opened before path substitution remains pinned to its original mount');
    assert.notEqual(mountedAfter.mntIdUnique, sourceAfter.mntIdUnique,
      'separate bind attachment must have a distinct STATX_MNT_ID_UNIQUE');
    assert.notEqual(mountedAfter.mntIdUnique, pinnedAfter.mntIdUnique,
      'reopening the substituted pathname must not masquerade as the retained descriptor');

    assert.equal(fs.existsSync(path.join(target, 'source-marker')), true,
      'pathname now resolves through the bind-mounted source');
    assert.equal(fs.existsSync(path.join(target, 'target-marker')), false,
      'the pre-bind target contents remain hidden behind the mount');
    console.log(JSON.stringify({
      result: 'passed',
      sourceMountId: sourceAfter.mntIdUnique.toString(),
      pinnedPreSubstitutionMountId: pinnedAfter.mntIdUnique.toString(),
      bindAttachmentMountId: mountedAfter.mntIdUnique.toString(),
      sameSourceDeviceAndInode: true,
      retainedDescriptorUnaffected: true
    }));
  } finally {
    if (mountedTargetDir) mountedTargetDir.close();
    if (mounted) {
      run('umount', [target]);
      mounted = false;
    }
    if (pinnedTargetDir) pinnedTargetDir.close();
    if (sourceDir) sourceDir.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main();
