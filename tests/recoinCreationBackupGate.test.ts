import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EcosystemUser } from '../src/types/recursiveEarth.ts';

const singletonSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 're-recoin-creation-backup-gate-'));
process.env.RECURSIVE_EARTH_DATA_FILE = path.join(singletonSandbox, 'state.json');
process.env.RECURSIVE_EARTH_BACKUP_ROOT = path.join(singletonSandbox, 'backups');
const { RecursiveEarthStore } = await import('../server/store.ts');
test.after(() => fs.rmSync(singletonSandbox, { recursive: true, force: true }));

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-recoin-creation-case-'));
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
      creation_overrides?: Record<string, unknown>;
      game_modules: Array<Record<string, unknown> & { id: string }>;
      os_profiles: Array<Record<string, unknown>>;
      descendants: Array<Record<string, unknown>>;
    };
  }).state;
}

test('RECOIN policy update throws and preserves policy when mandatory backup fails', () => {
  const { store, dir } = makeStore();
  try {
    const state = internalState(store);
    const owner = state.users.find(user => user.role === 'owner');
    assert.ok(owner);
    const before = structuredClone(store.getRecoinState().policy);

    assert.throws(
      () => store.updateRecoinPolicy({ enabled: !before.enabled }, owner),
      /mandatory pre-operation safety backup could not be created/i,
    );
    assert.deepEqual(store.getRecoinState().policy, before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Creation Registry lifecycle update aborts without changing linked records when mandatory backup fails', () => {
  const { store, dir } = makeStore();
  try {
    const state = internalState(store);
    const owner = state.users.find(user => user.role === 'owner');
    assert.ok(owner);
    const sourceId = state.game_modules[0]?.id ?? 'synthetic-creation-id';
    const before = {
      creation_overrides: structuredClone(state.creation_overrides ?? {}),
      game_modules: structuredClone(state.game_modules),
      os_profiles: structuredClone(state.os_profiles),
      descendants: structuredClone(state.descendants),
    };

    const result = store.updateCreationLifecycle(sourceId, 'quarantine', owner);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /mandatory pre-operation safety backup could not be created/i);
    assert.deepEqual(state.creation_overrides ?? {}, before.creation_overrides);
    assert.deepEqual(state.game_modules, before.game_modules);
    assert.deepEqual(state.os_profiles, before.os_profiles);
    assert.deepEqual(state.descendants, before.descendants);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
