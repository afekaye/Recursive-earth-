import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RecursiveEarthStore } from '../server/store';

function makePaths() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-missing-primary-'));
  const dataFile = path.join(root, '.recursive-earth-state.json');
  const backupRoot = path.join(root, 'backups');
  const localBackupDir = path.join(backupRoot, 'local');
  const lastGoodFile = `${dataFile}.last-good`;
  fs.mkdirSync(localBackupDir, { recursive: true });
  return { root, dataFile, backupRoot, localBackupDir, lastGoodFile };
}

test('missing primary with corrupt last-good and invalid backup evidence fails closed without overwriting evidence', () => {
  const paths = makePaths();
  try {
    fs.writeFileSync(paths.lastGoodFile, '{ truncated last-good');
    const invalidManifestPath = path.join(paths.localBackupDir, 'bk_invalid.manifest.json');
    const invalidManifest = JSON.stringify({
      id: 'bk_invalid',
      archive_filename: '../../outside-victim.json.gz',
      archive_sha256: 'not-a-valid-checksum',
      state_sha256: 'not-a-valid-checksum',
    });
    fs.writeFileSync(invalidManifestPath, invalidManifest);
    const outsideVictim = path.join(paths.root, 'outside-victim.json.gz');
    fs.writeFileSync(outsideVictim, 'keep-this-evidence');

    const store = new RecursiveEarthStore({
      dataFile: paths.dataFile,
      backupRoot: paths.backupRoot,
    });
    const internals = store as unknown as { persistenceBlockedOnCorruption: boolean };

    assert.equal(internals.persistenceBlockedOnCorruption, true);
    assert.equal(fs.existsSync(paths.dataFile), false, 'fresh primary must not be written');
    assert.equal(fs.existsSync(paths.lastGoodFile), false, 'invalid last-good should be quarantined first');
    assert.equal(fs.readFileSync(invalidManifestPath, 'utf8'), invalidManifest);
    assert.equal(fs.readFileSync(outsideVictim, 'utf8'), 'keep-this-evidence');

    const quarantineDir = path.join(paths.backupRoot, 'quarantine');
    const quarantined = fs.readdirSync(quarantineDir).filter((name) => name.startsWith('state-corrupt-') && !name.endsWith('.meta.json'));
    assert.equal(quarantined.length, 1);
    const quarantinedBytes = fs.readFileSync(path.join(quarantineDir, quarantined[0]));
    assert.equal(quarantinedBytes.toString('utf8'), '{ truncated last-good');
  } finally {
    fs.rmSync(paths.root, { recursive: true, force: true });
  }
});

test('missing primary with invalid backup evidence but no last-good also fails closed', () => {
  const paths = makePaths();
  try {
    const invalidManifestPath = path.join(paths.localBackupDir, 'unreadable.manifest.json');
    fs.writeFileSync(invalidManifestPath, '{ invalid manifest');

    const store = new RecursiveEarthStore({
      dataFile: paths.dataFile,
      backupRoot: paths.backupRoot,
    });
    const internals = store as unknown as { persistenceBlockedOnCorruption: boolean };

    assert.equal(internals.persistenceBlockedOnCorruption, true);
    assert.equal(fs.existsSync(paths.dataFile), false);
    assert.equal(fs.existsSync(paths.lastGoodFile), false);
    assert.equal(fs.readFileSync(invalidManifestPath, 'utf8'), '{ invalid manifest');
  } finally {
    fs.rmSync(paths.root, { recursive: true, force: true });
  }
});

test('a true first launch with no recovery evidence still seeds initial state', () => {
  const paths = makePaths();
  try {
    const store = new RecursiveEarthStore({
      dataFile: paths.dataFile,
      backupRoot: paths.backupRoot,
    });
    const internals = store as unknown as { persistenceBlockedOnCorruption: boolean };

    assert.equal(internals.persistenceBlockedOnCorruption, false);
    assert.equal(fs.existsSync(paths.dataFile), true);
    assert.equal(fs.existsSync(paths.lastGoodFile), true);
    assert.ok(store.listUsersForOwner().some((user) => user.role === 'owner'));
  } finally {
    fs.rmSync(paths.root, { recursive: true, force: true });
  }
});

test('failure to quarantine last-good prevents fresh primary and shadow writes', () => {
  const paths = makePaths();
  try {
    fs.writeFileSync(paths.lastGoodFile, 'preserve-me');
    fs.writeFileSync(path.join(paths.backupRoot, 'quarantine'), 'blocking-file');

    const store = new RecursiveEarthStore({
      dataFile: paths.dataFile,
      backupRoot: paths.backupRoot,
    });
    const internals = store as unknown as { persistenceBlockedOnCorruption: boolean };

    assert.equal(internals.persistenceBlockedOnCorruption, true);
    assert.equal(fs.existsSync(paths.dataFile), false);
    assert.equal(fs.readFileSync(paths.lastGoodFile, 'utf8'), 'preserve-me');
  } finally {
    fs.rmSync(paths.root, { recursive: true, force: true });
  }
});
