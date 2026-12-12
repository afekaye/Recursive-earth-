import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EcosystemSector, EcosystemUser, PlatformPolicies } from '../src/types/recursiveEarth.ts';

const singletonSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 're-policy-sector-backup-gate-'));
process.env.RECURSIVE_EARTH_DATA_FILE = path.join(singletonSandbox, 'state.json');
process.env.RECURSIVE_EARTH_BACKUP_ROOT = path.join(singletonSandbox, 'backups');
const { RecursiveEarthStore } = await import('../server/store.ts');
test.after(() => fs.rmSync(singletonSandbox, { recursive: true, force: true }));

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-policy-sector-case-'));
  const store = new RecursiveEarthStore({
    dataFile: path.join(dir, 'state.json'),
    backupRoot: path.join(dir, 'backups'),
  });
  Object.defineProperty(store, 'createPreOperationBackup', {
    configurable: true,
    value: () => null,
  });
  return { store, dir };
}

function internalState(store: InstanceType<typeof RecursiveEarthStore>) {
  return (store as unknown as {
    state: {
      users: EcosystemUser[];
      sectors: EcosystemSector[];
      policies: PlatformPolicies;
      hardware_profiles: Array<{ status: string }>;
    };
  }).state;
}

test('global policy update throws and preserves policies and hardware profiles when mandatory backup fails', () => {
  const { store, dir } = makeStore();
  try {
    const state = internalState(store);
    const owner = state.users.find(user => user.role === 'owner');
    assert.ok(owner);
    const policiesBefore = structuredClone(state.policies);
    const hardwareBefore = structuredClone(state.hardware_profiles);

    assert.throws(
      () => store.updatePolicies({ allow_quantum_hardware_connectors: true }, owner),
      /mandatory pre-operation safety backup could not be created/i,
    );
    assert.deepEqual(state.policies, policiesBefore);
    assert.deepEqual(state.hardware_profiles, hardwareBefore);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sector governance update returns null and preserves sector when mandatory backup fails', () => {
  const { store, dir } = makeStore();
  try {
    const state = internalState(store);
    const owner = state.users.find(user => user.role === 'owner');
    const sector = state.sectors[0];
    assert.ok(owner);
    assert.ok(sector);
    const before = structuredClone(sector);

    const result = store.updateSector(sector.id, { status: 'archived' }, owner);
    assert.equal(result, null);
    assert.deepEqual(sector, before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
