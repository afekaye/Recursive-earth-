import test from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecursiveEarthStore } from '../server/store';
import type { ConnectionGovernanceChannel, DescendantApp, EcosystemSector } from '../src/types/recursiveEarth';

test('sector-scoped descendants inherit sector visibility and fail closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-sector-access-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'seeded Owner and Steward fixtures must exist');

    const internal = store as unknown as {
      state: { sectors: EcosystemSector[]; descendants: DescendantApp[] };
    };
    const sector = internal.state.sectors[0];
    assert.ok(sector, 'seeded sector fixture must exist');
    sector.status = 'active';
    sector.access_policy = 'authorized_loves';
    sector.allowed_user_ids = [owner.id];

    const descendant: DescendantApp = {
      id: 'sector-scoped-access-regression',
      slug: 'sector-scoped-access-regression',
      name: 'Sector Scoped Regression',
      purpose: 'Regression fixture for sector-scoped descendant visibility.',
      owner_id: owner.id,
      owner_name: owner.display_name,
      sector_id: sector.id,
      parent_descendant_id: null,
      lineage_path: ['Recursive Earth', 'Regression'],
      generation_number: 1,
      version: '1.0.0',
      version_history: [],
      access_policy: 'sector_scoped',
      permissions: {
        allow_fork: false,
        allow_export: false,
        allow_reverse_engineering: false,
        allow_commercialization: false,
        allow_external_share: false,
      },
      protected_resources: [],
      export_locked: true,
      blueprint_spec: {
        runtime: 'test',
        modules: [],
        security_invariants: [],
      },
      created_at: new Date(0).toISOString(),
      updated_at: new Date(0).toISOString(),
    };
    internal.state.descendants.push(descendant);

    assert.equal(
      store.listDescendantsForUser(steward).some((item) => item.id === descendant.id),
      false,
      'a Steward excluded by sector.allowed_user_ids must not receive the descendant'
    );
    const descendantGateway = store.evaluateConnectionRequest({
      direction: 'internal_to_internal',
      source_kind: 'descendant_app',
      source_id: descendant.id,
      target_kind: 'core_sector',
      target_id: sector.id,
    }, steward);
    assert.equal(descendantGateway.allowed, false, 'connection gateway must not expose a hidden sector-scoped descendant');
    assert.ok(descendantGateway.reasons.some((reason) => reason.includes('not visible')));

    const sectorGateway = store.evaluateConnectionRequest({
      direction: 'internal_to_internal',
      source_kind: 'core_sector',
      source_id: sector.id,
      target_kind: 'core_sector',
      target_id: sector.id,
    }, steward);
    assert.equal(sectorGateway.allowed, false, 'connection gateway must enforce sector allowed_user_ids');
    assert.ok(sectorGateway.reasons.some((reason) => reason.includes('not visible')));

    assert.equal(
      store.launchDescendantContained(descendant.id, steward).ok,
      false,
      'direct-ID launch must not bypass sector visibility'
    );
    assert.equal(
      store.attemptDescendantExport(descendant.id, steward).ok,
      false,
      'direct-ID export must not bypass sector visibility'
    );
    const hiddenTarget = { ...descendant, id: 'sector-scoped-hidden-target', slug: 'sector-scoped-hidden-target' };
    internal.state.descendants.push(hiddenTarget);
    assert.equal(
      store.executeInterDescendantBridgeCall(
        descendant.id,
        hiddenTarget.id,
        'read_public_status',
        steward
      ).ok,
      false,
      'direct-ID bridge calls must not bypass visibility of either descendant'
    );

    sector.allowed_user_ids = [owner.id, steward.id];
    assert.equal(
      store.listDescendantsForUser(steward).some((item) => item.id === descendant.id),
      true,
      'an explicitly allowed Steward may receive the sector-scoped descendant'
    );

    sector.status = 'archived';
    assert.equal(
      store.listDescendantsForUser(steward).some((item) => item.id === descendant.id),
      false,
      'archived sectors must not expose their scoped descendants'
    );

    sector.status = 'active';
    sector.access_policy = 'owner_only';
    assert.equal(
      store.listDescendantsForUser(steward).some((item) => item.id === descendant.id),
      false,
      'owner-only sectors must not expose their scoped descendants'
    );

    sector.access_policy = 'authorized_loves';
    sector.allowed_user_ids = [];
    internal.state.sectors = internal.state.sectors.filter((item) => item.id !== sector.id);
    assert.equal(
      store.listDescendantsForUser(steward).some((item) => item.id === descendant.id),
      false,
      'a missing sector must fail closed for a sector-scoped descendant'
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('non-Owner descendant creation requires visibility of the target sector', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-sector-create-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'seeded Owner and Steward fixtures must exist');

    const internal = store as unknown as {
      state: { sectors: EcosystemSector[]; policies: { allow_new_descendants: boolean } };
    };
    const sector = internal.state.sectors[0];
    assert.ok(sector, 'seeded sector fixture must exist');
    sector.status = 'active';
    sector.access_policy = 'authorized_loves';
    sector.allowed_user_ids = [owner.id];
    internal.state.policies.allow_new_descendants = true;

    const params = {
      name: 'Sector Access Creation Regression',
      purpose: 'Test that descendant creation inherits target-sector access.',
      sector_id: sector.id,
      access_policy: 'authorized_loves' as const,
      permissions: {
        allow_fork: false,
        allow_export: false,
        allow_reverse_engineering: false,
        allow_commercialization: false,
        allow_external_share: false,
      },
      protected_resources: [],
      runtime: 'isolated-test',
      modules: ['AccessPolicyTest'],
    };

    const denied = store.createDescendant(params, steward);
    assert.equal(denied.ok, false, 'a Steward excluded by allowed_user_ids must not create in the sector');
    assert.match(denied.error || '', /do not have access/i);

    sector.allowed_user_ids = [owner.id, steward.id];
    const noCreatePermission = {
      ...steward,
      permissions: { ...steward.permissions, can_create_descendant: false },
    };
    const permissionDenied = store.createDescendant(params, noCreatePermission);
    assert.equal(permissionDenied.ok, false, 'sector visibility alone must not grant descendant creation');
    assert.match(permissionDenied.error || '', /permission/i);

    const allowed = store.createDescendant(params, steward);
    assert.equal(allowed.ok, true, 'an explicitly permitted Steward may create in the sector');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});



