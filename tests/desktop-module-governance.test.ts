import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { RecursiveEarthStore } from '../server/store.ts';

function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-desktop-governance-'));
  const store = new RecursiveEarthStore({
    dataFile: path.join(dir, '.recursive-earth-state.json'),
    backupRoot: path.join(dir, 'backups'),
  });
  const owner = store.listUsersForOwner().find((user) => user.role === 'owner');
  assert.ok(owner, 'test fixture must include the original Owner');
  const provisioned = store.createLoveUser({
    email: `desktop-governance-${crypto.randomUUID()}@example.test`,
    display_name: 'Desktop Governance Test Love',
    role: 'love',
    clearance_tier: 3,
    password: 'Test-Only-Password-2026!',
    permissions: {
      ...owner.permissions,
      can_use_will: false,
      can_manage_sponsorship: false,
      can_share_external: false,
    },
    actor: owner,
  });
  assert.equal(provisioned.ok, true);
  const love = provisioned.user!;
  store.updatePolicies(
    {
      allow_will_assistant: true,
      allow_os_interoperability: true,
      allow_sponsorship_intelligence: true,
      allow_social_external_bridges: false,
      allow_external_integrations: false,
    },
    owner
  );
  return { dir, store, owner, love };
}

test('WILL access requires explicit Owner clearance for a Love account', () => {
  const { dir, store, owner, love } = createFixture();
  try {
    assert.equal(store.hasWillAccess(love), false);
    const granted = store.updateUserGovernance(
      love.id,
      { permissions: { can_use_will: true } },
      owner
    );
    assert.equal(granted.ok, true);
    assert.equal(store.hasWillAccess(granted.user!), true);
    assert.equal(store.hasWillAccess(owner), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('non-Owner OS interoperability profiles remain pending Owner review', () => {
  const { dir, store, love } = createFixture();
  try {
    const result = store.registerOsProfile(
      {
        name: 'Test contained runtime',
        architecture_kind: 'desktop',
        os_family: 'Test OS',
        sandbox_mode: 'strict_container',
        capabilities: ['read-only telemetry'],
        notes: 'Test-only profile; no host connector is activated.',
      },
      love
    );
    assert.equal(result.ok, true);
    assert.equal(result.profile?.status, 'owner_review_required');
    assert.equal(result.profile?.owner_approved, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('social communities downgrade non-Owner owner-only visibility and block external notices by default', () => {
  const { dir, store, love } = createFixture();
  try {
    const created = store.createSocialCommunity(
      {
        name: 'Internal test community',
        description: 'Governance regression fixture.',
        visibility: 'owner_only',
      },
      love
    );
    assert.equal(created.ok, true);
    assert.equal(created.community?.visibility, 'internal_loves');
    assert.equal(created.community?.external_bridge_enabled, false);

    const external = store.postSocialMessage(
      created.community!.id,
      'This must remain blocked.',
      'governed_external_notice',
      love
    );
    assert.equal(external.ok, false);
    assert.match(external.error || '', /external social notices are blocked/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sponsorship requests require explicit permission and Owner policy remains in force', () => {
  const { dir, store, owner, love } = createFixture();
  try {
    const denied = store.createSponsorshipRequest(
      {
        sponsor_name: 'Test sponsor',
        category: 'research_grant',
        target_scope: 'Internal research',
        requested_support: 'No external commitment',
        notes: 'Regression fixture only.',
      },
      love
    );
    assert.equal(denied.ok, false);

    const granted = store.updateUserGovernance(
      love.id,
      { permissions: { can_manage_sponsorship: true } },
      owner
    );
    assert.equal(granted.ok, true);
    const allowed = store.createSponsorshipRequest(
      {
        sponsor_name: 'Test sponsor',
        category: 'research_grant',
        target_scope: 'Internal research',
        requested_support: 'No external commitment',
        notes: 'Regression fixture only.',
      },
      granted.user!
    );
    assert.equal(allowed.ok, true);

    store.updatePolicies({ allow_sponsorship_intelligence: false }, owner);
    const policyBlocked = store.createSponsorshipRequest(
      {
        sponsor_name: 'Second test sponsor',
        category: 'compute_credits',
        target_scope: 'Internal research',
        requested_support: 'No external commitment',
      },
      granted.user!
    );
    assert.equal(policyBlocked.ok, false);
    assert.match(policyBlocked.error || '', /disabled by Owner policy/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Creation Registry lifecycle mutation remains Owner-only at the store boundary', () => {
  const { dir, store, owner, love } = createFixture();
  try {
    const created = store.createGameModule(
      {
        name: 'Registry lifecycle fixture',
        genre: 'ecosystem_sim',
        description: 'Test-only module for Owner lifecycle authorization.',
      },
      owner
    );
    assert.equal(created.ok, true);
    const denied = store.updateCreationLifecycle(created.module!.id, 'pause', love);
    assert.equal(denied.ok, false);
    const allowed = store.updateCreationLifecycle(created.module!.id, 'pause', owner);
    assert.equal(allowed.ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('restricted accounts cannot list communities or post internal messages', () => {
  const { dir, store, owner, love } = createFixture();
  try {
    const community = store.createSocialCommunity(
      {
        name: 'Restricted-access fixture',
        description: 'Test-only community.',
        visibility: 'internal_loves',
      },
      owner
    );
    assert.equal(community.ok, true);
    const updated = store.updateUserGovernance(love.id, { role: 'restricted' }, owner);
    assert.equal(updated.ok, true);
    assert.deepEqual(store.listSocialCommunities(updated.user!), []);
    const post = store.postSocialMessage(
      community.community!.id,
      'Restricted message must be denied.',
      'internal_network',
      updated.user!
    );
    assert.equal(post.ok, false);
    assert.match(post.error || '', /restricted accounts cannot post/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
