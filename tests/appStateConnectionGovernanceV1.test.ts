import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAppStateConnectionProjectionV1,
  validateAppStateConnectionProjectionV1,
} from '../server/appStateConnectionGovernanceV1.ts';

const channel = {
  id: 'channel-01',
  name: 'Internal telemetry bus',
  direction: 'internal_to_internal',
  boundary_type: 'internal_contained',
  source_kind: 'descendant_app',
  source_id: 'descendant-01',
  source_label: 'Telemetry app',
  target_kind: 'core_sector',
  target_id: 'sector-quantum',
  target_label: 'Quantum sector',
  data_scope: 'Aggregated non-personal telemetry',
  status: 'approved',
  owner_approved: true,
  isolation_enforced: true,
  can_read: true,
  can_write: true,
  allowed_actions: ['read', 'write'],
  allowed_user_ids: ['user-opaque-01'],
  last_evaluated_at: '2026-12-06T00:00:00.000Z',
  notes: 'Local policy notes',
};

test('connection projection preserves descriptive metadata but forces every route blocked', () => {
  const result = buildAppStateConnectionProjectionV1({ connection_channels: [channel] });
  const projected = result.domains.connection_channels?.[0];
  assert.equal(projected?.status, 'blocked');
  assert.equal(projected?.owner_approved, false);
  assert.equal(projected?.isolation_enforced, true);
  assert.equal('can_read' in projected!, false);
  assert.equal('allowed_user_ids' in projected!, false);
  assert.equal('notes' in projected!, false);
  assert.equal(validateAppStateConnectionProjectionV1(result)?.source_sha256, result.source_sha256);
});

test('connection projection rejects unknown domains, unknown fields and malformed channel metadata', () => {
  assert.throws(() => buildAppStateConnectionProjectionV1({ users: [] }), /Only connection_channels/);
  assert.throws(() => buildAppStateConnectionProjectionV1({
    connection_channels: [{ ...channel, bearer_token: 'secret' }],
  }), /Unknown connection field/);
  assert.throws(() => buildAppStateConnectionProjectionV1({
    connection_channels: [{ ...channel, direction: 'unrestricted' }],
  }), /direction/);
  assert.throws(() => buildAppStateConnectionProjectionV1({
    connection_channels: [{ ...channel, last_evaluated_at: 'yesterday' }],
  }), /timestamp/);
});

test('connection projection accepts UUID endpoint IDs used by existing Recursive Earth records', () => {
  const result = buildAppStateConnectionProjectionV1({ connection_channels: [{
    ...channel,
    source_id: '30000000-0000-4000-8000-000000000001',
    target_id: '20000000-0000-4000-8000-000000000002',
  }] });
  assert.equal(result.domains.connection_channels?.[0].source_id, '30000000-0000-4000-8000-000000000001');
});

test('connection projection rejects contact data, duplicate IDs and oversized collections', () => {
  assert.throws(() => buildAppStateConnectionProjectionV1({
    connection_channels: [{ ...channel, source_label: 'Contact owner@example.test' }],
  }), /source_label/);
  assert.throws(() => buildAppStateConnectionProjectionV1({
    connection_channels: [channel, channel],
  }), /Duplicate/);
  assert.throws(() => buildAppStateConnectionProjectionV1({
    connection_channels: Array(501).fill(channel),
  }), /collection/);
});

test('connection projection never accepts remotely re-enabled or tampered routes', () => {
  const result = buildAppStateConnectionProjectionV1({ connection_channels: [channel] });
  const enabled = {
    ...result,
    domains: { connection_channels: [{
      ...result.domains.connection_channels![0],
      status: 'approved',
      owner_approved: true,
    }] },
  };
  assert.equal(validateAppStateConnectionProjectionV1(enabled), null);
  assert.equal(validateAppStateConnectionProjectionV1({
    ...result,
    source_sha256: '0'.repeat(64),
  }), null);
  assert.equal(validateAppStateConnectionProjectionV1({ ...result, unexpected: 'ignored-field' }), null);
});

test('connection projection validates security flags and opaque references', () => {
  assert.throws(() => buildAppStateConnectionProjectionV1({
    connection_channels: [{ ...channel, owner_approved: 'true' }],
  }), /owner_approved/);
  assert.throws(() => buildAppStateConnectionProjectionV1({
    connection_channels: [{ ...channel, source_id: 'owner@example.test' }],
  }), /source_id/);
});