test('non-Owner descendant creation requires visibility of the parent before forking', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-parent-visibility-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'seeded Owner and Steward fixtures must exist');

    const internal = store as unknown as {
      state: { sectors: EcosystemSector[]; descendants: DescendantApp[]; policies: { allow_new_descendants: boolean } };
    };
    assert.ok(internal.state.sectors.length >= 2, 'two seeded sectors are required for isolated parent and target scopes');
    const hiddenSector = internal.state.sectors[0];
    const targetSector = internal.state.sectors[1];
    hiddenSector.status = 'active';
    hiddenSector.access_policy = 'authorized_loves';
    hiddenSector.allowed_user_ids = [owner.id];
    targetSector.status = 'active';
    targetSector.access_policy = 'authorized_loves';
    targetSector.allowed_user_ids = [owner.id, steward.id];
    internal.state.policies.allow_new_descendants = true;

    const parent: DescendantApp = {
      id: 'hidden-parent-fork-regression',
      slug: 'hidden-parent-fork-regression',
      name: 'Hidden Parent Fork Regression',
      purpose: 'Regression fixture for direct-ID parent visibility enforcement.',
      owner_id: owner.id,
      owner_name: owner.display_name,
      sector_id: hiddenSector.id,
      parent_descendant_id: null,
      lineage_path: ['Recursive Earth', 'Hidden Parent'],
      generation_number: 1,
      version: '1.0.0',
      version_history: [],
      access_policy: 'sector_scoped',
      permissions: {
        allow_fork: true,
        allow_export: false,
        allow_reverse_engineering: false,
        allow_commercialization: false,
        allow_external_share: false,
      },
      protected_resources: [],
      export_locked: true,
      blueprint_spec: { runtime: 'isolated-test', modules: [], security_invariants: [] },
      created_at: new Date(0).toISOString(),
      updated_at: new Date(0).toISOString(),
    };
    internal.state.descendants.push(parent);

    const params = {
      name: 'Parent Visibility Child',
      purpose: 'Verify parent visibility is enforced before lineage derivation.',
      sector_id: targetSector.id,
      parent_descendant_id: parent.id,
      access_policy: 'authorized_loves' as const,
      permissions: {
        allow_fork: false,
        allow_export: false,
        allow_reverse_engineering: false,
        allow_commercialization: false,
        allow_external_share: false,
      },
      protected_resources: [],
      runtime: 'isolated-test',
      modules: ['ParentVisibilityTest'],
    };

    const hiddenParentDenied = store.createDescendant(params, steward);
    assert.equal(hiddenParentDenied.ok, false, 'a direct parent ID must not bypass hidden sector-scoped parent visibility');
    assert.match(hiddenParentDenied.error || '', /do not have access.*parent/i);

    hiddenSector.allowed_user_ids = [owner.id, steward.id];
    parent.permissions.allow_fork = false;
    const forkDisabledDenied = store.createDescendant(params, steward);
    assert.equal(forkDisabledDenied.ok, false, 'a visible parent must still enforce its explicit fork permission');
    assert.match(forkDisabledDenied.error || '', /does not permit.*forking/i);

    parent.permissions.allow_fork = true;
    const visibleForkAllowed = store.createDescendant(params, steward);
    assert.equal(visibleForkAllowed.ok, true, 'a visible parent that permits forking may be used by an authorized Steward');

    const creatorOwnedOwnerOnlyParent = {
      ...parent,
      id: 'creator-owned-owner-only-parent',
      slug: 'creator-owned-owner-only-parent',
      name: 'Creator-Owned Owner-Only Parent',
      owner_id: steward.id,
      owner_name: steward.display_name,
      sector_id: targetSector.id,
      access_policy: 'owner_only' as const,
      permissions: { ...parent.permissions, allow_fork: true },
    };
    internal.state.descendants.push(creatorOwnedOwnerOnlyParent);
    const ownerOnlyCreatorForkDenied = store.createDescendant(
      { ...params, parent_descendant_id: creatorOwnedOwnerOnlyParent.id },
      steward
    );
    assert.equal(
      ownerOnlyCreatorForkDenied.ok,
      false,
      'a creator must not fork its own Owner-only parent by supplying its direct ID'
    );
    assert.match(ownerOnlyCreatorForkDenied.error || '', /do not have access.*parent/i);

    hiddenSector.allowed_user_ids = [owner.id];
    parent.permissions.allow_fork = false;
    const ownerAuthorityPreserved = store.createDescendant(params, owner);
    assert.equal(ownerAuthorityPreserved.ok, true, 'Owner authority to derive from a hidden parent must remain intact');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('owner-only descendants remain inaccessible to their non-Owner creator', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-owner-only-creator-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'seeded Owner and Steward fixtures must exist');

    const internal = store as unknown as {
      state: { sectors: EcosystemSector[]; descendants: DescendantApp[] };
    };
    const sector = internal.state.sectors.find((item) =>
      item.status !== 'archived' && item.access_policy !== 'owner_only'
    );
    assert.ok(sector, 'a non-Owner-visible host sector must exist');
    sector.status = 'active';
    sector.access_policy = 'authorized_loves';
    sector.allowed_user_ids = [owner.id, steward.id];

    const ownerOnly = makePersistenceIsolationDescendant(
      'owner-only-creator-isolation-regression',
      steward,
      sector.id
    );
    ownerOnly.access_policy = 'owner_only';
    internal.state.descendants.push(ownerOnly);

    assert.equal(
      store.listDescendantsForUser(steward).some((item) => item.id === ownerOnly.id),
      false,
      'the self-owned shortcut must not expose an Owner-only descendant to its creator'
    );
    assert.equal(
      store.launchDescendantContained(ownerOnly.id, steward).ok,
      false,
      'a non-Owner creator must not launch an Owner-only descendant by direct ID'
    );
    assert.equal(
      store.listDescendantsForUser(owner).some((item) => item.id === ownerOnly.id),
      true,
      'the Original Owner must retain visibility of the Owner-only descendant'
    );
    assert.equal(
      store.launchDescendantContained(ownerOnly.id, owner).ok,
      true,
      'the Original Owner must retain contained-launch authority'
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('sector-scoped descendant creators lose direct-ID mutation access when sector visibility is revoked', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-sector-scoped-mutation-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'seeded Owner and Steward fixtures must exist');

    const internal = store as unknown as {
      state: { sectors: EcosystemSector[]; descendants: DescendantApp[] };
    };
    const sector = internal.state.sectors.find((item) =>
      item.status !== 'archived' && item.access_policy !== 'owner_only'
    );
    assert.ok(sector, 'a non-Owner-visible sector must exist');
    sector.status = 'active';
    sector.access_policy = 'authorized_loves';
    sector.allowed_user_ids = [owner.id, steward.id];

    const descendant = makePersistenceIsolationDescendant(
      'sector-scoped-creator-mutation-isolation',
      steward,
      sector.id
    );
    descendant.access_policy = 'sector_scoped';
    internal.state.descendants.push(descendant);

    assert.equal(
      store.listDescendantsForUser(steward).some((item) => item.id === descendant.id),
      true,
      'the creator may mutate the descendant while its sector remains visible'
    );

    sector.allowed_user_ids = [owner.id];
    assert.equal(
      store.listDescendantsForUser(steward).some((item) => item.id === descendant.id),
      false,
      'revoking sector visibility must remove the descendant from the creator’s visible set'
    );

    const deniedEvolution = store.evolveDescendantVersion(
      descendant.id,
      { new_version: '2.0.0', changelog: 'Attempt after sector access revocation.' },
      steward
    );
    assert.equal(deniedEvolution.ok, false, 'direct-ID evolution must not bypass revoked sector visibility');
    assert.equal(descendant.version, '1.0.0', 'denied evolution must leave the version unchanged');

    const deniedPolicyChange = store.updateDescendantPolicy(
      descendant.id,
      { access_policy: 'authorized_loves' },
      steward
    );
    assert.equal(deniedPolicyChange.ok, false, 'direct-ID policy edits must not bypass revoked sector visibility');
    assert.equal(descendant.access_policy, 'sector_scoped', 'denied policy edit must preserve the sector-scoped policy');

    const ownerEvolution = store.evolveDescendantVersion(
      descendant.id,
      { new_version: '2.0.0', changelog: 'Original Owner authority remains intact.' },
      owner
    );
    assert.equal(ownerEvolution.ok, true, 'Original Owner must retain evolution authority over hidden descendants');
    const ownerPolicyChange = store.updateDescendantPolicy(
      descendant.id,
      { access_policy: 'authorized_loves' },
      owner
    );
    assert.equal(ownerPolicyChange.ok, true, 'Original Owner must retain policy authority over hidden descendants');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('owner-only descendants cannot be evolved or have policy changed by their non-Owner creator', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-owner-only-mutations-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'seeded Owner and Steward fixtures must exist');

    const internal = store as unknown as {
      state: { sectors: EcosystemSector[]; descendants: DescendantApp[] };
    };
    const sector = internal.state.sectors.find((item) =>
      item.status !== 'archived' && item.access_policy !== 'owner_only'
    );
    assert.ok(sector, 'a non-Owner-visible host sector must exist');
    sector.status = 'active';
    sector.access_policy = 'authorized_loves';
    sector.allowed_user_ids = [owner.id, steward.id];

    const descendant = makePersistenceIsolationDescendant(
      'owner-only-mutation-isolation-regression',
      steward,
      sector.id
    );
    descendant.access_policy = 'owner_only';
    internal.state.descendants.push(descendant);

    const deniedEvolution = store.evolveDescendantVersion(
      descendant.id,
      { new_version: '2.0.0', changelog: 'Unauthorized owner-only mutation attempt.' },
      steward
    );
    assert.equal(deniedEvolution.ok, false, 'creator must not evolve an Owner-only descendant by direct ID');
    assert.equal(descendant.version, '1.0.0', 'denied evolution must not change the version');

    const deniedPolicyChange = store.updateDescendantPolicy(
      descendant.id,
      { access_policy: 'authorized_loves' },
      steward
    );
    assert.equal(deniedPolicyChange.ok, false, 'creator must not lift Owner-only policy by direct ID');
    assert.equal(descendant.access_policy, 'owner_only', 'denied policy update must preserve Owner-only restriction');

    const ownerEvolution = store.evolveDescendantVersion(
      descendant.id,
      { new_version: '2.0.0', changelog: 'Owner-authorized version release.' },
      owner
    );
    assert.equal(ownerEvolution.ok, true, 'Original Owner must retain version-evolution authority');

    const ownerPolicyChange = store.updateDescendantPolicy(
      descendant.id,
      { access_policy: 'authorized_loves' },
      owner
    );
    assert.equal(ownerPolicyChange.ok, true, 'Original Owner must retain policy-management authority');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('governed connection probes enforce user, sector, descendant, and action allowlists', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-channel-scope-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'seeded Owner and Steward fixtures must exist');

    const internal = store as unknown as {
      state: {
        sectors: EcosystemSector[];
        descendants: DescendantApp[];
        connection_channels: ConnectionGovernanceChannel[];
      };
    };
    const sector = internal.state.sectors[0];
    assert.ok(sector, 'seeded sector fixture must exist');
    sector.status = 'active';
    sector.access_policy = 'authorized_loves';
    sector.allowed_user_ids = [steward.id];

    const descendant = {
      id: 'channel-scope-descendant',
      slug: 'channel-scope-descendant',
      name: 'Channel Scope Descendant',
      purpose: 'Fixture for connection-channel allowlist checks.',
      owner_id: owner.id,
      owner_name: owner.display_name,
      sector_id: sector.id,
      parent_descendant_id: null,
      lineage_path: ['Recursive Earth', 'Channel Scope'],
      generation_number: 1,
      version: '1.0.0',
      version_history: [],
      access_policy: 'sector_scoped',
      permissions: {
        allow_fork: false,
        allow_export: false,
        allow_reverse_engineering: false,
        allow_commercialization: false,
        allow_external_share: false,
      },
      protected_resources: [],
      export_locked: true,
      blueprint_spec: { runtime: 'test', modules: [], security_invariants: [] },
      created_at: new Date(0).toISOString(),
      updated_at: new Date(0).toISOString(),
    } as unknown as DescendantApp;
    internal.state.descendants.push(descendant);

    const channel = {
      id: 'channel-scope-allowlist-test',
      name: 'Channel Scope Allowlist Test',
      direction: 'internal_to_internal',
      source_kind: 'descendant_app',
      source_id: descendant.id,
      source_label: descendant.name,
      target_kind: 'core_sector',
      target_id: sector.id,
      target_label: sector.name,
      data_scope: 'Read-only test metadata',
      can_read: true,
      can_write: false,
      allowed_actions: ['read_metadata'],
      allowed_user_ids: [steward.id],
      allowed_sector_ids: [sector.id],
      allowed_descendant_ids: [descendant.id],
      persistence_mode: 'persistent',
      expires_at: null,
      rate_limit_rpm: 30,
      daily_usage_quota: 500,
      usage_count: 0,
      data_sharing_restriction: 'Test only',
      last_connected_at: null,
      last_error: null,
      revoked_at: null,
      status: 'approved',
      owner_approved: true,
      isolation_enforced: true,
      last_evaluated_at: new Date(0).toISOString(),
      notes: 'Isolated test fixture',
    } as unknown as ConnectionGovernanceChannel;
    internal.state.connection_channels.push(channel);

    assert.equal(
      store.listConnectionChannelsForUser(steward).some((item) => item.id === channel.id),
      true,
      'a channel should be listed when all endpoint and user allowlists permit the actor'
    );
    channel.allowed_descendant_ids = ['different-descendant'];
    assert.equal(
      store.listConnectionChannelsForUser(steward).some((item) => item.id === channel.id),
      false,
      'channel metadata must be hidden when descendant allowlist does not match'
    );
    channel.allowed_descendant_ids = [descendant.id];
    channel.allowed_sector_ids = ['different-sector'];
    assert.equal(
      store.listConnectionChannelsForUser(steward).some((item) => item.id === channel.id),
      false,
      'channel metadata must be hidden when sector allowlist does not match'
    );
    channel.allowed_sector_ids = [sector.id];
    channel.allowed_user_ids = ['different-user'];
    assert.equal(
      store.listConnectionChannelsForUser(steward).some((item) => item.id === channel.id),
      false,
      'channel metadata must be hidden when user allowlist does not match'
    );
    channel.allowed_user_ids = [steward.id];

    const permitted = store.invokeGovernedChannelProbe(channel.id, 'read', steward);
    assert.equal(permitted.ok, true, 'explicitly allowed read probe should pass');

    channel.allowed_descendant_ids = ['different-descendant'];
    channel.status = 'owner_review_required';
    const descendantDenied = store.invokeGovernedChannelProbe(channel.id, 'read', steward);
    assert.equal(descendantDenied.ok, false);
    assert.equal(descendantDenied.channel, undefined, 'scope-denied probes must not return channel metadata');
    assert.ok(descendantDenied.evaluation.reasons.some((reason) => reason.includes('descendant allowlist')));

    channel.status = 'approved';
    channel.allowed_descendant_ids = [descendant.id];
    channel.allowed_sector_ids = ['different-sector'];
    const sectorDenied = store.invokeGovernedChannelProbe(channel.id, 'read', steward);
    assert.equal(sectorDenied.ok, false);
    assert.ok(sectorDenied.evaluation.reasons.some((reason) => reason.includes('sector allowlist')));

    channel.allowed_sector_ids = [sector.id];
    channel.allowed_actions = ['write_state'];
    const actionDenied = store.invokeGovernedChannelProbe(channel.id, 'read', steward);
    assert.equal(actionDenied.ok, false);
    assert.ok(actionDenied.evaluation.reasons.some((reason) => reason.includes('action allowlist')));

    const externalChannel = {
      ...channel,
      id: 'channel-external-share-test',
      name: 'External Share Permission Test',
      target_kind: 'external_service',
      target_id: 'https://example.org',
      allowed_actions: ['read_metadata'],
    } as unknown as ConnectionGovernanceChannel;
    internal.state.connection_channels.push(externalChannel);
    assert.equal(
      store.listConnectionChannelsForUser(steward).some((item) => item.id === externalChannel.id),
      false,
      'external channel metadata must be hidden without explicit external-share permission'
    );
    const externalDenied = store.invokeGovernedChannelProbe(externalChannel.id, 'read', steward);
    assert.equal(externalDenied.ok, false);
    assert.equal(externalDenied.channel, undefined);
    assert.ok(externalDenied.evaluation.reasons.some((reason) => reason.includes('External sharing')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


function withPrimaryRenameFailure<T>(
  dataFile: string,
  action: () => T
): { result: T; injected: boolean } {
  const originalRename = fs.renameSync;
  let injected = false;
  try {
    (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((oldPath, newPath) => {
      if (!injected && String(newPath) === dataFile) {
        injected = true;
        const error = new Error('Injected descendant persistence failure') as NodeJS.ErrnoException;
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

function makePersistenceIsolationDescendant(
  id: string,
  owner: { id: string; display_name: string },
  sectorId: string
): DescendantApp {
  return {
    id,
    slug: id,
    name: id,
    purpose: 'Synthetic descendant persistence-isolation fixture.',
    owner_id: owner.id,
    owner_name: owner.display_name,
    sector_id: sectorId,
    parent_descendant_id: null,
    lineage_path: ['Recursive Earth', 'Persistence Isolation'],
    generation_number: 1,
    version: '1.0.0',
    version_history: [],
    access_policy: 'sector_scoped',
    permissions: {
      allow_fork: false,
      allow_export: false,
      allow_reverse_engineering: false,
      allow_commercialization: false,
      allow_external_share: false,
    },
    protected_resources: [],
    export_locked: true,
    blueprint_spec: { runtime: 'test', modules: [], security_invariants: [] },
    created_at: new Date(0).toISOString(),
    updated_at: new Date(0).toISOString(),
  };
}

test('connection gateway denies a hidden descendant used as the target endpoint', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-hidden-target-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'seeded Owner and Steward fixtures must exist');

    const internal = store as unknown as {
      state: { sectors: EcosystemSector[]; descendants: DescendantApp[] };
    };
    const ownerOnlySector = internal.state.sectors.find((sector) => sector.access_policy === 'owner_only');
    const visibleSector = internal.state.sectors.find((sector) =>
      sector.access_policy !== 'owner_only' && sector.status !== 'archived'
    );
    assert.ok(ownerOnlySector && visibleSector, 'seeded hidden and visible sector fixtures must exist');

    const hiddenTarget = makePersistenceIsolationDescendant(
      'hidden-target-gateway-regression',
      owner,
      ownerOnlySector.id
    );
    internal.state.descendants.push(hiddenTarget);

    const attempt = store.evaluateConnectionRequest({
      direction: 'internal_to_internal',
      source_kind: 'core_sector',
      source_id: visibleSector.id,
      target_kind: 'descendant_app',
      target_id: hiddenTarget.id,
    }, steward);

    assert.equal(attempt.allowed, false, 'a hidden descendant must not be reachable as a gateway target');
    assert.equal(attempt.decision, 'blocked_by_descendant_isolation');
    assert.ok(
      attempt.reasons.some((reason) => reason.includes('not visible')),
      'the denial must identify the target descendant visibility boundary'
    );

    const ownerAttempt = store.evaluateConnectionRequest({
      direction: 'internal_to_internal',
      source_kind: 'core_sector',
      source_id: visibleSector.id,
      target_kind: 'descendant_app',
      target_id: hiddenTarget.id,
    }, owner);
    assert.equal(ownerAttempt.allowed, true, 'the Original Owner must retain access to an Owner-only descendant target');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('hidden descendant launch stays denied and reports audit persistence failure', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-hidden-launch-persistence-'));
  const dataFile = join(root, 'state.json');
  try {
    const store = new RecursiveEarthStore({ dataFile, backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'seeded Owner and Steward fixtures must exist');

    const internal = store as unknown as {
      state: {
        sectors: EcosystemSector[];
        descendants: DescendantApp[];
        audit_logs: Array<{ event_type: string }>;
        security_incidents: unknown[];
      };
    };
    const sector = internal.state.sectors[0];
    assert.ok(sector, 'seeded sector fixture must exist');
    sector.status = 'active';
    sector.access_policy = 'authorized_loves';
    sector.allowed_user_ids = [owner.id, steward.id];
    const hidden = makePersistenceIsolationDescendant('hidden-launch-persistence', owner, sector.id);
    hidden.access_policy = 'owner_only';
    internal.state.descendants.push(hidden);
    assert.equal(store.listSectorsForUser(steward).some((item) => item.id === sector.id), true,
      'the containing sector must be visible to isolate descendant-level Owner-only denial');
    assert.equal(store.listDescendantsForUser(owner).some((item) => item.id === hidden.id), true,
      'the Original Owner must retain visibility of the Owner-only descendant');

    const beforePrimary = fs.readFileSync(dataFile);
    const beforeLastGood = fs.readFileSync(`${dataFile}.last-good`);
    const beforeAudit = structuredClone(internal.state.audit_logs);
    const beforeIncidents = structuredClone(internal.state.security_incidents);
    const attempt = withPrimaryRenameFailure(dataFile, () =>
      store.launchDescendantContained(hidden.id, steward)
    );

    assert.equal(attempt.injected, true, 'the primary persistence failure must be injected');
    assert.equal(attempt.result.ok, false, 'hidden descendant launch must remain denied');
    assert.equal(attempt.result.persistenceFailed, true, 'launch denial must report failed durable audit');
    assert.match(attempt.result.error || '', /not available to your account/i);
    assert.deepEqual(
      internal.state.audit_logs.filter((entry) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED'),
      beforeAudit,
      'failed denial audit must be rolled back from memory'
    );
    assert.ok(
      internal.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'persistence failure diagnostic must remain visible in memory'
    );
    assert.deepEqual(internal.state.security_incidents, beforeIncidents);
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary, 'primary durable state must remain byte-for-byte unchanged');
    assert.deepEqual(fs.readFileSync(`${dataFile}.last-good`), beforeLastGood, 'last-good durable state must remain byte-for-byte unchanged');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('hidden descendant bridge stays denied and rolls back incident state when persistence fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-hidden-bridge-persistence-'));
  const dataFile = join(root, 'state.json');
  try {
    const store = new RecursiveEarthStore({ dataFile, backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'seeded Owner and Steward fixtures must exist');

    const internal = store as unknown as {
      state: {
        sectors: EcosystemSector[];
        descendants: DescendantApp[];
        audit_logs: Array<{ event_type: string }>;
        security_incidents: unknown[];
      };
    };
    const sector = internal.state.sectors[0];
    assert.ok(sector, 'seeded sector fixture must exist');
    sector.status = 'active';
    sector.access_policy = 'authorized_loves';
    sector.allowed_user_ids = [owner.id, steward.id];
    const source = makePersistenceIsolationDescendant('hidden-bridge-source-persistence', owner, sector.id);
    const target = makePersistenceIsolationDescendant('hidden-bridge-target-persistence', owner, sector.id);
    source.access_policy = 'owner_only';
    target.access_policy = 'owner_only';
    internal.state.descendants.push(source, target);
    assert.equal(store.listSectorsForUser(steward).some((item) => item.id === sector.id), true,
      'the containing sector must be visible to isolate descendant-level Owner-only denial');
    assert.equal(store.listDescendantsForUser(owner).some((item) => item.id === source.id), true,
      'the Original Owner must retain visibility of the Owner-only source');
    assert.equal(store.listDescendantsForUser(owner).some((item) => item.id === target.id), true,
      'the Original Owner must retain visibility of the Owner-only target');

    const beforePrimary = fs.readFileSync(dataFile);
    const beforeLastGood = fs.readFileSync(`${dataFile}.last-good`);
    const beforeAudit = structuredClone(internal.state.audit_logs);
    const beforeIncidents = structuredClone(internal.state.security_incidents);
    const attempt = withPrimaryRenameFailure(dataFile, () =>
      store.executeInterDescendantBridgeCall(
        source.id,
        target.id,
        'read_public_status',
        steward
      )
    );

    assert.equal(attempt.injected, true, 'the primary persistence failure must be injected');
    assert.equal(attempt.result.ok, false, 'bridge invocation involving hidden descendants must remain denied');
    assert.equal(attempt.result.persistenceFailed, true, 'bridge denial must report failed incident persistence');
    assert.match(attempt.result.error || '', /not available to your account/i);
    assert.deepEqual(
      internal.state.audit_logs.filter((entry) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED'),
      beforeAudit,
      'failed incident audit must be rolled back from memory'
    );
    assert.ok(
      internal.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'persistence failure diagnostic must remain visible in memory'
    );
    assert.deepEqual(internal.state.security_incidents, beforeIncidents, 'failed security incident must be rolled back from memory');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary, 'primary durable state must remain byte-for-byte unchanged');
    assert.deepEqual(fs.readFileSync(`${dataFile}.last-good`), beforeLastGood, 'last-good durable state must remain byte-for-byte unchanged');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AT-136: unauthorized descendant policy edit stays denied and reports audit persistence failure', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-hidden-policy-persistence-'));
  const dataFile = join(root, 'state.json');
  try {
    const store = new RecursiveEarthStore({ dataFile, backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'seeded Owner and Steward fixtures must exist');

    const internal = store as unknown as {
      state: {
        sectors: EcosystemSector[];
        descendants: DescendantApp[];
        audit_logs: Array<{ event_type: string; resource_id: string | null }>;
      };
    };
    const ownerOnlySector = internal.state.sectors.find((sector) => sector.access_policy === 'owner_only');
    assert.ok(ownerOnlySector, 'seeded Owner-only sector fixture must exist');
    const hidden = makePersistenceIsolationDescendant(
      'hidden-policy-edit-persistence',
      owner,
      ownerOnlySector.id
    );
    internal.state.descendants.push(hidden);

    const beforePrimary = fs.readFileSync(dataFile);
    const beforeLastGood = fs.readFileSync(`${dataFile}.last-good`);
    const beforeAudit = structuredClone(internal.state.audit_logs);
    const attempt = withPrimaryRenameFailure(dataFile, () =>
      store.updateDescendantPolicy(hidden.id, { access_policy: 'authorized_loves' }, steward)
    );

    assert.equal(attempt.injected, true, 'unauthorized edit denial must attempt its durable audit');
    assert.equal(attempt.result.ok, false, 'hidden descendant policy edit must remain denied');
    assert.equal(attempt.result.persistenceFailed, true, 'store must expose failed denial-audit persistence');
    assert.match(attempt.result.error || '', /only the original owner or creator/i);
    assert.deepEqual(
      internal.state.audit_logs.filter((entry) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED'),
      beforeAudit,
      'failed denial audit must not remain as an uncommitted event'
    );
    assert.ok(
      internal.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'persistence failure diagnostic must remain visible in memory'
    );
    assert.equal(hidden.access_policy, 'sector_scoped', 'denied request must not change descendant policy');
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary, 'primary state must remain byte-for-byte unchanged');
    assert.deepEqual(
      fs.readFileSync(`${dataFile}.last-good`),
      beforeLastGood,
      'last-good state must remain byte-for-byte unchanged'
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AT-137: hidden descendant gateway denial reports failed durable audit persistence', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-hidden-gateway-persistence-'));
  const dataFile = join(root, 'state.json');
  try {
    const store = new RecursiveEarthStore({ dataFile, backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'seeded Owner and Steward fixtures must exist');

    const internal = store as unknown as {
      state: {
        sectors: EcosystemSector[];
        descendants: DescendantApp[];
        audit_logs: Array<{ event_type: string }>;
      };
    };
    const ownerOnlySector = internal.state.sectors.find((sector) => sector.access_policy === 'owner_only');
    const visibleSector = internal.state.sectors.find((sector) =>
      sector.access_policy !== 'owner_only' && sector.status !== 'archived'
    );
    assert.ok(ownerOnlySector && visibleSector, 'seeded visible and Owner-only sectors must exist');
    visibleSector.allowed_user_ids = [...new Set([...visibleSector.allowed_user_ids, steward.id])];
    const hidden = makePersistenceIsolationDescendant(
      'hidden-gateway-audit-persistence',
      owner,
      ownerOnlySector.id
    );
    internal.state.descendants.push(hidden);

    const beforePrimary = fs.readFileSync(dataFile);
    const beforeLastGood = fs.readFileSync(`${dataFile}.last-good`);
    const beforeAudit = structuredClone(internal.state.audit_logs);
    const attempt = withPrimaryRenameFailure(dataFile, () =>
      store.evaluateConnectionRequest({
        direction: 'internal_to_internal',
        source_kind: 'core_sector',
        source_id: visibleSector.id,
        target_kind: 'descendant_app',
        target_id: hidden.id,
      }, steward)
    );

    assert.equal(attempt.injected, true, 'hidden-target denial must attempt a durable audit');
    assert.equal(attempt.result.allowed, false, 'hidden descendant must remain inaccessible');
    assert.equal(attempt.result.decision, 'blocked_by_descendant_isolation');
    assert.equal(attempt.result.persistenceFailed, true, 'connection evaluation must expose failed denial-audit persistence');
    assert.deepEqual(
      internal.state.audit_logs.filter((entry) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED'),
      beforeAudit,
      'failed denial audit must be rolled back from memory'
    );
    assert.ok(
      internal.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
      'persistence failure diagnostic must remain visible in memory'
    );
    assert.deepEqual(fs.readFileSync(dataFile), beforePrimary, 'primary state must remain byte-for-byte unchanged');
    assert.deepEqual(
      fs.readFileSync(`${dataFile}.last-good`),
      beforeLastGood,
      'last-good state must remain byte-for-byte unchanged'
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('AT-138: remaining connection gateway denials expose durable audit failures', () => {
  const scenarios = [
    {
      name: 'malformed external URI',
      configure: (_store: RecursiveEarthStore, _state: any, actor: any) => actor,
      input: {
        direction: 'internal_to_external',
        source_kind: 'core_sector',
        source_id: 'synthetic-source',
        target_kind: 'external_service',
        target_id: 'synthetic-target',
        external_uri: 'http://[malformed',
      },
      expected: 'blocked_by_ssrf_guard',
    },
    {
      name: 'hidden sector endpoint',
      configure: (_store: RecursiveEarthStore, state: any, actor: any) => {
        const sector = state.sectors.find((item: EcosystemSector) => item.status !== 'archived');
        sector.id = 'synthetic-hidden-sector';
        sector.access_policy = 'authorized_loves';
        sector.allowed_user_ids = ['owner-only-fixture'];
        return actor;
      },
      input: {
        direction: 'internal_to_internal',
        source_kind: 'core_sector',
        source_id: 'synthetic-hidden-sector',
        target_kind: 'core_sector',
        target_id: 'synthetic-target-sector',
      },
      expected: 'blocked_by_owner_policy',
    },
    {
      name: 'restricted actor',
      configure: (_store: RecursiveEarthStore, _state: any, actor: any) => {
        actor.role = 'restricted';
        return actor;
      },
      input: {
        direction: 'internal_to_internal',
        source_kind: 'core_sector',
        source_id: 'synthetic-source',
        target_kind: 'core_sector',
        target_id: 'synthetic-target',
      },
      expected: 'blocked_by_user_permission',
    },
    {
      name: 'cross-ecosystem permission',
      configure: (_store: RecursiveEarthStore, state: any, actor: any) => {
        const source = state.sectors[0];
        const target = state.sectors[1];
        assert.ok(source && target, 'seeded positive and negative sector fixtures must exist');
        source.id = 'synthetic-positive';
        target.id = 'synthetic-negative';
        for (const sector of [source, target]) {
          sector.access_policy = 'authorized_loves';
          sector.allowed_user_ids = [actor.id];
        }
        actor.permissions.can_share_external = false;
        return actor;
      },
      input: {
        direction: 'positive_to_negative',
        source_kind: 'core_sector',
        source_id: 'synthetic-positive',
        target_kind: 'core_sector',
        target_id: 'synthetic-negative',
      },
      expected: 'blocked_by_owner_policy',
    },
    {
      name: 'external relay policy',
      configure: (_store: RecursiveEarthStore, state: any, actor: any) => {
        state.policies.allow_external_integrations = true;
        state.policies.allow_cross_user_sharing = false;
        actor.permissions.can_share_external = true;
        return actor;
      },
      input: {
        direction: 'external_to_external',
        source_kind: 'external_service',
        source_id: 'synthetic-external-source',
        target_kind: 'external_service',
        target_id: 'synthetic-external-target',
        external_uri: 'https://example.invalid',
      },
      expected: 'blocked_by_owner_policy',
    },
  ] as const;

  for (const scenario of scenarios) {
    const root = mkdtempSync(join(tmpdir(), 'recursive-earth-gateway-denial-'));
    const dataFile = join(root, 'state.json');
    try {
      const store = new RecursiveEarthStore({ dataFile, backupRoot: join(root, 'backups') });
      const users = store.listUsersForOwner();
      const steward = users.find((user) => user.role === 'steward')!;
      assert.ok(steward, 'seeded Steward fixture must exist');
      const internal = store as unknown as {
        state: {
          sectors: EcosystemSector[];
          policies: { allow_external_integrations: boolean; allow_cross_user_sharing: boolean };
          audit_logs: Array<{ event_type: string }>;
        };
      };
      const actor = scenario.configure(store, internal.state, steward);
      const beforePrimary = fs.readFileSync(dataFile);
      const beforeLastGood = fs.readFileSync(`${dataFile}.last-good`);
      const beforeAudit = structuredClone(internal.state.audit_logs);
      const attempt = withPrimaryRenameFailure(dataFile, () =>
        store.evaluateConnectionRequest(scenario.input as any, actor)
      );

      assert.equal(attempt.injected, true, `${scenario.name}: denial must attempt durable audit`);
      assert.equal(attempt.result.allowed, false, `${scenario.name}: must remain denied`);
      assert.equal(attempt.result.decision, scenario.expected, `${scenario.name}: preserve decision classification`);
      assert.equal(attempt.result.persistenceFailed, true, `${scenario.name}: expose failed audit persistence`);
      assert.deepEqual(
        internal.state.audit_logs.filter((entry) => entry.event_type !== 'PERSISTENCE_WRITE_FAILED'),
        beforeAudit,
        `${scenario.name}: failed denial audit must roll back from memory`
      );
      assert.ok(
        internal.state.audit_logs.some((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'),
        `${scenario.name}: retain in-memory persistence diagnostic`
      );
      assert.deepEqual(fs.readFileSync(dataFile), beforePrimary, `${scenario.name}: primary bytes unchanged`);
      assert.deepEqual(fs.readFileSync(`${dataFile}.last-good`), beforeLastGood, `${scenario.name}: last-good bytes unchanged`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
