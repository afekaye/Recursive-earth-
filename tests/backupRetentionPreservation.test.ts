import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { atomicCreateFile, createBackupBundle, fsyncDirectoryEntry, listBackupManifests, readVerifiedBackupState, verifyBackupRestorability } from '../server/backupManager.ts';
import type { BackupTriggerKind } from '../src/types/recursiveEarth.ts';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-backup-preservation-'));
  return {
    root,
    backupDir: path.join(root, 'backups'),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function state() {
  return {
    users: [{ id: 'owner-1', role: 'owner', email: 'owner@example.test' }],
    sectors: [{ id: 'sector-1' }],
    descendants: [],
    audit_logs: [],
  };
}

function restorableState() {
  return {
    users: [{ id: 'owner-1', role: 'owner', email: 'owner@example.test' }],
    policies: {},
    sectors: [{ id: 'sector-1' }],
    descendants: [],
    audit_logs: [],
  };
}

function isObjectState(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

async function createMany(backupDir: string, trigger: BackupTriggerKind, count: number) {
  const manifests = [];
  for (let i = 0; i < count; i++) {
    manifests.push(createBackupBundle({
      state: state(),
      trigger,
      actorEmail: 'owner@example.test',
      backupDir,
      reason: `append-only retention regression fixture ${trigger} ${i}`,
    }));
    // IDs include a timestamp; keep fixtures distinct even on a fast filesystem.
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  return manifests;
}

function assertAllPairsRemain(backupDir: string, manifests: ReturnType<typeof createBackupBundle>[]) {
  const listed = listBackupManifests(backupDir);
  assert.equal(listed.length, manifests.length, 'every manifest must remain listed');
  for (const manifest of manifests) {
    const archivePath = path.join(backupDir, manifest.archive_filename);
    const manifestPath = path.join(backupDir, `${manifest.id}.manifest.json`);
    assert.equal(fs.existsSync(archivePath), true, `archive ${manifest.id} must remain`);
    assert.equal(fs.existsSync(manifestPath), true, `manifest ${manifest.id} must remain`);
    assert.equal(fs.readFileSync(archivePath).length, manifest.compressed_bytes);
  }
}

test('manual backups remain intact beyond the former 50-backup pruning threshold', async () => {
  const box = fixture();
  try {
    const manifests = await createMany(box.backupDir, 'manual_owner', 51);
    const firstArchive = path.join(box.backupDir, manifests[0].archive_filename);
    const firstManifest = path.join(box.backupDir, `${manifests[0].id}.manifest.json`);
    const archiveDigestBefore = fs.readFileSync(firstArchive);
    const manifestDigestBefore = fs.readFileSync(firstManifest);

    assertAllPairsRemain(box.backupDir, manifests);
    assert.deepEqual(fs.readFileSync(firstArchive), archiveDigestBefore);
    assert.deepEqual(fs.readFileSync(firstManifest), manifestDigestBefore);
  } finally {
    box.cleanup();
  }
});

test('pre-operation backups remain intact beyond the former 80-backup pruning threshold', async () => {
  const box = fixture();
  try {
    const manifests = await createMany(box.backupDir, 'pre_policy_update', 81);
    const firstArchive = path.join(box.backupDir, manifests[0].archive_filename);
    const firstManifest = path.join(box.backupDir, `${manifests[0].id}.manifest.json`);
    const archiveDigestBefore = fs.readFileSync(firstArchive);
    const manifestDigestBefore = fs.readFileSync(firstManifest);

    assertAllPairsRemain(box.backupDir, manifests);
    assert.deepEqual(fs.readFileSync(firstArchive), archiveDigestBefore);
    assert.deepEqual(fs.readFileSync(firstManifest), manifestDigestBefore);
  } finally {
    box.cleanup();
  }
});


test('atomic backup file creation refuses to overwrite an existing archive or manifest path', () => {
  const box = fixture();
  try {
    const target = path.join(box.backupDir, 'existing-backup.json.gz');
    fs.mkdirSync(box.backupDir, { recursive: true });
    fs.writeFileSync(target, 'original-backup-bytes');

    assert.throws(
      () => atomicCreateFile(target, 'replacement-backup-bytes'),
      (error: unknown) => Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST'),
      'publishing to an existing path must fail with EEXIST',
    );
    assert.equal(
      fs.readFileSync(target, 'utf8'),
      'original-backup-bytes',
      'existing backup bytes must remain unchanged after a collision',
    );
  } finally {
    box.cleanup();
  }
});

test('atomic backup file creation publishes new content without a temporary-file residue', () => {
  const box = fixture();
  try {
    const target = path.join(box.backupDir, 'new-backup.json.gz');
    atomicCreateFile(target, 'new-backup-bytes');

    assert.equal(fs.readFileSync(target, 'utf8'), 'new-backup-bytes');
    assert.deepEqual(fs.readdirSync(box.backupDir), ['new-backup.json.gz']);
  } finally {
    box.cleanup();
  }
});


test('directory fsync fails closed on unsupported operations and propagates real durability errors', () => {
  const box = fixture();
  try {
    assert.throws(
      () => fsyncDirectoryEntry(box.root, () => {
        throw Object.assign(new Error('directory fsync unsupported'), { code: 'EINVAL' });
      }),
      (error: unknown) => Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'DIR_FSYNC_UNSUPPORTED'),
      'known unsupported directory fsync must fail closed',
    );
    assert.throws(
      () => fsyncDirectoryEntry(box.root, () => {
        throw Object.assign(new Error('disk I/O failure'), { code: 'EIO' });
      }),
      (error: unknown) => Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'EIO'),
      'real I/O errors must propagate',
    );
    assert.throws(
      () => fsyncDirectoryEntry(box.root, () => {
        throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
      }),
      (error: unknown) => Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOSPC'),
      'capacity errors must propagate',
    );
  } finally {
    box.cleanup();
  }
});

test('directory fsync succeeds on the active filesystem when supported', () => {
  const box = fixture();
  try {
    assert.doesNotThrow(() => fsyncDirectoryEntry(box.root));
  } finally {
    box.cleanup();
  }
});


test('backup verification never mutates the original manifest bytes', () => {
  const box = fixture();
  try {
    const manifest = createBackupBundle({
      state: state(), trigger: 'manual_owner', actorEmail: 'owner@example.test',
      backupDir: box.backupDir, reason: 'immutable manifest regression',
    });
    const manifestPath = path.join(box.backupDir, `${manifest.id}.manifest.json`);
    const before = fs.readFileSync(manifestPath);
    verifyBackupRestorability(manifest.id, box.backupDir);
    const after = fs.readFileSync(manifestPath);
    assert.deepEqual(after, before, 'verification must not rewrite the manifest');
  } finally {
    box.cleanup();
  }
});

test('manifest listing and verification reject symlinked manifest files', () => {
  const box = fixture();
  try {
    const manifest = createBackupBundle({
      state: state(), trigger: 'manual_owner', actorEmail: 'owner@example.test',
      backupDir: box.backupDir, reason: 'manifest symlink regression',
    });
    const manifestPath = path.join(box.backupDir, `${manifest.id}.manifest.json`);
    const external = path.join(box.root, 'external.manifest.json');
    fs.writeFileSync(external, fs.readFileSync(manifestPath));
    fs.unlinkSync(manifestPath);
    fs.symlinkSync(external, manifestPath);
    assert.equal(listBackupManifests(box.backupDir).some(item => item.id === manifest.id), false);
    const report = verifyBackupRestorability(manifest.id, box.backupDir);
    assert.equal(report.valid_and_recoverable, false);
  } finally {
    box.cleanup();
  }
});

test('backup verification rejects symlinked archives and traversal identifiers', () => {
  const box = fixture();
  try {
    const manifest = createBackupBundle({
      state: state(), trigger: 'manual_owner', actorEmail: 'owner@example.test',
      backupDir: box.backupDir, reason: 'archive symlink regression',
    });
    const archivePath = path.join(box.backupDir, manifest.archive_filename);
    const external = path.join(box.root, 'external.archive.gz');
    fs.writeFileSync(external, fs.readFileSync(archivePath));
    fs.unlinkSync(archivePath);
    fs.symlinkSync(external, archivePath);
    assert.equal(verifyBackupRestorability(manifest.id, box.backupDir).valid_and_recoverable, false);
    assert.equal(verifyBackupRestorability('../outside', box.backupDir).valid_and_recoverable, false);
  } finally {
    box.cleanup();
  }
});

test('verified restore consumes the exact bytes that passed verification (TOCTOU regression)', () => {
  const box = fixture();
  const originalState = restorableState();
  const manifest = createBackupBundle({
    state: originalState,
    trigger: 'manual_owner',
    actorEmail: 'owner@example.test',
    backupDir: box.backupDir,
    reason: 'single verified snapshot regression',
  });
  const manifestPath = path.join(box.backupDir, `${manifest.id}.manifest.json`);
  const archivePath = path.join(box.backupDir, manifest.archive_filename);
  const fsAny = fs as any;
  const originalReadFileSync = fsAny.readFileSync;
  let substitutedBetweenVerificationAndReturn = false;

  try {
    // The verifier reads the reconstructed temp file after it has already
    // captured the manifest and archive. Swap both path entries at that exact
    // point: a verify-then-reopen implementation would consume these bad bytes.
    fsAny.readFileSync = function (...args: any[]) {
      const result = originalReadFileSync.apply(fsAny, args);
      if (
        !substitutedBetweenVerificationAndReturn &&
        typeof args[0] === 'string' &&
        path.basename(args[0]) === 'restored-state.json'
      ) {
        substitutedBetweenVerificationAndReturn = true;
        fs.writeFileSync(manifestPath, '{"id":"substituted"}');
        fs.writeFileSync(archivePath, 'substituted archive bytes');
      }
      return result;
    };

    const loaded = readVerifiedBackupState(manifest.id, box.backupDir, isObjectState, originalState);
    assert.equal(substitutedBetweenVerificationAndReturn, true, 'test must replace disk paths after capture');
    assert.ok(loaded, 'verified in-memory snapshot must remain usable after path substitution');
    assert.deepEqual(loaded.state, originalState);
  } finally {
    fsAny.readFileSync = originalReadFileSync;
    box.cleanup();
  }
});

test('pre-operation backup matches the state captured before its post-write audit event', () => {
  const box = fixture();
  try {
    const stateAtBackupTime = {
      ...restorableState(),
      audit_logs: [] as Array<{ id: string; created_at: string; event_type: string }>,
    };
    const manifest = createBackupBundle({
      state: stateAtBackupTime,
      trigger: 'pre_encrypted_import_restore',
      actorEmail: 'owner@example.test',
      backupDir: box.backupDir,
      reason: 'pre-restore audit ordering regression',
    });

    // createPreOperationBackup appends BACKUP_PRE_OP_CREATED only after the
    // archive is published. The backup must match the pre-write snapshot,
    // not the live object after that subsequent audit mutation.
    stateAtBackupTime.audit_logs.push({
      id: 'backup-created-audit',
      created_at: new Date().toISOString(),
      event_type: 'BACKUP_PRE_OP_CREATED',
    });

    const verified = readVerifiedBackupState(
      manifest.id,
      box.backupDir,
      isObjectState,
      restorableState()
    );
    assert.ok(verified, 'the exact state serialized before the audit append must verify');
    assert.deepEqual(verified.state, restorableState());

    const postAuditState = stateAtBackupTime;
    assert.equal(
      readVerifiedBackupState(manifest.id, box.backupDir, isObjectState, postAuditState),
      null,
      'the later audit-mutated live state must not be mistaken for the bytes in the backup'
    );
  } finally {
    box.cleanup();
  }
});

test('verified restore rejects a pre-restore snapshot that differs from the expected live state', () => {
  const box = fixture();
  try {
    const originalState = restorableState();
    const manifest = createBackupBundle({
      state: originalState,
      trigger: 'pre_encrypted_import_restore',
      actorEmail: 'owner@example.test',
      backupDir: box.backupDir,
      reason: 'pre-restore exact-state regression',
    });
    const changedExpectedState = { ...originalState, owner_email: 'different@example.test' };
    const loaded = readVerifiedBackupState(
      manifest.id,
      box.backupDir,
      isObjectState,
      changedExpectedState
    );
    assert.equal(loaded, null, 'pre-restore backup must match the exact expected live-state snapshot');
  } finally {
    box.cleanup();
  }
});

test('verified restore refuses a corrupted archive rather than returning unverified state', () => {
  const box = fixture();
  try {
    const manifest = createBackupBundle({
      state: restorableState(),
      trigger: 'manual_owner',
      actorEmail: 'owner@example.test',
      backupDir: box.backupDir,
      reason: 'corrupt archive snapshot regression',
    });
    fs.writeFileSync(path.join(box.backupDir, manifest.archive_filename), 'corrupted archive bytes');
    const loaded = readVerifiedBackupState(manifest.id, box.backupDir, isObjectState);
    assert.equal(loaded, null);
  } finally {
    box.cleanup();
  }
});
