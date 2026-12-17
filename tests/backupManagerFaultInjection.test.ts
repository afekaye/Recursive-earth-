import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  atomicWriteFile,
  createBackupBundle,
  listBackupManifests,
  MAX_LOCAL_BACKUP_ARCHIVE_BYTES,
  MAX_LOCAL_BACKUP_STATE_BYTES,
  readVerifiedBackupState,
  verifyBackupRestorability,
} from '../server/backupManager';

function fixture() {
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-backup-fault-'));
  return { backupDir, cleanup: () => fs.rmSync(backupDir, { recursive: true, force: true }) };
}

const minimalState = {
  users: [{ id: 'owner-fixture', role: 'owner', email: 'owner@example.invalid' }],
  policies: {},
  sectors: [{ id: 'core-fixture' }],
};

test('manifest publication failure leaves an unreferenced archive that is not listed as a backup', () => {
  const f = fixture();
  const originalRename = fs.renameSync;
  try {
    fs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to).endsWith('.manifest.json')) {
        throw Object.assign(new Error('injected manifest publication failure'), { code: 'EIO' });
      }
      return originalRename(from, to);
    }) as typeof fs.renameSync;

    assert.throws(() => createBackupBundle({
      state: minimalState,
      trigger: 'manual_owner',
      actorEmail: 'owner@example.invalid',
      backupDir: f.backupDir,
      reason: 'isolated fault-injection test',
    }), /injected manifest publication failure/);

    const entries = fs.readdirSync(f.backupDir);
    const archives = entries.filter((name) => name.endsWith('.json.gz'));
    assert.equal(archives.length, 1);
    assert.equal(entries.some((name) => name.endsWith('.manifest.json')), false);
    assert.equal(entries.some((name) => name.includes('.tmp.')), false);
    const backupId = archives[0].slice(0, -'.json.gz'.length);
    assert.equal(listBackupManifests(f.backupDir).length, 0);
    assert.equal(verifyBackupRestorability(backupId, f.backupDir).valid_and_recoverable, false);
  } finally {
    fs.renameSync = originalRename;
    f.cleanup();
  }
});

test('truncated local archive is rejected without changing the backup manifest identity', () => {
  const f = fixture();
  try {
    const manifest = createBackupBundle({
      state: minimalState,
      trigger: 'manual_owner',
      actorEmail: 'owner@example.invalid',
      backupDir: f.backupDir,
      reason: 'isolated archive-corruption test',
    });
    const archivePath = path.join(f.backupDir, manifest.archive_filename);
    const manifestPath = path.join(f.backupDir, `${manifest.id}.manifest.json`);
    const originalManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(archivePath, Buffer.from('truncated-gzip-payload'));

    const report = verifyBackupRestorability(manifest.id, f.backupDir);
    assert.equal(report.valid_and_recoverable, false);
    assert.equal(report.archive_checksum_ok, false);
    const updatedManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    // Verification currently appends mutable receipt fields to the manifest;
    // immutable backup identity and payload digests must remain unchanged.
    for (const field of ['id', 'archive_filename', 'archive_sha256', 'state_sha256']) {
      assert.equal(updatedManifest[field], originalManifest[field]);
    }
    assert.equal(updatedManifest.last_verified_at !== null, true);
    assert.equal(updatedManifest.last_verification !== null, true);
  } finally {
    f.cleanup();
  }
});


test('archive publication failure leaves no visible archive, manifest, or temporary file', () => {
  const f = fixture();
  const originalRename = fs.renameSync;
  try {
    fs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to).endsWith('.json.gz')) {
        throw Object.assign(new Error('injected archive publication failure'), { code: 'EIO' });
      }
      return originalRename(from, to);
    }) as typeof fs.renameSync;

    assert.throws(() => createBackupBundle({
      state: minimalState,
      trigger: 'manual_owner',
      actorEmail: 'owner@example.invalid',
      backupDir: f.backupDir,
      reason: 'isolated archive publication failure',
    }), /injected archive publication failure/);

    const entries = fs.readdirSync(f.backupDir);
    assert.equal(entries.some((name) => name.endsWith('.json.gz')), false);
    assert.equal(entries.some((name) => name.endsWith('.manifest.json')), false);
    assert.equal(entries.some((name) => name.includes('.tmp.')), false);
    assert.equal(listBackupManifests(f.backupDir).length, 0);
  } finally {
    fs.renameSync = originalRename;
    f.cleanup();
  }
});


