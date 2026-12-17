import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildRecursiveEarthProjectZip } from '../server/projectArchive.ts';

test('project ZIP uses native descriptor-relative enumeration and includes only pinned regular files', t => {
  const addon = path.resolve('build/native/native_dirfd_capability.node');
  if (!fs.existsSync(addon)) {
    t.skip('native descriptor addon is built in the production-build CI job');
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-project-archive-native-'));
  try {
    fs.mkdirSync(path.join(root, 'nested'), { mode: 0o700 });
    fs.writeFileSync(path.join(root, 'alpha.txt'), 'recursive-earth-alpha');
    fs.writeFileSync(path.join(root, 'nested', 'beta.txt'), 'recursive-earth-beta');
    fs.writeFileSync(path.join(root, '.env.local'), 'must-not-enter-archive');
    fs.symlinkSync('/etc/passwd', path.join(root, 'linked-secret'));
    const result = buildRecursiveEarthProjectZip(root);
    assert.deepEqual(result.entries, ['alpha.txt', 'nested/beta.txt']);
    assert.equal(result.fileCount, 2);
    assert.equal(result.rawBytes, Buffer.byteLength('recursive-earth-alpha') + Buffer.byteLength('recursive-earth-beta'));
    assert.equal(result.buffer.readUInt32LE(0), 0x04034b50);
    assert.equal(result.buffer.readUInt32LE(result.buffer.length - 22), 0x06054b50);
    assert.match(result.sha256, /^[a-f0-9]{64}$/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
