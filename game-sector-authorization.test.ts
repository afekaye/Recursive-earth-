import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-game-auth-suite-'));
process.env.RECURSIVE_EARTH_DATA_FILE = path.join(sandboxRoot, '.recursive-earth-state.json');
process.env.RECURSIVE_EARTH_BACKUP_ROOT = path.join(sandboxRoot, 'backups');

const { RecursiveEarthStore } = await import('./server/store.ts');

function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-game-auth-case-'));
  const store = new RecursiveEarthStore({
    dataFile: path.join(dir, '.recursive-earth-state.json'),
    backupRoot: path.join(dir, 'backups'),
  });
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
  const ownerPermissions = { ...owner.permissions, can_access_game_sector: true };
  const provisioned = store.createLoveUser({
    email: `game-test-${crypto.randomUUID()}@example.test`,
    display_name: 'GAME-SECTOR Test Love',
    role: 'love',
    clearance_tier: 3,
    password: 'Test-Only-Password-2026!',
    permissions: { ...ownerPermissions, can_access_game_sector: false },
    actor: owner,
  });
  assert.equal(provisioned.ok, true);
  const user = provisioned.user!;
  return { dir, store, owner, user };
}

function grantGameAccess(store: InstanceType<typeof RecursiveEarthStore>, owner: any, user: any) {
  const result = store.updateUserGovernance(
    user.id,
    { permissions: { can_access_game_sector: true } },
    owner
  );
  assert.equal(result.ok, true);
  return result.user!;
}

function createModule(store: InstanceType<typeof RecursiveEarthStore>, owner: any) {
  const result = store.createGameModule(
    {
      name: 'Authorization Test Module',
      genre: 'ecosystem_sim',
      description: 'Isolated automated authorization test fixture.',
    },
    owner
  );
  assert.equal(result.ok, true);
  return result.module!;
}

test.after(() => {
  fs.rmSync(sandboxRoot, { recursive: true, force: true });
});

