import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EcosystemUser } from '../src/types/recursiveEarth.ts';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 're-ip-durable-contracts-'));
process.env.RECURSIVE_EARTH_DATA_FILE = path.join(sandbox, 'state.json');
process.env.RECURSIVE_EARTH_BACKUP_ROOT = path.join(sandbox, 'backups');
const { RecursiveEarthStore } = await import('../server/store.ts');
test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-ip-case-'));
  const store = new RecursiveEarthStore({
    dataFile: path.join(dir, 'state.json'),
    backupRoot: path.join(dir, 'backups'),
  });
  return { store, dir };
}

function stateOf(store: InstanceType<typeof RecursiveEarthStore>) {
  return (store as unknown as { state: {
    users: EcosystemUser[];
    anti_re_policy?: Record<string, unknown>;
    ip_exceptions?: Array<Record<string, unknown> & { id: string; revoked: boolean }>;
    actor_isolations?: Record<string, Record<string, unknown> & { active: boolean }>;
  } }).state;
}

function ownerOf(store: InstanceType<typeof RecursiveEarthStore>) {
  const owner = stateOf(store).users.find(user => user.role === 'owner');
  assert.ok(owner);
  return owner;
}

function failBackup(store: InstanceType<typeof RecursiveEarthStore>) {
  Object.defineProperty(store, 'createPreOperationBackup', {
    configurable: true,
    value: () => null,
  });
}

function allowBackupFailCommit(store: InstanceType<typeof RecursiveEarthStore>) {
  Object.defineProperty(store, 'createPreOperationBackup', {
    configurable: true,
    value: () => ({ id: 'synthetic-backup' }),
  });
  Object.defineProperty(store, 'persistToDisk', {
    configurable: true,
    value: () => false,
  });
}

test('Anti-RE policy rejects backup failure without changing policy', () => {
  const { store, dir } = makeStore();
  try {
    const owner = ownerOf(store);
    const before = structuredClone(store.getAntiRePolicy());
    failBackup(store);
    const result = store.updateAntiRePolicy({ block_external_ai_extraction: !before.block_external_ai_extraction }, owner);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    assert.deepEqual(store.getAntiRePolicy(), before);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('IP exception grant rejects backup failure without appending an exception', () => {
  const { store, dir } = makeStore();
  try {
    const state = stateOf(store), owner = ownerOf(store);
    const target = state.users.find(user => user.role !== 'owner');
    assert.ok(target);
    const before = structuredClone(state.ip_exceptions ?? []);
    failBackup(store);
    const result = store.grantIpException({ user_id: target.id, scope: 'descendant_manifest', justification: 'isolated test', hours_valid: 1 }, owner);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    assert.deepEqual(state.ip_exceptions ?? [], before);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('IP exception revoke distinguishes backup failure from missing record', () => {
  const { store, dir } = makeStore();
  try {
    const state = stateOf(store), owner = ownerOf(store);
    const record = { id: 'synthetic-exception', user_id: 'u1', user_email: 'u1@example.invalid', scope: 'descendant_manifest', justification: 'test', expires_at: new Date(Date.now()+60000).toISOString(), granted_by: owner.email, granted_at: new Date().toISOString(), revoked: false };
    state.ip_exceptions = [record];
    failBackup(store);
    const result = store.revokeIpException(record.id, owner);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    assert.equal(result.notFound, undefined);
    assert.equal(record.revoked, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Owner isolation release rejects backup failure without deactivating isolation', () => {
  const { store, dir } = makeStore();
  try {
    const state = stateOf(store), owner = ownerOf(store);
    const isolation = { actor_key: 'synthetic-actor', actor_email: 'actor@example.invalid', reason: 'test', isolated_until: new Date(Date.now()+60000).toISOString(), strike_count: 1, active: true };
    state.actor_isolations = { [isolation.actor_key]: isolation };
    failBackup(store);
    const result = store.clearActorIsolation(isolation.actor_key, owner);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    assert.equal(isolation.active, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Anti-RE policy rolls back if the durable commit fails after backup', () => {
  const { store, dir } = makeStore();
  try {
    const owner = ownerOf(store), before = structuredClone(store.getAntiRePolicy());
    allowBackupFailCommit(store);
    const result = store.updateAntiRePolicy({ block_external_ai_extraction: !before.block_external_ai_extraction }, owner);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    assert.deepEqual(store.getAntiRePolicy(), before);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('IP exception grant rolls back if the durable commit fails after backup', () => {
  const { store, dir } = makeStore();
  try {
    const state = stateOf(store), owner = ownerOf(store), target = state.users.find(user => user.role !== 'owner');
    assert.ok(target);
    const before = structuredClone(state.ip_exceptions ?? []);
    allowBackupFailCommit(store);
    const result = store.grantIpException({ user_id: target.id, scope: 'descendant_manifest', justification: 'isolated test', hours_valid: 1 }, owner);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    assert.deepEqual(state.ip_exceptions ?? [], before);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('IP exception revoke rolls back if the durable commit fails after backup', () => {
  const { store, dir } = makeStore();
  try {
    const state = stateOf(store), owner = ownerOf(store);
    const record = { id: 'synthetic-exception', user_id: 'u1', user_email: 'u1@example.invalid', scope: 'descendant_manifest', justification: 'test', expires_at: new Date(Date.now()+60000).toISOString(), granted_by: owner.email, granted_at: new Date().toISOString(), revoked: false };
    state.ip_exceptions = [record];
    allowBackupFailCommit(store);
    const result = store.revokeIpException(record.id, owner);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    assert.equal(record.revoked, false);
    assert.equal(state.ip_exceptions?.[0].revoked, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Owner isolation release rolls back if the durable commit fails after backup', () => {
  const { store, dir } = makeStore();
  try {
    const state = stateOf(store), owner = ownerOf(store);
    const isolation = { actor_key: 'synthetic-actor', actor_email: 'actor@example.invalid', reason: 'test', isolated_until: new Date(Date.now()+60000).toISOString(), strike_count: 1, active: true };
    state.actor_isolations = { [isolation.actor_key]: isolation };
    allowBackupFailCommit(store);
    const result = store.clearActorIsolation(isolation.actor_key, owner);
    assert.equal(result.ok, false);
    assert.equal(result.persistenceFailed, true);
    assert.equal(state.actor_isolations?.[isolation.actor_key].active, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
