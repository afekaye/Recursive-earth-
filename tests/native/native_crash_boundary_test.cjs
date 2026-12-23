'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const addonPath = process.env.NATIVE_DIRFD_ADDON;
if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to a RE_TESTING addon');
const native = require(addonPath);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-crash-boundary-'));
const source = String.raw`
  const fs = require('node:fs');
  const native = require(process.env.NATIVE_DIRFD_ADDON);
  const d = native.openTrusted(process.env.RE_CRASH_ROOT);
  d.lockExclusive();
  try {
    if (process.env.RE_CRASH_OP === 'move') {
      const f = d.openRead('target');
      d.movePinnedToTombstone('target', '.re-tombstone-crash-test', f);
      f.close();
    } else {
      const f = d.openRead('.re-tombstone-crash-test');
      d.unlinkPinnedTombstone('.re-tombstone-crash-test', f);
      f.close();
    }
  } finally { d.unlock(); d.close(); }
`;

function run(op, boundary) {
  const result = spawnSync(process.execPath, ['-e', source], {
    encoding: 'utf8',
    env: { ...process.env, NATIVE_DIRFD_ADDON: addonPath, RE_CRASH_ROOT: root,
      RE_CRASH_OP: op, RE_NATIVE_CRASH_AT: boundary },
  });
  assert.equal(result.status, 197, `${boundary}: expected intentional native crash, got ${result.status}; stderr=${result.stderr}`);
}

try {
  const setup = native.openTrusted(root);
  const staged = setup.createExclusive('target');
  staged.write(Buffer.from('durable pinned payload'));
  staged.sync(); staged.close(); setup.sync(); setup.close();

  run('move', 'after_tombstone_rename_before_parent_fsync');
  assert.equal(fs.existsSync(path.join(root, 'target')), false);
  assert.equal(fs.readFileSync(path.join(root, '.re-tombstone-crash-test'), 'utf8'), 'durable pinned payload');
  fs.renameSync(path.join(root, '.re-tombstone-crash-test'), path.join(root, 'target'));

  run('move', 'after_tombstone_rename_after_parent_fsync');
  assert.equal(fs.existsSync(path.join(root, 'target')), false);
  assert.equal(fs.existsSync(path.join(root, '.re-tombstone-crash-test')), true);

  run('unlink', 'after_tombstone_unlink_before_parent_fsync');
  assert.equal(fs.existsSync(path.join(root, '.re-tombstone-crash-test')), false);

  const reset = native.openTrusted(root);
  const again = reset.createExclusive('target');
  again.write(Buffer.from('second payload')); again.sync(); again.close(); reset.sync(); reset.close();
  run('move', 'after_tombstone_rename_after_parent_fsync');
  run('unlink', 'after_tombstone_unlink_after_parent_fsync');
  assert.equal(fs.existsSync(path.join(root, '.re-tombstone-crash-test')), false);
  process.stdout.write('PASS: native crash hooks terminate at rename/unlink and parent-fsync boundaries\n');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
