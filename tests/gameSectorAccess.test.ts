import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecursiveEarthStore } from '../server/store';
import type { EcosystemSector, EcosystemUser } from '../src/types/recursiveEarth';

test('GAME-SECTOR access requires explicit permission and visible sector membership', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-game-access-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'seeded Owner and Steward fixtures must exist');

    const internal = store as unknown as { state: { sectors: EcosystemSector[] } };
    const gameSector = internal.state.sectors.find((sector) => sector.code === 'GAME-SECTOR');
    assert.ok(gameSector, 'GAME-SECTOR must exist in seeded state');
    gameSector.status = 'active';
    gameSector.access_policy = 'authorized_loves';
    gameSector.allowed_user_ids = [];

    const missingPermission = {
      ...steward,
      permissions: { ...steward.permissions },
    } as EcosystemUser;
    delete (missingPermission.permissions as unknown as Record<string, unknown>).can_access_game_sector;
    assert.equal(store.hasGameAccess(missingPermission), false, 'missing permission must fail closed');

    const explicitPermission = {
      ...steward,
      permissions: { ...steward.permissions, can_access_game_sector: true },
    } as EcosystemUser;
    assert.equal(store.hasGameAccess(explicitPermission), true, 'explicit permission plus visible sector should pass');

    gameSector.allowed_user_ids = [owner.id];
    assert.equal(store.hasGameAccess(explicitPermission), false, 'sector allowlist must also be enforced');

    gameSector.allowed_user_ids = [owner.id, steward.id];
    assert.equal(store.hasGameAccess(explicitPermission), true, 'explicitly allowed sector member should pass');

    const restricted = {
      ...explicitPermission,
      role: 'restricted',
    } as EcosystemUser;
    assert.equal(store.hasGameAccess(restricted), false, 'restricted users remain blocked even with the flag');

    assert.equal(store.hasGameAccess(owner), true, 'Owner retains governed access');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