test('backup verification rejects a manifest archive path that escapes the backup directory', () => {
  const f = fixture();
  try {
    const manifest = createBackupBundle({
      state: minimalState,
      trigger: 'manual_owner',
      actorEmail: 'owner@example.invalid',
      backupDir: f.backupDir,
      reason: 'isolated archive path traversal test',
    });
    const manifestPath = path.join(f.backupDir, `${manifest.id}.manifest.json`);
    const outsidePath = path.join(path.dirname(f.backupDir), 'outside-backup-target.json.gz');
    fs.writeFileSync(outsidePath, 'must-not-be-read-as-an-archive');
    try {
      const tampered = {
        ...manifest,
        archive_filename: `../${path.basename(outsidePath)}`,
      };
      fs.writeFileSync(manifestPath, JSON.stringify(tampered, null, 2));

      const report = verifyBackupRestorability(manifest.id, f.backupDir);
      assert.equal(report.valid_and_recoverable, false);
      assert.equal(report.manifest_ok, true);
      assert.equal(report.archive_exists, false);
      assert.equal(report.archive_checksum_ok, false);
      assert.ok(report.errors.some((message) => message.includes('canonical backup filename')));
      assert.equal(fs.readFileSync(outsidePath, 'utf8'), 'must-not-be-read-as-an-archive');
    } finally {
      fs.rmSync(outsidePath, { force: true });
    }
  } finally {
    f.cleanup();
  }
});


test('backup verification rejects a canonical archive path that is a symlink outside the backup directory', () => {
  const f = fixture();
  const outsidePath = path.join(path.dirname(f.backupDir), 'outside-valid-backup-target.json.gz');
  try {
    const manifest = createBackupBundle({
      state: minimalState,
      trigger: 'manual_owner',
      actorEmail: 'owner@example.invalid',
      backupDir: f.backupDir,
      reason: 'isolated archive symlink test',
    });
    const archivePath = path.join(f.backupDir, manifest.archive_filename);
    fs.copyFileSync(archivePath, outsidePath);
    fs.unlinkSync(archivePath);
    fs.symlinkSync(outsidePath, archivePath);

    const report = verifyBackupRestorability(manifest.id, f.backupDir);
    assert.equal(report.valid_and_recoverable, false);
    assert.equal(report.archive_exists, false);
    assert.equal(report.archive_checksum_ok, false);
    assert.ok(report.errors.some((message) => message.includes('Unable to safely open backup archive')));
    assert.equal(readVerifiedBackupState(manifest.id, f.backupDir, (value): value is typeof minimalState => {
      return Boolean(value && typeof value === 'object' && 'users' in value);
    }), null);
    assert.equal(fs.lstatSync(archivePath).isSymbolicLink(), true);
    assert.ok(fs.statSync(outsidePath).isFile());
  } finally {
    fs.rmSync(outsidePath, { force: true });
    f.cleanup();
  }
});

test('backup verification rejects a directory at the canonical archive path', () => {
  const f = fixture();
  try {
    const manifest = createBackupBundle({
      state: minimalState,
      trigger: 'manual_owner',
      actorEmail: 'owner@example.invalid',
      backupDir: f.backupDir,
      reason: 'isolated non-regular archive test',
    });
    const archivePath = path.join(f.backupDir, manifest.archive_filename);
    fs.unlinkSync(archivePath);
    fs.mkdirSync(archivePath);

    const report = verifyBackupRestorability(manifest.id, f.backupDir);
    assert.equal(report.valid_and_recoverable, false);
    assert.equal(report.archive_exists, false);
    assert.ok(report.errors.some((message) => message.includes('Unable to safely open backup archive')));
    assert.equal(fs.statSync(archivePath).isDirectory(), true);
  } finally {
    f.cleanup();
  }
});


test('verified backup state remains bound to opened archive bytes if its pathname is replaced before return', () => {
  const f = fixture();
  const originalRename = fs.renameSync;
  const validState = {
    users: [{ id: 'owner-fixture', role: 'owner', email: 'owner@example.invalid' }],
    policies: {},
    sectors: [{ id: 'core-fixture' }],
    descendants: [],
    audit_logs: [],
  };
  try {
    const manifest = createBackupBundle({
      state: validState,
      trigger: 'manual_owner',
      actorEmail: 'owner@example.invalid',
      backupDir: f.backupDir,
      reason: 'isolated descriptor identity race test',
    });
    const archivePath = path.join(f.backupDir, manifest.archive_filename);
    const manifestPath = path.join(f.backupDir, `${manifest.id}.manifest.json`);
    let replaced = false;

    fs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
      const result = originalRename(from, to);
      if (!replaced && String(to) === manifestPath) {
        replaced = true;
        fs.unlinkSync(archivePath);
        fs.writeFileSync(archivePath, Buffer.from('replacement after verification read'));
      }
      return result;
    }) as typeof fs.renameSync;

    const loaded = readVerifiedBackupState(manifest.id, f.backupDir, (value): value is typeof validState => {
      return Boolean(
        value &&
        typeof value === 'object' &&
        'users' in value &&
        'sectors' in value &&
        'descendants' in value &&
        'audit_logs' in value
      );
    });

    assert.equal(replaced, true);
    assert.deepEqual(loaded?.state, validState);
    assert.equal(fs.readFileSync(archivePath, 'utf8'), 'replacement after verification read');
  } finally {
    fs.renameSync = originalRename;
    f.cleanup();
  }
});

