import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import test from 'node:test';
import {
  createBackupBundle,
  gunzipBackupArchive,
  listBackupManifests,
  MAX_BACKUP_ARCHIVE_PLAINTEXT_BYTES,
  readVerifiedBackupState,
  verifyBackupRestorability,
} from '../server/backupManager';

test('backup decompression helper enforces a caller-lowered output ceiling', () => {
  const compressed = zlib.gzipSync(Buffer.alloc(4096, 0x61));
  assert.throws(
    () => gunzipBackupArchive(compressed, 1024),
    /larger than|output|buffer/i
  );
  assert.deepEqual(
    gunzipBackupArchive(zlib.gzipSync(Buffer.from('small backup')), 1024),
    Buffer.from('small backup')
  );
  assert.throws(
    () => gunzipBackupArchive(compressed, MAX_BACKUP_ARCHIVE_PLAINTEXT_BYTES + 1),
    /safety ceiling/
  );
});

test('backup verification and recovery share the bounded decompressor', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-backup-decompression-'));
  const backupDir = path.join(root, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  try {
    const manifest = createBackupBundle({
      state: { users: [{ role: 'owner', email: 'owner@example.test' }], sectors: ['core'], descendants: [], audit_logs: [], policies: {} },
      trigger: 'manual_owner',
      actorEmail: 'owner@example.test',
      backupDir,
      reason: 'Bounded decompression test',
    });
    assert.equal(listBackupManifests(backupDir).some((entry) => entry.id === manifest.id), true);
    const verified = verifyBackupRestorability(manifest.id, backupDir);
    assert.equal(verified.valid_and_recoverable, true);
    const loaded = readVerifiedBackupState(manifest.id, backupDir, (value): value is Record<string, unknown> =>
      !!value && typeof value === 'object' && !Array.isArray(value)
    );
    assert.ok(loaded);
    assert.deepEqual(loaded.state, {
      users: [{ role: 'owner', email: 'owner@example.test' }],
      sectors: ['core'],
      descendants: [],
      audit_logs: [],
      policies: {},
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
