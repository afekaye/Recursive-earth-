import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EcosystemUser } from '../src/types/recursiveEarth.ts';

const singletonSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-backup-gate-'));
process.env.RECURSIVE_EARTH_DATA_FILE = path.join(singletonSandbox, 'state.json');
process.env.RECURSIVE_EARTH_BACKUP_ROOT = path.join(singletonSandbox, 'backups');
const { RecursiveEarthStore } = await import('../server/store.ts');
test.after(() => fs.rmSync(singletonSandbox, { recursive: true, force: true }));

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-backup-case-'));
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
      users: Array<EcosystemUser & { password_hash: string }>;
      owner_claimed: boolean;
      owner_email: string;
    };
  }).state;
}

test('Owner credential claim aborts without changing credentials when mandatory backup fails', () => {
  const { store, dir } = makeStore();
  const previousSecret = process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET;
  const previousPasscode = process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
  try {
    process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET = 'test-only-claim-secret-with-at-least-32-chars';
    delete process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
    const state = internalState(store);
    const owner = state.users.find(user => user.role === 'owner');
    assert.ok(owner);
    state.owner_claimed = false;
    const originalHash = owner.password_hash;
    const result = store.claimOwnerPassword(state.owner_email, 'test-password-123', 'test-only-claim-secret-with-at-least-32-chars');
    assert.equal(result.ok, false);
    assert.match(result.error || '', /backup could not be created/i);
    assert.equal(state.owner_claimed, false);
    assert.equal(owner.password_hash, originalHash);
  } finally {
    if (previousSecret === undefined) delete process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET;
    else process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET = previousSecret;
    if (previousPasscode === undefined) delete process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
    else process.env.RECURSIVE_EARTH_OWNER_PASSCODE = previousPasscode;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('user governance update leaves role, permissions and password unchanged when mandatory backup fails', () => {
  const { store, dir } = makeStore();
  try {
    const state = internalState(store);
    const owner = state.users.find(user => user.role === 'owner');
    const target = state.users.find(user => user.role !== 'owner');
    assert.ok(owner);
    assert.ok(target);
    const before = {
      role: target.role,
      clearance_tier: target.clearance_tier,
      permissions: structuredClone(target.permissions),
      password_hash: target.password_hash,
    };

    const result = store.updateUserGovernance(
      target.id,
      { role: 'suspended', clearance_tier: 9, permissions: { can_share_external: true }, new_password: 'replacement-password-123' },
      owner,
    );
    assert.equal(result.ok, false);
    assert.match(result.error || '', /backup could not be created/i);
    assert.equal(target.role, before.role);
    assert.equal(target.clearance_tier, before.clearance_tier);
    assert.deepEqual(target.permissions, before.permissions);
    assert.equal(target.password_hash, before.password_hash);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
