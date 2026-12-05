import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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


test('GAME-SECTOR direct-ID play requests enforce module visibility policies', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-game-module-policy-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    const internal = store as unknown as { state: { sectors: EcosystemSector[] } };
    const gameSector = internal.state.sectors.find((sector) => sector.code === 'GAME-SECTOR');
    assert.ok(gameSector, 'GAME-SECTOR must exist in seeded state');
    gameSector.status = 'active';
    gameSector.access_policy = 'authorized_loves';
    gameSector.allowed_user_ids = [];

    const permittedSteward = {
      ...steward,
      permissions: { ...steward.permissions, can_access_game_sector: true },
    } as EcosystemUser;

    const created = store.createGameModule({
      name: 'Owner Private Test Module',
      genre: 'ecosystem_sim',
      description: 'Verifies direct-ID module policy enforcement.',
    }, owner);
    assert.equal(created.ok, true);
    const moduleId = created.module!.id;
    const governed = store.updateGameModuleGovernance(moduleId, { access_policy: 'owner_only' }, owner);
    assert.equal(governed.ok, true);

    assert.equal(
      store.listGameModules(permittedSteward).some((module) => module.id === moduleId),
      false,
      'owner_only module must be absent from the non-owner catalogue'
    );
    const denied = store.recordGamePlay(moduleId, 100, 3, 'completed', permittedSteward);
    assert.equal(denied.ok, false, 'direct-ID play must not bypass owner_only policy');

    const hiddenParentChild = store.createGameModule({
      name: 'Child of Hidden Parent',
      genre: 'ecosystem_sim',
      description: 'Must not attach to a parent outside the actor visible module set.',
      parent_module_id: moduleId,
    }, permittedSteward);
    assert.equal(hiddenParentChild.ok, false, 'a direct parent module ID must not bypass module visibility');

    const ownerPlay = store.recordGamePlay(moduleId, 100, 3, 'completed', owner);
    assert.equal(ownerPlay.ok, true, 'Owner retains access to Owner-only module');

    const hiddenSector = internal.state.sectors.find((sector) => sector.code !== 'GAME-SECTOR');
    assert.ok(hiddenSector, 'a second sector must exist for sector-scoped module isolation');
    hiddenSector.status = 'active';
    hiddenSector.access_policy = 'owner_only';
    hiddenSector.allowed_user_ids = [owner.id];

    const scopedModule = store.createGameModule({
      name: 'Hidden Sector Module',
      genre: 'ecosystem_sim',
      description: 'Must be hidden when its assigned sector is not visible.',
    }, owner);
    assert.equal(scopedModule.ok, true);
    const internalModules = store as unknown as {
      state: { game_modules: { id: string; access_policy: string; sector_id: string }[] };
    };
    const scopedRecord = internalModules.state.game_modules.find((module) => module.id === scopedModule.module!.id)!;
    scopedRecord.access_policy = 'sector_scoped';
    scopedRecord.sector_id = hiddenSector.id;

    assert.equal(
      store.listGameModules(permittedSteward).some((module) => module.id === scopedRecord.id),
      false,
      'sector_scoped module must be hidden when its sector is not visible'
    );
    assert.equal(
      store.recordGamePlay(scopedRecord.id, 10, 1, 'completed', permittedSteward).ok,
      false,
      'direct-ID play must not bypass sector-scoped visibility'
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('restricted and suspended roles cannot enter cross-sector privileged workflows', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-role-boundaries-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const love = store.listUsersForOwner().find((user) => user.role === 'love')!;
    const community = store.createSocialCommunity({
      name: 'Role Boundary Test',
      description: 'Private test community',
      visibility: 'internal_loves',
    }, love);
    assert.equal(community.ok, true);

    for (const role of ['restricted', 'suspended'] as const) {
      const restricted = {
        ...love,
        role,
        permissions: {
          ...love.permissions,
          can_create_descendant: true,
          can_use_reverse_engineering: true,
          can_run_quantum_sim: true,
          can_connect_quantum_hardware: true,
          can_export_protected: true,
          can_share_external: true,
          can_use_will: true,
          can_access_game_sector: true,
          can_manage_sponsorship: true,
          can_use_os_intelligence: true,
          can_access_recoin: true,
          can_access_atomic_earth: true,
        },
      } as EcosystemUser;

      assert.ok(
        store.listSectorsForUser(restricted).every(
          (sector) => sector.access_policy === 'public_read' || sector.allowed_user_ids.includes(restricted.id)
        )
      );
      assert.ok(
        store.listDescendantsForUser(restricted).every(
          (descendant) =>
            descendant.owner_id === restricted.id ||
            store.listSectorsForUser(restricted).some((sector) => sector.id === descendant.sector_id)
        )
      );
      assert.deepEqual(store.listConnectionChannelsForUser(restricted), []);
      assert.equal(store.hasGameAccess(restricted), false);
      assert.equal(store.hasRecoinAccess(restricted), false);
      assert.equal(store.hasAtomicEarthAccess(restricted), false);

      const ownerDescendants = store.listDescendantsForUser(owner);
      assert.ok(ownerDescendants.length >= 2, 'seeded descendants are required for direct-ID denial checks');
      assert.equal(
        store.createDescendant({
          name: 'Restricted creation attempt',
          purpose: 'Must be denied despite stale permission flags.',
          sector_id: store.listSectorsForUser(owner)[0].id,
          access_policy: 'authorized_loves',
          permissions: {
            allow_fork: false,
            allow_export: false,
            allow_reverse_engineering: false,
            allow_commercialization: false,
            allow_external_share: false,
          },
          protected_resources: [],
          runtime: 'test',
          modules: [],
        }, restricted).ok,
        false
      );
      assert.equal(store.attemptDescendantExport(ownerDescendants[0].id, restricted).ok, false);
      assert.equal(
        store.executeInterDescendantBridgeCall(
          ownerDescendants[0].id,
          ownerDescendants[1].id,
          'read_public_status',
          restricted
        ).ok,
        false
      );
      assert.equal(
        store.evaluateConnectionRequest({
          direction: 'internal_to_internal',
          source_kind: 'core_sector',
          source_id: store.listSectorsForUser(owner)[0].id,
          target_kind: 'core_sector',
          target_id: store.listSectorsForUser(owner)[0].id,
        }, restricted).allowed,
        false
      );

      assert.equal(store.hasWillAccess(restricted), false);
      assert.equal(store.hasOsIntelligenceAccess(restricted), false);
      assert.deepEqual(store.listOsProfiles(restricted), []);
      assert.deepEqual(store.listSocialCommunities(restricted), []);
      assert.equal(
        store.postSocialMessage(community.community!.id, 'Should be denied', 'internal_network', restricted).ok,
        false
      );
      assert.equal(
        store.createSponsorshipRequest({
          sponsor_name: 'Unauthorized',
          category: 'research_grant',
          target_scope: 'test',
          requested_support: 'test support',
        }, restricted).ok,
        false
      );
      assert.equal(
        store.executeNegativeChallenge({
          target_scope: 'test',
          target_title: 'Restricted role test',
          challenge_thesis: 'This challenge should be denied for restricted roles.',
        }, restricted).ok,
        false
      );
      assert.deepEqual(store.listUcreRecords(restricted), []);
    }
    assert.equal(store.hasOsIntelligenceAccess(owner), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('restricted and suspended roles cannot run NEGATIVE sandboxes or BALANCE evaluations', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-negative-balance-role-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const love = store.listUsersForOwner().find((user) => user.role === 'love')!;
    store.updateEcosystemConfig('negative', {
      status: 'active',
      allow_destructive_sandbox: true,
    }, owner);

    for (const role of ['restricted', 'suspended'] as const) {
      const blocked = { ...love, role } as EcosystemUser;
      assert.equal(store.runNegativeSandboxSimulation({
        scenario_type: 'permission_probe',
        title: 'Role boundary probe',
        target_model: 'isolated test',
      }, blocked).ok, false);
    }

    const serverSource = readFileSync(join(process.cwd(), 'server.ts'), 'utf8');
    assert.match(
      serverSource,
      /app\.post\('\/api\/balance\/evaluate',\s*requireAuth,[\s\S]*?user\.role === 'restricted'[\s\S]*?user\.role === 'suspended'[\s\S]*?res\.status\(403\)/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
