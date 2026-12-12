'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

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
  dir.mkdir('nested');
  const staged = dir.createExclusive('state.tmp');
  assert.equal(staged.write(Buffer.from('native descriptor capability')), 28);
  staged.sync();
  staged.close();
  dir.publish('state.tmp', 'state.dat', true);

  const read = dir.openRead('state.dat');
  assert.equal(read.read(128).toString(), 'native descriptor capability');
  read.close();

  assert.deepEqual(dir.list().sort(), ['nested', 'state.dat']);\n  assert.throws(() => dir.openChild('../attacker'), { code: 'EINVAL' });
  fs.symlinkSync('/etc/passwd', path.join(archive, 'link'));
  assert.throws(() => dir.openRead('link'), error => ['ELOOP', 'EXDEV'].includes(error.code));

  fs.renameSync(archive, displaced);
  fs.symlinkSync(attacker, archive);
  const after = dir.createExclusive('after-substitution.tmp');
  after.close();
  dir.unlink('after-substitution.tmp');
  dir.unlink('link');
  dir.unlink('state.dat');
  dir.sync();
  dir.close();
  assert.throws(() => dir.openChild('nested'), { code: 'EBADF' });
} finally {
  if (dir) { try { dir.close(); } catch {} }
  fs.rmSync(root, { recursive: true, force: true });
}
process.stdout.write('PASS: Node-API wrapper uses opaque native descriptor capabilities; traversal/symlink rejection, parent substitution, create/read/publish/unlink/fsync and closed-state checks passed\n');
