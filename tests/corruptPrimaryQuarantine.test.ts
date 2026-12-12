import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RecursiveEarthStore } from '../server/store';

function createStorePaths() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-primary-quarantine-'));
  return {
    root,
    dataFile: path.join(root, '.recursive-earth-state.json'),
    backupRoot: path.join(root, 'backups'),
  };
}

test('valid recovery does not overwrite corrupt primary when quarantine fails', () => {
  const paths = createStorePaths();
  try {
    const initial = new RecursiveEarthStore({ dataFile: paths.dataFile, backupRoot: paths.backupRoot });
    const ownerBefore = initial.listUsersForOwner().find((user) => user.role === 'owner');
    assert.ok(ownerBefore);

    const corruptPrimary = '{ truncated primary state evidence';
    fs.writeFileSync(paths.dataFile, corruptPrimary);
    const lastGoodBefore = fs.readFileSync(`${paths.dataFile}.last-good`);
    fs.mkdirSync(paths.backupRoot, { recursive: true });
    fs.writeFileSync(path.join(paths.backupRoot, 'quarantine'), 'blocking-file');

    const recovered = new RecursiveEarthStore({ dataFile: paths.dataFile, backupRoot: paths.backupRoot });
    const internals = recovered as unknown as { persistenceBlockedOnCorruption: boolean };

    assert.equal(internals.persistenceBlockedOnCorruption, true);
    assert.equal(fs.readFileSync(paths.dataFile, 'utf8'), corruptPrimary);
    assert.deepEqual(fs.readFileSync(`${paths.dataFile}.last-good`), lastGoodBefore);
    assert.ok(recovered.listUsersForOwner().some((user) => user.id === ownerBefore.id));
  } finally {
    fs.rmSync(paths.root, { recursive: true, force: true });
  }
});

test('successful quarantine allows verified recovery to restore the primary state', () => {
  const paths = createStorePaths();
  try {
    const initial = new RecursiveEarthStore({ dataFile: paths.dataFile, backupRoot: paths.backupRoot });
    const ownerBefore = initial.listUsersForOwner().find((user) => user.role === 'owner');
    assert.ok(ownerBefore);

    const corruptPrimary = '{ truncated primary state evidence';
    fs.writeFileSync(paths.dataFile, corruptPrimary);

    const recovered = new RecursiveEarthStore({ dataFile: paths.dataFile, backupRoot: paths.backupRoot });
    const internals = recovered as unknown as { persistenceBlockedOnCorruption: boolean };
    assert.equal(internals.persistenceBlockedOnCorruption, false);

    const primary = JSON.parse(fs.readFileSync(paths.dataFile, 'utf8')) as { users: Array<{ id: string; role: string }> };
    assert.ok(primary.users.some((user) => user.id === ownerBefore.id && user.role === 'owner'));

    const quarantineDir = path.join(paths.backupRoot, 'quarantine');
    const quarantinedPayloads = fs.readdirSync(quarantineDir).filter(
      (name) => name.startsWith('state-corrupt-') && !name.endsWith('.meta.json')
    );
    assert.equal(quarantinedPayloads.length, 1);
    assert.equal(fs.readFileSync(path.join(quarantineDir, quarantinedPayloads[0]), 'utf8'), corruptPrimary);
  } finally {
    fs.rmSync(paths.root, { recursive: true, force: true });
  }
});
