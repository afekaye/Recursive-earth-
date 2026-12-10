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

function makeBackup(backupDir: string) {
  return createBackupBundle({
    state: { fixture: 'retention-test' },
    trigger: 'manual_owner',
    actorEmail: 'owner@example.test',
    backupDir,
    reason: 'Automated retention regression fixture',
  });
}

function withTempDirectory(run: (root: string, backupDir: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-backup-retention-'));
  const backupDir = path.join(root, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  try {
    run(root, backupDir);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('retention rejects a traversal filename and preserves the outside file and malformed evidence', () => {
  withTempDirectory((root, backupDir) => {
    const outsideVictim = path.join(root, 'outside-victim.json.gz');
    fs.writeFileSync(outsideVictim, 'preserve-this-file');

    const oldest = makeBackup(backupDir);
    for (let index = 0; index < 49; index += 1) makeBackup(backupDir);

    const manifestPath = path.join(backupDir, `${oldest.id}.manifest.json`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    manifest.created_at = '1900-01-01T00:00:00.000Z';
    manifest.archive_filename = '../outside-victim.json.gz';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const originalArchive = path.join(backupDir, `${oldest.id}.json.gz`);
    assert.equal(fs.existsSync(originalArchive), true);

    // The second new backup crosses the 50-valid-manual-backup threshold.
    makeBackup(backupDir);
    makeBackup(backupDir);

    assert.equal(fs.readFileSync(outsideVictim, 'utf8'), 'preserve-this-file');
    assert.equal(fs.existsSync(manifestPath), true, 'invalid manifest evidence must not be deleted');
    assert.equal(fs.existsSync(originalArchive), true, 'archive paired with invalid evidence must be preserved');
    assert.equal(
      listBackupManifests(backupDir).some((entry) => entry.id === oldest.id),
      false,
      'invalid manifest must not participate in retention ordering'
    );

    const verification = verifyBackupRestorability(oldest.id, backupDir);
    assert.equal(verification.valid_and_recoverable, false);
    assert.equal(verification.manifest_ok, false);
    assert.ok(verification.errors.some((error) => error.includes('archive filename')));
  });
});

test('normal manual-backup retention still caps valid backups at fifty', () => {
  withTempDirectory((_root, backupDir) => {
    for (let index = 0; index < 51; index += 1) makeBackup(backupDir);

    const retained = listBackupManifests(backupDir);
    assert.equal(retained.length, 50);
    for (const manifest of retained) {
      assert.equal(fs.existsSync(path.join(backupDir, manifest.archive_filename)), true);
      assert.equal(fs.existsSync(path.join(backupDir, `${manifest.id}.manifest.json`)), true);
    }

    const sidecars = fs.readdirSync(backupDir).filter((name) => name.endsWith('.manifest.json'));
    assert.equal(sidecars.length, 50);
  });
});
