import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EcosystemUser } from '../src/types/recursiveEarth.ts';

const singletonSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 're-ip-protection-backup-gate-'));
process.env.RECURSIVE_EARTH_DATA_FILE = path.join(singletonSandbox, 'state.json');
process.env.RECURSIVE_EARTH_BACKUP_ROOT = path.join(singletonSandbox, 'backups');
const { RecursiveEarthStore } = await import('../server/store.ts');
test.after(() => fs.rmSync(singletonSandbox, { recursive: true, force: true }));

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-ip-protection-case-'));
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
      anti_re_policy?: Record<string, unknown>;
      ip_exceptions?: Array<Record<string, unknown> & { id: string; revoked: boolean }>;
      actor_isolations?: Record<string, Record<string, unknown> & { active: boolean }>;
    };
  }).state;
}

test('Anti-RE policy update aborts without changing policy when mandatory backup fails', () => {
  const { store, dir } = makeStore();
  try {
    const state = internalState(store);
    const actor = state.users.find(user => user.role === 'owner');
    assert.ok(actor);
    const before = structuredClone(store.getAntiRePolicy());
    assert.throws(
      () => store.updateAntiRePolicy({ block_external_ai_extraction: !before.block_external_ai_extraction }, actor),
      /mandatory pre-operation safety backup could not be created/i,
    );
    assert.deepEqual(store.getAntiRePolicy(), before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('IP exception grant aborts without appending an exception when mandatory backup fails', () => {
  const { store, dir } = makeStore();
  try {
    const state = internalState(store);
    const owner = state.users.find(user => user.role === 'owner');
    const target = state.users.find(user => user.role !== 'owner');
    assert.ok(owner);
    assert.ok(target);
    const before = structuredClone(state.ip_exceptions ?? []);
    const result = store.grantIpException({
      user_id: target.id,
      scope: 'descendant_manifest',
      justification: 'isolated test',
      hours_valid: 1,
    }, owner);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /mandatory pre-operation safety backup could not be created/i);
    assert.deepEqual(state.ip_exceptions ?? [], before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('IP exception revoke aborts without changing revocation state when mandatory backup fails', () => {
  const { store, dir } = makeStore();
  try {
    const state = internalState(store);
    const owner = state.users.find(user => user.role === 'owner');
    assert.ok(owner);
    const record = {
      id: 'synthetic-ip-exception',
      user_id: 'synthetic-user',
      user_email: 'synthetic@example.invalid',
      scope: 'descendant_manifest',
      justification: 'isolated test',
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      granted_by: owner.email,
      granted_at: new Date().toISOString(),
      revoked: false,
    };
    state.ip_exceptions = [record];
    assert.equal(store.revokeIpException(record.id, owner), false);
    assert.equal(record.revoked, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Owner isolation release aborts without deactivating isolation when mandatory backup fails', () => {
  const { store, dir } = makeStore();
  try {
    const state = internalState(store);
    const owner = state.users.find(user => user.role === 'owner');
    assert.ok(owner);
    const isolation = {
      actor_key: 'synthetic-actor',
      actor_email: 'synthetic@example.invalid',
      reason: 'isolated test',
      isolated_until: new Date(Date.now() + 60_000).toISOString(),
      strike_count: 1,
      active: true,
    };
    state.actor_isolations = { [isolation.actor_key]: isolation };
    assert.equal(store.clearActorIsolation(isolation.actor_key, owner), false);
    assert.equal(isolation.active, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
