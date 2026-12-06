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
  assert.equal(validateAppStateProjectionV2({ ...result, source_sha256: '0'.repeat(64) }), null);
  assert.equal(validateAppStateProjectionV2({
    ...result,
    domains: { sectors: [{ ...result.domains.sectors![0], access_policy: 'public_read' }] },
  }), null);
});
