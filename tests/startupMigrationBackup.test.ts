import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RecursiveEarthStore } from '../server/store';
import { listBackupManifests } from '../server/backupManager';

function createMigrationPaths() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-startup-migration-'));
  const dataFile = path.join(root, '.recursive-earth-state.json');
  const backupRoot = path.join(root, 'backups');
  return { root, dataFile, backupRoot, localBackupDir: path.join(backupRoot, 'local') };
}

function removeConnectionChannels(dataFile: string): string {
  const state = JSON.parse(fs.readFileSync(dataFile, 'utf8')) as Record<string, unknown>;
  delete state.connection_channels;
  const serialized = JSON.stringify(state, null, 2);
  fs.writeFileSync(dataFile, serialized);
  return serialized;
}

test('startup migration does not persist when the required pre-migration backup fails', () => {
  const paths = createMigrationPaths();
  try {
    const initial = new RecursiveEarthStore({ dataFile: paths.dataFile, backupRoot: paths.backupRoot });
    assert.ok(initial.listUsersForOwner().some((user) => user.role === 'owner'));
    const lastGoodBefore = fs.readFileSync(`${paths.dataFile}.last-good`);
    const primaryBefore = removeConnectionChannels(paths.dataFile);

    fs.mkdirSync(paths.backupRoot, { recursive: true });
    fs.writeFileSync(paths.localBackupDir, 'backup-directory-blocked');

    const migrated = new RecursiveEarthStore({ dataFile: paths.dataFile, backupRoot: paths.backupRoot });
    const internals = migrated as unknown as {
      persistenceBlockedOnCorruption: boolean;
      lastPersistError: string | null;
      state: { connection_channels?: unknown[] };
    };

    assert.equal(internals.persistenceBlockedOnCorruption, true);
    assert.match(internals.lastPersistError || '', /pre-migration backup failed/i);
    assert.equal(Array.isArray(internals.state.connection_channels), true, 'migrated view remains available in memory');
    assert.equal(fs.readFileSync(paths.dataFile, 'utf8'), primaryBefore, 'primary must remain byte-for-byte unchanged');
    assert.deepEqual(fs.readFileSync(`${paths.dataFile}.last-good`), lastGoodBefore);
    assert.equal(fs.readFileSync(paths.localBackupDir, 'utf8'), 'backup-directory-blocked');
  } finally {
    fs.rmSync(paths.root, { recursive: true, force: true });
  }
});

test('startup migration persists only after its pre-migration backup is created', () => {
  const paths = createMigrationPaths();
  try {
    const initial = new RecursiveEarthStore({ dataFile: paths.dataFile, backupRoot: paths.backupRoot });
    assert.ok(initial.listUsersForOwner().some((user) => user.role === 'owner'));
    removeConnectionChannels(paths.dataFile);

    const migrated = new RecursiveEarthStore({ dataFile: paths.dataFile, backupRoot: paths.backupRoot });
    const internals = migrated as unknown as { persistenceBlockedOnCorruption: boolean };
    assert.equal(internals.persistenceBlockedOnCorruption, false);

    const persisted = JSON.parse(fs.readFileSync(paths.dataFile, 'utf8')) as Record<string, unknown>;
    assert.equal(Array.isArray(persisted.connection_channels), true);
    const backups = listBackupManifests(paths.localBackupDir);
    assert.equal(backups.length, 1);
    assert.equal(backups[0].trigger, 'pre_startup_migration');
  } finally {
    fs.rmSync(paths.root, { recursive: true, force: true });
  }
});
