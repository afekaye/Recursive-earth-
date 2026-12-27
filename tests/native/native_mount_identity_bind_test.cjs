'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const addonPath = process.env.NATIVE_DIRFD_ADDON;
if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled addon');
if (process.platform !== 'linux') throw new Error('unique mount identity qualification requires Linux');
if (typeof process.getuid !== 'function' || process.getuid() !== 0) {
  throw new Error('unique mount identity qualification must run as root in an isolated mount namespace');
}

const native = require(addonPath);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-mount-id-v4-'));
const participant = path.join(root, 'participant');
fs.mkdirSync(participant, { mode: 0o700 });

let pinned;
let mounted;
let bindAttached = false;
try {
  const beforeStat = fs.statSync(participant, { bigint: true });
  pinned = native.openTrusted(participant);
  const before = pinned.getMountIdentity();
  assert.equal(before.identityAbiVersion, 4);
  assert.equal(before.mntIdUniqueValid, true);
  assert.equal(typeof before.mntIdUnique, 'bigint');

  // A self-bind mount preserves the directory's device/inode while creating
  // a distinct mount attachment at the same pathname.
  execFileSync('mount', ['--bind', participant, participant], { stdio: 'pipe' });
  bindAttached = true;

  const afterStat = fs.statSync(participant, { bigint: true });
  assert.equal(afterStat.dev, beforeStat.dev, 'bind attachment must preserve device identity');
  assert.equal(afterStat.ino, beforeStat.ino, 'bind attachment must preserve inode identity');

  mounted = native.openTrusted(participant);
  const after = mounted.getMountIdentity();
  assert.equal(after.identityAbiVersion, 4);
  assert.equal(after.mntIdUniqueValid, true);
  assert.equal(typeof after.mntIdUnique, 'bigint');
  assert.notEqual(after.mntIdUnique, before.mntIdUnique,
    'a separately opened self-bind mount must have a distinct STATX_MNT_ID_UNIQUE value');

  assert.deepEqual(pinned.getMountIdentity(), before,
    'the already-open participant descriptor must remain pinned to its original mount attachment');
  assert.notEqual(mounted.getMountIdentity().mntIdUnique, pinned.getMountIdentity().mntIdUnique,
    'pathname re-open must not be confused with the retained pre-bind descriptor');

  console.log('PASS: bind-mount attachment changed unique mount ID while preserving dev/inode; retained descriptor remained pinned');
} finally {
  if (mounted) {
    try { mounted.close(); } catch {}
  }
  if (pinned) {
    try { pinned.close(); } catch {}
  }
  if (bindAttached) {
    execFileSync('umount', [participant], { stdio: 'pipe' });
  }
  fs.rmSync(root, { recursive: true, force: true });
}
