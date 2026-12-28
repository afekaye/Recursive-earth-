import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readRegularFileNoFollow } from '../server/projectArchive';
import { buildRecursiveEarthProjectZip as buildServerProjectArchive } from '../server/projectArchive.ts';
import { buildRecursiveEarthProjectZip as buildLegacyProjectArchiveEntry } from '../projectArchive.ts';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-project-archive-'));
  return { root, close: () => fs.rmSync(root, { recursive: true, force: true }) };
}
function identity(filePath: string) {
  const stat = fs.lstatSync(filePath);
  return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs };
}

test('descriptor-pinned archive reader returns bytes from the collected regular-file inode', t => {
  if (typeof fs.constants.O_NOFOLLOW !== 'number') { t.skip('O_NOFOLLOW unavailable on this platform'); return; }
  const f = fixture();
  try {
    const file = path.join(f.root, 'payload.bin');
    fs.writeFileSync(file, Buffer.from('recursive-earth-archive'));
    assert.equal(readRegularFileNoFollow(file, identity(file)).toString(), 'recursive-earth-archive');
  } finally { f.close(); }
});

test('descriptor-pinned archive reader rejects final-component symlink substitution', t => {
  if (typeof fs.constants.O_NOFOLLOW !== 'number') { t.skip('O_NOFOLLOW unavailable on this platform'); return; }
  const f = fixture();
  try {
    const target = path.join(f.root, 'target.bin');
    const link = path.join(f.root, 'archive.bin');
    fs.writeFileSync(target, 'secret-target');
    const expected = identity(target);
    fs.symlinkSync(target, link);
    assert.throws(() => readRegularFileNoFollow(link, expected), /symbolic|symlink|too many links|ELOOP/i);
  } finally { f.close(); }
});

test('descriptor-pinned archive reader rejects pathname replacement by another inode', t => {
  if (typeof fs.constants.O_NOFOLLOW !== 'number') { t.skip('O_NOFOLLOW unavailable on this platform'); return; }
  const f = fixture();
  try {
    const file = path.join(f.root, 'payload.bin');
    const displaced = path.join(f.root, 'displaced.bin');
    fs.writeFileSync(file, 'original');
    const expected = identity(file);
    fs.renameSync(file, displaced);
    fs.writeFileSync(file, 'original');
    assert.throws(() => readRegularFileNoFollow(file, expected), /identity changed|regular file/i);
  } finally { f.close(); }
});

test('descriptor-pinned archive reader rejects mutation during the descriptor read', t => {
  if (typeof fs.constants.O_NOFOLLOW !== 'number') { t.skip('O_NOFOLLOW unavailable on this platform'); return; }
  const f = fixture();
  const file = path.join(f.root, 'payload.bin');
  const original = fs.readSync;
  try {
    fs.writeFileSync(file, Buffer.alloc(128 * 1024, 0x41));
    const expected = identity(file);
    let mutated = false;
    fs.readSync = ((...args: Parameters<typeof fs.readSync>) => {
      const result = Reflect.apply(original, undefined, args) as number;
      if (!mutated && result > 0) {
        mutated = true;
        fs.appendFileSync(file, Buffer.from('changed'));
      }
      return result;
    }) as typeof fs.readSync;
    assert.throws(() => readRegularFileNoFollow(file, expected), /grew|changed/i);
    assert.equal(mutated, true);
  } finally {
    fs.readSync = original;
    f.close();
  }
});


test('legacy root projectArchive entrypoint delegates to the descriptor-pinned server implementation', () => {
  assert.equal(buildLegacyProjectArchiveEntry, buildServerProjectArchive);
});
