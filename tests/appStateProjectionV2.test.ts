import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAppStateProjectionV2,
  validateAppStateProjectionV2,
} from '../server/appStateProjectionV2.ts';

const sector = {
  id: 'sector-core',
  code: 'CORE',
  name: 'Core',
  description: 'Core ecosystem sector',
  status: 'active',
  access_policy: 'public_read',
  architecture_version: '2.4.0',
  allowed_user_ids: ['user-private-1'],
  governance_notes: 'Owner-only internal notes',
  updated_at: '2026-12-06T00:00:00.000Z',
};

test('v2 projects sector catalogue metadata and forces restrictive access', () => {
  const result = buildAppStateProjectionV2({ sectors: [sector] });
  assert.equal(result.schema_version, 2);
  assert.equal(result.domains.sectors?.[0].access_policy, 'owner_only');
  assert.equal('allowed_user_ids' in result.domains.sectors![0], false);
  assert.equal('governance_notes' in result.domains.sectors![0], false);
  assert.equal(validateAppStateProjectionV2(result)?.source_sha256, result.source_sha256);
});

test('v2 rejects unknown domains and unknown nested sector fields', () => {
  assert.throws(() => buildAppStateProjectionV2({ desktop_preferences: {} }), /not yet approved/);
  assert.throws(() => buildAppStateProjectionV2({
    sectors: [{ ...sector, access_token: 'secret' }],
  }), /Unknown sector field/);
});

test('v2 rejects malformed fields, timestamps, duplicate IDs and oversized collections', () => {
  assert.throws(() => buildAppStateProjectionV2({ sectors: [{ ...sector, status: 'enabled' }] }), /status/);
  assert.throws(() => buildAppStateProjectionV2({ sectors: [{ ...sector, updated_at: 'yesterday' }] }), /updated_at/);
  assert.throws(() => buildAppStateProjectionV2({ sectors: [sector, sector] }), /Duplicate/);
  assert.throws(() => buildAppStateProjectionV2({ sectors: Array(501).fill(sector) }), /collection/);
});

test('v2 validator rejects tampering and never accepts v1 envelopes', () => {
  const result = buildAppStateProjectionV2({ sectors: [sector] });
  assert.equal(validateAppStateProjectionV2({ ...result, schema_version: 1 }), null);
  assert.equal(validateAppStateProjectionV2({ ...result, unexpected: 'ignored-field' }), null);
  assert.equal(validateAppStateProjectionV2({ ...result, source_sha256: '0'.repeat(64) }), null);
  assert.equal(validateAppStateProjectionV2({
    ...result,
    domains: { sectors: [{ ...result.domains.sectors![0], access_policy: 'public_read' }] },
  }), null);
});

const policies = {
  id: 'platform-policy',
  allow_new_descendants: true,
  allow_external_integrations: false,
  allow_commercialization: false,
  allow_protected_exports: false,
  allow_cross_user_sharing: false,
  allow_quantum_hardware_connectors: false,
  require_owner_approval_for_re: true,
  allow_afekaye_collective_answer: false,
  allow_will_assistant: true,
  allow_social_external_bridges: false,
  allow_sponsorship_intelligence: false,
  allow_os_interoperability: false,
  architecture_release_channel: '2.4.0-sovereign',
  updated_at: '2026-12-06T00:00:00.000Z',
};

test('governance projection exposes release metadata but never policy switches or IDs', () => {
  const result = buildAppStateProjectionV2({ policies });
  assert.deepEqual(result.domains.governance, {
    architecture_release_channel: '2.4.0-sovereign',
    updated_at: '2026-12-06T00:00:00.000Z',
  });
  assert.equal(JSON.stringify(result).includes('allow_commercialization'), false);
  assert.equal(JSON.stringify(result).includes('platform-policy'), false);
  assert.equal(validateAppStateProjectionV2(result)?.source_sha256, result.source_sha256);
});

test('governance projection rejects malformed switches and injected fields', () => {
  assert.throws(() => buildAppStateProjectionV2({
    policies: { ...policies, allow_cross_user_sharing: 'true' },
  }), /governance switch/);
  assert.throws(() => buildAppStateProjectionV2({
    policies: { ...policies, owner_email: 'owner@example.test' },
  }), /Unknown governance field/);
});

test('v2 rejects invalid source access policies and malformed identity references', () => {
  assert.throws(() => buildAppStateProjectionV2({
    sectors: [{ ...sector, access_policy: 'unrestricted' }],
  }), /access_policy/);
  assert.throws(() => buildAppStateProjectionV2({
    sectors: [{ ...sector, allowed_user_ids: ['user-1', 'user-1'] }],
  }), /reference/);
  assert.throws(() => buildAppStateProjectionV2({
    sectors: [{ ...sector, allowed_user_ids: ['owner@example.test'] }],
  }), /reference/);
  assert.throws(() => buildAppStateProjectionV2({
    sectors: [{ ...sector, allowed_user_ids: ['bad\\u0000id'] }],
  }), /reference/);
});

test('v2 rejects empty governance identifiers', () => {
  assert.throws(() => buildAppStateProjectionV2({
    policies: { ...policies, id: '' },
  }), /governance id/);
});

test('v2 rejects contact details in sector display text without rejecting timestamps', () => {
  assert.throws(() => buildAppStateProjectionV2({
    sectors: [{ ...sector, description: 'Contact owner@example.test for access' }],
  }), /personal contact data/);
  assert.throws(() => buildAppStateProjectionV2({
    sectors: [{ ...sector, name: 'Call +1 415 555 0199' }],
  }), /personal contact data/);
  assert.doesNotThrow(() => buildAppStateProjectionV2({ sectors: [sector], policies }));
});
