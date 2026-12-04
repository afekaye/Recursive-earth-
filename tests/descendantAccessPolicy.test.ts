import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecursiveEarthStore } from '../server/store';
import type { DescendantApp, EcosystemSector } from '../src/types/recursiveEarth';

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
    const allowed = store.createDescendant(params, steward);
    assert.equal(allowed.ok, true, 'an explicitly permitted Steward may create in the sector');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
