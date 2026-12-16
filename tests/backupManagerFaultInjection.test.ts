import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createBackupBundle,
  listBackupManifests,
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
    const originalManifestBytes = fs.readFileSync(path.join(f.backupDir, `${manifest.id}.manifest.json`));
    fs.writeFileSync(archivePath, Buffer.from('truncated-gzip-payload'));

    const report = verifyBackupRestorability(manifest.id, f.backupDir);
    assert.equal(report.valid_and_recoverable, false);
    assert.equal(report.archive_checksum_ok, false);
    assert.deepEqual(
      fs.readFileSync(path.join(f.backupDir, `${manifest.id}.manifest.json`)),
      originalManifestBytes
    );
  } finally {
    f.cleanup();
  }
});
