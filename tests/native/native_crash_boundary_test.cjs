'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const addonPath = process.env.NATIVE_DIRFD_ADDON;
if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to a RE_TESTING addon');
const native = require(addonPath);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-directory-crash-boundary-'));
const tombstone = '.re-tombstone-crash-test';
const source = String.raw`
  const native = require(process.env.NATIVE_DIRFD_ADDON);
  const d = native.openTrusted(process.env.RE_CRASH_ROOT);
  d.lockExclusive();
  try {
    if (process.env.RE_CRASH_OP === 'move') {
      const child = d.openChild('target');
      const outcome = d.moveDirectoryToTombstone('target', '.re-tombstone-crash-test', child);
      if (outcome !== 'moved') throw new Error('directory move outcome: ' + outcome);
      child.close();
    } else {
      const child = d.openChild('.re-tombstone-crash-test');
      const outcome = d.rmdirPinnedTombstone('.re-tombstone-crash-test', child);
      if (outcome !== 'removed') throw new Error('directory rmdir outcome: ' + outcome);
      child.close();
    }
  } finally { d.unlock(); d.close(); }
`;

function run(op, boundary) {
  const result = spawnSync(process.execPath, ['-e', source], {
    encoding: 'utf8',
    env: { ...process.env, NATIVE_DIRFD_ADDON: addonPath, RE_CRASH_ROOT: root,
      RE_CRASH_OP: op, RE_NATIVE_CRASH_AT: boundary },
  });
  assert.equal(result.status, 197,
    `${boundary}: expected intentional native crash, got ${result.status}; stderr=${result.stderr}`);
}

function makeTarget() {
  fs.mkdirSync(path.join(root, 'target'), { mode: 0o700 });
}

try {
  fs.chmodSync(root, 0o700);
  makeTarget();

  run('move', 'after_tombstone_rename_before_parent_fsync');
  assert.equal(fs.existsSync(path.join(root, 'target')), false);
  assert.equal(fs.statSync(path.join(root, tombstone)).isDirectory(), true);
  fs.renameSync(path.join(root, tombstone), path.join(root, 'target'));

  run('move', 'after_tombstone_rename_after_parent_fsync');
  assert.equal(fs.existsSync(path.join(root, 'target')), false);
  assert.equal(fs.statSync(path.join(root, tombstone)).isDirectory(), true);

  run('rmdir', 'after_tombstone_unlink_before_parent_fsync');
  assert.equal(fs.existsSync(path.join(root, tombstone)), false);

  makeTarget();
  run('move', 'after_tombstone_rename_after_parent_fsync');
  run('rmdir', 'after_tombstone_unlink_after_parent_fsync');
  assert.equal(fs.existsSync(path.join(root, tombstone)), false);
  process.stdout.write('PASS: native directory rename and pinned rmdir crash hooks terminate before/after parent fsync\n');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
