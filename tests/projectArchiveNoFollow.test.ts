import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assertProjectArchiveDepth,
  readRegularFileNoFollow,
  shouldExcludeProjectArchiveDirectory,
  shouldExcludeProjectArchiveFile,
  validateProjectArchiveEntryName,
} from '../server/projectArchive';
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

test('project archive traversal enforces a finite directory depth', () => {
  assert.doesNotThrow(() => assertProjectArchiveDepth(64));
  assert.throws(() => assertProjectArchiveDepth(65), /maximum directory depth/i);
  assert.throws(() => assertProjectArchiveDepth(-1), /maximum directory depth/i);
});

test('project archive entry names enforce UTF-8 component and relative-path byte limits', () => {
  assert.doesNotThrow(() => validateProjectArchiveEntryName('src/index.ts', 'index.ts'));
  assert.throws(() => validateProjectArchiveEntryName('x'.repeat(4_097), 'x'), /UTF-8 name safety limit/i);
  assert.throws(() => validateProjectArchiveEntryName('x'.repeat(256), 'x'.repeat(256)), /UTF-8 name safety limit/i);
  assert.throws(() => validateProjectArchiveEntryName('folder/file.ts', ''), /UTF-8 name safety limit/i);
});


test('project archive excludes generated, runtime, backup and credential directories case-insensitively', () => {
  for (const name of [
    'NODE_MODULES', 'Dist', '.CACHE', '.next', '.TURBO', 'Coverage',
    'Backups', 'backup', 'TMP', 'Temp', 'LOGS', 'storage', 'Uploads',
    'runtime', 'state', '.AWS', '.ssh', '.KUBE', 'Credentials',
    'Secrets', 'certificates', 'private-keys',
  ]) {
    assert.equal(shouldExcludeProjectArchiveDirectory(name, name), true, name);
  }
  assert.equal(shouldExcludeProjectArchiveDirectory('data', 'data'), true);
});

test('project archive preserves legitimate source data, docs, migrations and deployment examples', () => {
  for (const [name, relativePath] of [
    ['data', 'src/data'],
    ['images', 'src/assets/images'],
    ['docs', 'docs'],
    ['migrations', 'supabase/migrations'],
    ['systemd', 'deploy/systemd'],
  ]) {
    assert.equal(shouldExcludeProjectArchiveDirectory(name, relativePath), false, relativePath);
  }
  for (const file of [
    ['sectorCatalogue.ts', 'src/data/sectorCatalogue.ts'],
    ['secretBackedOwnerProofSigner.ts', 'server/receiptArchive/secretBackedOwnerProofSigner.ts'],
    ['.env.example', '.env.example'],
    ['package.json', 'package.json'],
    ['bun.lock', 'bun.lock'],
    ['001_recursive_earth_rls.sql', 'supabase/migrations/001_recursive_earth_rls.sql'],
    ['recursive-earth-archive.service.example', 'deploy/systemd/recursive-earth-archive.service.example'],
  ]) {
    assert.equal(shouldExcludeProjectArchiveFile(file[0], file[1]), false, file[1]);
  }
});

test('project archive excludes environment variants, secret material, runtime databases and generated artifacts', () => {
  for (const [name, relativePath] of [
    ['.ENV.production', '.ENV.production'],
    ['.env.local', '.env.local'],
    ['id_rsa', '.ssh/id_rsa'],
    ['service-account.json', 'config/service-account.json'],
    ['firebase-adminsdk-abc.json', 'firebase-adminsdk-abc.json'],
    ['.npmrc', '.npmrc'],
    ['wallet.sqlite', 'wallet.sqlite'],
    ['state.db-wal', 'state.db-wal'],
    ['signing-key.pem', 'signing-key.pem'],
    ['client-secret.json', 'client-secret.json'],
    ['api-key.json', 'api-key.json'],
    ['signing-key.json', 'signing-key.json'],
    ['project.zip', 'project.zip'],
    ['snapshot.tar.gz', 'snapshot.tar.gz'],
    ['bundle.map', 'dist/bundle.map'],
    ['artifact.tsbuildinfo', 'artifact.tsbuildinfo'],
    ['model.bin', 'src/assets/AIStudio/model.bin'],
    ['model.bin', 'src/assets/google-ai-studio/model.bin'],
  ]) {
    assert.equal(shouldExcludeProjectArchiveFile(name, relativePath), true, relativePath);
  }
  assert.equal(shouldExcludeProjectArchiveFile('secretBackedOwnerProofSigner.ts'), false);
});
