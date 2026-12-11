import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RecursiveEarthStore } from '../server/store.ts';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-game-persistence-'));
  const dataFile = path.join(root, '.recursive-earth-state.json');
  const store = new RecursiveEarthStore({
    dataFile,
    backupRoot: path.join(root, 'backups'),
  });
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  return { root, dataFile, store, owner };
}

function injectPrimaryRenameFailure<T>(dataFile: string, action: () => T): { result: T; injected: boolean } {
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected GAME-SECTOR persistence failure') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(oldPath, newPath);
    }) as typeof fs.renameSync;
    return { result: action(), injected };
  } finally {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
  }
}

function assertRolledBack(stateAfter: unknown, stateBefore: unknown) {
  const after = structuredClone(stateAfter) as { audit_logs: Array<{ event_type: string }> };
  const before = structuredClone(stateBefore) as { audit_logs: Array<{ event_type: string }> };
  after.audit_logs = after.audit_logs.filter((entry) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED');
  assert.deepEqual(after, before, 'uncommitted GAME-SECTOR state and success audit must be rolled back');
}

test('AT-62: GAME-SECTOR module creation rolls back on local persistence failure', () => {
  const f = fixture();
  try {
    const internals = f.store as unknown as { state: unknown };
    const beforeState = structuredClone(internals.state);
    const beforeDisk = fs.readFileSync(f.dataFile);
    const attempt = injectPrimaryRenameFailure(f.dataFile, () => f.store.createGameModule({
      name: 'AT-62 failure fixture',
      genre: 'ecosystem_sim',
      description: 'Isolated persistence failure test.',
      ecosystem_face: 'positive',
      parent_module_id: null,
    }, f.owner));
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    assertRolledBack(internals.state, beforeState);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-63: GAME-SECTOR play counters, score and session roll back on local persistence failure', () => {
  const f = fixture();
  try {
    const created = f.store.createGameModule({
      name: 'AT-63 play fixture',
      genre: 'ecosystem_sim',
      description: 'Isolated persistence failure test.',
      ecosystem_face: 'positive',
      parent_module_id: null,
    }, f.owner);
    assert.equal(created.ok, true);
    const internals = f.store as unknown as { state: unknown };
    const beforeState = structuredClone(internals.state);
    const beforeDisk = fs.readFileSync(f.dataFile);
    const attempt = injectPrimaryRenameFailure(f.dataFile, () =>
      f.store.recordGamePlay(created.module!.id, 900, 4, 'verified_win', f.owner)
    );
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    assertRolledBack(internals.state, beforeState);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-64: GAME-SECTOR governance rolls back on local persistence failure', () => {
  const f = fixture();
  try {
    const created = f.store.createGameModule({
      name: 'AT-64 governance fixture',
      genre: 'ecosystem_sim',
      description: 'Isolated persistence failure test.',
      ecosystem_face: 'positive',
      parent_module_id: null,
    }, f.owner);
    assert.equal(created.ok, true);
    const internals = f.store as unknown as { state: unknown };
    const beforeState = structuredClone(internals.state);
    const beforeDisk = fs.readFileSync(f.dataFile);
    const attempt = injectPrimaryRenameFailure(f.dataFile, () =>
      f.store.updateGameModuleGovernance(created.module!.id, { status: 'paused' }, f.owner)
    );
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    assertRolledBack(internals.state, beforeState);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-65: OS profile registration rolls back on local persistence failure', () => {
  const f = fixture();
  try {
    const internals = f.store as unknown as { state: unknown };
    const beforeState = structuredClone(internals.state);
    const beforeDisk = fs.readFileSync(f.dataFile);
    const attempt = injectPrimaryRenameFailure(f.dataFile, () => f.store.registerOsProfile({
      name: 'AT-65 failure fixture',
      architecture_kind: 'desktop',
      os_family: 'Test OS',
      sandbox_mode: 'strict_container',
      capabilities: ['read_only_telemetry'],
      notes: 'Isolated persistence failure test.',
    }, f.owner));
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    assertRolledBack(internals.state, beforeState);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('AT-66: OS profile authorization status and Owner approval roll back on local persistence failure', () => {
  const f = fixture();
  try {
    const created = f.store.registerOsProfile({
      name: 'AT-66 governance fixture',
      architecture_kind: 'desktop',
      os_family: 'Test OS',
      sandbox_mode: 'strict_container',
      capabilities: ['read_only_telemetry'],
      notes: 'Isolated persistence failure test.',
    }, f.owner);
    assert.equal(created.ok, true);
    const internals = f.store as unknown as { state: unknown };
    const beforeState = structuredClone(internals.state);
    const beforeDisk = fs.readFileSync(f.dataFile);
    const attempt = injectPrimaryRenameFailure(f.dataFile, () =>
      f.store.updateOsProfileStatus(created.profile!.id, 'revoked', f.owner)
    );
    assert.equal(attempt.injected, true);
    assert.equal(attempt.result.ok, false);
    assert.equal(attempt.result.persistenceFailed, true);
    assertRolledBack(internals.state, beforeState);
    assert.deepEqual(fs.readFileSync(f.dataFile), beforeDisk);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