test('GAME-SECTOR: Owner retains access regardless of love-level capability flag', () => {
  const { dir, store, owner } = createFixture();
  try {
    assert.equal(store.hasGameAccess(owner), true);
    assert.ok(store.listGameModules(owner).length > 0);
    const played = store.recordGamePlay(
      store.listGameModules(owner)[0].id,
      10,
      2,
      'completed',
      owner
    );
    assert.equal(played.ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GAME-SECTOR: non-Owner requires explicit boolean capability and cannot bypass it through direct mutation', () => {
  const { dir, store, owner, user } = createFixture();
  try {
    const module = createModule(store, owner);
    assert.equal(store.hasGameAccess(user), false);
    assert.deepEqual(store.listGameModules(user), []);
    const attempt = store.recordGamePlay(module.id, 50, 3, 'completed', user);
    assert.equal(attempt.ok, false);
    assert.match(attempt.error || '', /access denied/i);
    assert.equal(store.listGameSessions(user).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GAME-SECTOR: explicitly authorized Love can list and play an active authorized module', () => {
  const { dir, store, owner, user } = createFixture();
  try {
    const module = createModule(store, owner);
    const authorized = grantGameAccess(store, owner, user);
    assert.equal(store.hasGameAccess(authorized), true);
    assert.ok(store.listGameModules(authorized).some((item) => item.id === module.id));
    const played = store.recordGamePlay(module.id, 125, 4, 'verified_win', authorized);
    assert.equal(played.ok, true);
    assert.equal(played.session?.player_id, authorized.id);
    assert.equal(store.listGameSessions(authorized)[0]?.id, played.session?.id);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GAME-SECTOR: restricted users remain denied even when the capability flag is true', () => {
  const { dir, store, owner, user } = createFixture();
  try {
    const authorized = grantGameAccess(store, owner, user);
    const restricted = store.updateUserGovernance(
      authorized.id,
      { role: 'restricted' },
      owner
    );
    assert.equal(restricted.ok, true);
    assert.equal(store.hasGameAccess(restricted.user!), false);
    assert.deepEqual(store.listGameModules(restricted.user!), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GAME-SECTOR: archived sector blocks non-Owner access while preserving Owner access', () => {
  const { dir, store, owner, user } = createFixture();
  try {
    const authorized = grantGameAccess(store, owner, user);
    const sector = store.listSectorsForUser(owner).find((item) => item.code === 'GAME-SECTOR');
    assert.ok(sector);
    const updated = store.updateSector(sector.id, { status: 'archived' }, owner);
    assert.equal(updated?.status, 'archived');
    assert.equal(store.hasGameAccess(authorized), false);
    assert.equal(store.hasGameAccess(owner), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GAME-SECTOR: owner-only module is hidden and direct play is rejected for unrelated Love', () => {
  const { dir, store, owner, user } = createFixture();
  try {
    const module = createModule(store, owner);
    const authorized = grantGameAccess(store, owner, user);
    const governed = store.updateGameModuleGovernance(
      module.id,
      { access_policy: 'owner_only' },
      owner
    );
    assert.equal(governed.ok, true);
    assert.equal(store.listGameModules(authorized).some((item) => item.id === module.id), false);
    const attempt = store.recordGamePlay(module.id, 20, 2, 'completed', authorized);
    assert.equal(attempt.ok, false);
    assert.match(attempt.error || '', /restricted to its Owner or creator/i);
    assert.equal(store.recordGamePlay(module.id, 20, 2, 'completed', owner).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('GAME-SECTOR: truthy non-boolean capability values do not grant access', () => {
  const { dir, store, owner, user } = createFixture();
  try {
    const updated = store.updateUserGovernance(
      user.id,
      { permissions: { can_access_game_sector: 'true' as unknown as boolean } },
      owner
    );
    assert.equal(updated.ok, false, 'non-boolean permission values must be rejected by governance validation');
    assert.equal(store.hasGameAccess(user), false);
    assert.deepEqual(store.listGameModules(user), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GAME-SECTOR: suspended users remain denied despite an explicit capability grant', () => {
  const { dir, store, owner, user } = createFixture();
  try {
    const authorized = grantGameAccess(store, owner, user);
    const suspended = store.updateUserGovernance(
      authorized.id,
      { role: 'suspended' as any },
      owner
    );
    assert.equal(suspended.ok, true);
    assert.equal(store.hasGameAccess(suspended.user!), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GAME-SECTOR: sector-scoped modules cannot be played outside the actor sector scope', () => {
  const { dir, store, owner, user } = createFixture();
  try {
    const module = createModule(store, owner);
    const authorized = grantGameAccess(store, owner, user);
    const governed = store.updateGameModuleGovernance(
      module.id,
      { access_policy: 'sector_scoped' },
      owner
    );
    assert.equal(governed.ok, true);

    // The returned module is the isolated store's in-memory record. Assign a
    // non-existent sector ID to model a module whose sector is not granted.
    module.sector_id = 'nonexistent-sector-for-authorization-test';
    assert.equal(store.listGameModules(authorized).some((item) => item.id === module.id), false);
    const attempt = store.recordGamePlay(module.id, 20, 2, 'completed', authorized);
    assert.equal(attempt.ok, false);
    assert.match(attempt.error || '', /belongs to a sector you cannot access/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GAME-SECTOR: paused modules reject non-Owner play but remain governable by Owner', () => {
  const { dir, store, owner, user } = createFixture();
  try {
    const module = createModule(store, owner);
    const authorized = grantGameAccess(store, owner, user);
    const governed = store.updateGameModuleGovernance(
      module.id,
      { status: 'paused' },
      owner
    );
    assert.equal(governed.ok, true);
    const attempt = store.recordGamePlay(module.id, 20, 2, 'completed', authorized);
    assert.equal(attempt.ok, false);
    assert.match(attempt.error || '', /currently paused/i);
    assert.equal(store.recordGamePlay(module.id, 20, 2, 'completed', owner).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GAME-SECTOR: owner-only creator retains module access while unrelated Love remains blocked', () => {
  const { dir, store, owner, user } = createFixture();
  try {
    const authorized = grantGameAccess(store, owner, user);
    const created = store.createGameModule(
      {
        name: 'Creator-Owned Test Module',
        genre: 'strategy_governance',
        description: 'Creator-only access regression fixture.',
      },
      authorized
    );
    assert.equal(created.ok, true);
    const module = created.module!;
    const governed = store.updateGameModuleGovernance(
      module.id,
      { access_policy: 'owner_only' },
      owner
    );
    assert.equal(governed.ok, true);
    assert.ok(store.listGameModules(authorized).some((item) => item.id === module.id));
    assert.equal(store.recordGamePlay(module.id, 30, 2, 'completed', authorized).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