test('local backup verifier rejects an archive larger than the compressed-byte ceiling before reading it', () => {
  const f = fixture();
  try {
    const manifest = createBackupBundle({
      state: minimalState,
      trigger: 'manual_owner',
      actorEmail: 'owner@example.invalid',
      backupDir: f.backupDir,
      reason: 'compressed archive size ceiling test',
    });
    const archivePath = path.join(f.backupDir, manifest.archive_filename);
    fs.truncateSync(archivePath, MAX_LOCAL_BACKUP_ARCHIVE_BYTES + 1);

    const report = verifyBackupRestorability(manifest.id, f.backupDir);
    assert.equal(report.valid_and_recoverable, false);
    assert.equal(report.archive_exists, false);
    assert.ok(report.errors.some((message) => message.includes('compressed limit')));
  } finally {
    f.cleanup();
  }
});

test('local backup verifier rejects a gzip expansion beyond the decompressed-state ceiling', () => {
  const f = fixture();
  try {
    const manifest = createBackupBundle({
      state: minimalState,
      trigger: 'manual_owner',
      actorEmail: 'owner@example.invalid',
      backupDir: f.backupDir,
      reason: 'decompression output ceiling test',
    });
    const archivePath = path.join(f.backupDir, manifest.archive_filename);
    const manifestPath = path.join(f.backupDir, `${manifest.id}.manifest.json`);
    const oversizedState = Buffer.alloc(MAX_LOCAL_BACKUP_STATE_BYTES + 1, 0x41);
    const gzipBytes = zlib.gzipSync(oversizedState);
    fs.writeFileSync(archivePath, gzipBytes);

    const updatedManifest = {
      ...JSON.parse(fs.readFileSync(manifestPath, 'utf8')),
      raw_bytes: oversizedState.length,
      compressed_bytes: gzipBytes.length,
      state_sha256: crypto.createHash('sha256').update(oversizedState).digest('hex'),
      archive_sha256: crypto.createHash('sha256').update(gzipBytes).digest('hex'),
    };
    fs.writeFileSync(manifestPath, JSON.stringify(updatedManifest, null, 2));

    const report = verifyBackupRestorability(manifest.id, f.backupDir);
    assert.equal(report.archive_checksum_ok, true);
    assert.equal(report.valid_and_recoverable, false);
    assert.equal(report.decompress_ok, false);
    assert.ok(report.errors.some((message) => message.includes('128-byte') || message.includes('134217728-byte')));
  } finally {
    f.cleanup();
  }
});


test('AT-140: directory-open EISDIR after rename is reported as commit uncertainty', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-atomic-dir-open-eisdir-'));
  const target = path.join(root, 'state.json');
  const originalOpen = fs.openSync;
  let injected = false;
  try {
    fs.openSync = ((file, flags, mode) => {
      if (String(file) === root && !injected) {
        injected = true;
        const error = new Error('Injected directory open EISDIR') as NodeJS.ErrnoException;
        error.code = 'EISDIR';
        throw error;
      }
      return originalOpen(file, flags as never, mode as never);
    }) as typeof fs.openSync;

    assert.throws(
      () => atomicWriteFile(target, '{"phase":"published"}'),
      (error: unknown) => error instanceof Error &&
        error.name === 'AtomicWriteCommitUncertainError' &&
        (error as NodeJS.ErrnoException).code === 'COMMIT_UNCERTAIN' &&
        (error as Error & { phase?: string }).phase === 'directory-open'
    );
    assert.equal(injected, true);
    assert.equal(fs.readFileSync(target, 'utf8'), '{"phase":"published"}');
  } finally {
    fs.openSync = originalOpen;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('AT-141: unexpected directory-fsync EBADF after rename is commit uncertainty', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-atomic-dir-fsync-ebadf-'));
  const target = path.join(root, 'state.json');
  const originalFsync = fs.fsyncSync;
  let injected = false;
  try {
    fs.fsyncSync = ((fd: number) => {
      if (!injected && fs.fstatSync(fd).isDirectory()) {
        injected = true;
        const error = new Error('Injected directory fsync EBADF') as NodeJS.ErrnoException;
        error.code = 'EBADF';
        throw error;
      }
      return originalFsync(fd);
    }) as typeof fs.fsyncSync;

    assert.throws(
      () => atomicWriteFile(target, '{"phase":"published"}'),
      (error: unknown) => error instanceof Error &&
        error.name === 'AtomicWriteCommitUncertainError' &&
        (error as NodeJS.ErrnoException).code === 'COMMIT_UNCERTAIN' &&
        (error as Error & { phase?: string }).phase === 'directory-fsync'
    );
    assert.equal(injected, true);
    assert.equal(fs.readFileSync(target, 'utf8'), '{"phase":"published"}');
  } finally {
    fs.fsyncSync = originalFsync;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
