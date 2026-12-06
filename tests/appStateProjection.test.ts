import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  buildAppStateProjection,
  validateAppStateProjection,
  APP_STATE_INCLUDED_DOMAINS,
  APP_STATE_EXCLUDED_DOMAINS,
} from '../server/appStateProjection.ts';

test('projection includes only reviewed generic domains and is deterministic', () => {
  const source = {
    owner_email: 'owner@example.invalid',
    owner_claimed: true,
    users: [{ id: 'u1', password_hash: 'must-not-cross' }],
    policies: { allow_external_integrations: false },
    sectors: [{ id: 's1', access_policy: 'owner_only' }],
    descendants: [{ id: 'protected-lineage' }],
    recoin_wallets: [{ id: 'w1', balance: 100 }],
    afekaye_sessions: [{ id: 'session1' }],
  };
  const first = buildAppStateProjection(source);
  const second = buildAppStateProjection(source);
  assert.deepEqual(first, second);
  assert.deepEqual(Object.keys(first.domains), ['sectors']);
  assert.equal(validateAppStateProjection(first)?.source_sha256, first.source_sha256);
});

test('projection rejects credential-like fields nested inside an otherwise included domain', () => {
  assert.throws(() => buildAppStateProjection({
    desktop_preferences: { user1: { theme: 'dark', access_token: 'secret' } },
  }), /prohibited/);
  assert.throws(() => buildAppStateProjection({
    quantum_experiments: [{ id: 'q1', api_key: 'secret' }],
  }), /prohibited/);
  assert.throws(() => buildAppStateProjection({
    desktop_preferences: { user1: { refreshToken: 'secret' } },
  }), /prohibited/);
  assert.throws(() => buildAppStateProjection({
    desktop_preferences: { user1: { passkeyCredential: 'secret' } },
  }), /prohibited/);
});

test('projection rejects nested personal contact data and permission-bearing identity lists', () => {
  const prohibited = [
    { security_incidents: [{ actor_email: 'person@example.invalid', source_ip: '192.0.2.1' }] },
    { actor_isolations: { actor1: { actor_email: 'person@example.invalid' } } },
    { ip_exceptions: [{ user_email: 'person@example.invalid' }] },
    { social_communities: [{ id: 'c1', member_ids: ['user-1'] }] },
    { sectors: [{ id: 's1', allowed_user_ids: ['user-1'] }] },
    { reverse_engineering_cases: [{ id: 'r1', created_by_name: 'Person' }] },
    { ucre_records: [{ id: 'u1', creator_name: 'Person' }] },
  ];
  for (const source of prohibited) {
    assert.throws(() => buildAppStateProjection(source), /prohibited/);
  }
});

test('projection rejects nested direct identifiers, device identifiers and personal profile fields', () => {
  const prohibited = [
    { desktop_preferences: { user_id: 'u1', theme: 'dark' } },
    { security_incidents: [{ actor_id: 'u1', ip: '192.0.2.1' }] },
    { sandbox_simulations: [{ created_by: 'u1' }] },
    { social_communities: [{ member_id: 'u1' }] },
    { game_modules: [{ assigned_user_id: 'u1' }] },
    { digital_twins: [{ device_id: 'device-1' }] },
    { digital_twins: [{ full_name: 'Person' }] },
    { desktop_preferences: { user1: { phone_number: '+10000000000' } } },
  ];
  for (const source of prohibited) {
    assert.throws(() => buildAppStateProjection(source), /prohibited/);
  }
});

test('projection rejects unclassified future top-level state fields', () => {
  assert.throws(() => buildAppStateProjection({
    sectors: [],
    future_sensitive_domain: [{ secret: 'unknown' }],
  }), /Unclassified application-state field/);
});

test('projection rejects non-JSON values, non-finite numbers and excessive nesting', () => {
  assert.throws(() => buildAppStateProjection({ sectors: [{ value: Number.NaN }] }), /Non-finite/);
  assert.throws(() => buildAppStateProjection({ sectors: [{ value: new Date() }] }), /Non-JSON/);
  let nested: unknown = 'leaf';
  for (let i = 0; i < 35; i += 1) nested = { child: nested };
  assert.throws(() => buildAppStateProjection({ sectors: nested }), /nesting/);
});

test('projection validator detects tampering and unknown domains', () => {
  const projection = buildAppStateProjection({ sectors: [{ id: 's1' }] });
  assert.equal(validateAppStateProjection(projection)?.source_sha256, projection.source_sha256);
  assert.equal(validateAppStateProjection({ ...projection, source_sha256: '0'.repeat(64) }), null);
  assert.equal(validateAppStateProjection({
    ...projection,
    domains: { ...projection.domains, users: [{ password_hash: 'x' }] },
  }), null);
  assert.equal(validateAppStateProjection({
    ...projection,
    unexpected: 'ignored-field',
  }), null);
});

test('every current RecursiveEarthState top-level field has an explicit serialization classification', () => {
  const source = fs.readFileSync('server/store.ts', 'utf8');
  const match = source.match(/interface RecursiveEarthState\s*\{([\s\S]*?)^\}/m);
  assert.ok(match, 'RecursiveEarthState interface must be found');
  const fields = [...match[1].matchAll(/^  ([a-z][a-z0-9_]*)\??:/gm)].map((item) => item[1]);
  const included = new Set<string>(APP_STATE_INCLUDED_DOMAINS);
  const excluded = APP_STATE_EXCLUDED_DOMAINS;
  assert.ok(fields.length >= 40, 'guard against accidentally parsing an incomplete interface');
  for (const field of fields) {
    assert.ok(included.has(field) || excluded.has(field), `Unclassified RecursiveEarthState field: ${field}`);
  }
  assert.equal(new Set([...included, ...excluded]).size, included.size + excluded.size,
    'a state field cannot be both included and excluded');
});
