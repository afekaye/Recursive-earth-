import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAppStateHardwareProjectionV1,
  validateAppStateHardwareProjectionV1,
} from '../server/appStateHardwareProjectionV1.ts';

const profile = {
  id: 'hardware-profile-ibm-01',
  provider: 'ibm_quantum',
  backend_name: 'ibm_brisbane',
  qubit_capacity: 127,
  connectivity: 'heavy_hex',
  status: 'authorized_ready',
  requires_owner_approval: false,
  notes: 'Private operator notes must not be exported.',
};

test('hardware metadata projection strips notes and forces disconnected Owner-gated state', () => {
  const result = buildAppStateHardwareProjectionV1({ hardware_profiles: [profile] });
  const projected = result.domains.hardware_profiles![0];
  assert.equal(projected.status, 'disconnected');
  assert.equal(projected.requires_owner_approval, true);
  assert.equal('notes' in projected, false);
  assert.equal(validateAppStateHardwareProjectionV1(result)?.source_sha256, result.source_sha256);
});

test('hardware projection rejects unknown domains and injected credential fields', () => {
  assert.throws(() => buildAppStateHardwareProjectionV1({ users: [] }), /not approved/);
  assert.throws(() => buildAppStateHardwareProjectionV1({
    hardware_profiles: [{ ...profile, api_key: 'secret' }],
  }), /Unknown hardware profile field/);
  assert.throws(() => buildAppStateHardwareProjectionV1({
    hardware_profiles: [{ ...profile, endpoint: 'https://example.test' }],
  }), /Unknown hardware profile field/);
});

test('hardware projection validates identifiers, labels, capacities and source states', () => {
  assert.throws(() => buildAppStateHardwareProjectionV1({
    hardware_profiles: [{ ...profile, id: 'bad id' }],
  }), /identifier/);
  assert.throws(() => buildAppStateHardwareProjectionV1({
    hardware_profiles: [{ ...profile, provider: 'operator@example.test' }],
  }), /provider/);
  assert.throws(() => buildAppStateHardwareProjectionV1({
    hardware_profiles: [{ ...profile, qubit_capacity: 0 }],
  }), /capacity/);
  assert.throws(() => buildAppStateHardwareProjectionV1({
    hardware_profiles: [{ ...profile, qubit_capacity: 10_001 }],
  }), /capacity/);
  assert.throws(() => buildAppStateHardwareProjectionV1({
    hardware_profiles: [{ ...profile, status: 'connected' }],
  }), /status/);
});

test('hardware projection rejects duplicate IDs and oversized collections', () => {
  assert.throws(() => buildAppStateHardwareProjectionV1({
    hardware_profiles: [profile, profile],
  }), /Duplicate/);
  assert.throws(() => buildAppStateHardwareProjectionV1({
    hardware_profiles: Array(101).fill(profile),
  }), /collection/);
});

test('serialized hardware envelope rejects authorization escalation and tampering', () => {
  const result = buildAppStateHardwareProjectionV1({ hardware_profiles: [profile] });
  const original = result.domains.hardware_profiles![0];
  const escalated = { ...result, domains: { hardware_profiles: [{ ...original, status: 'authorized_ready' }] } };
  assert.equal(validateAppStateHardwareProjectionV1(escalated), null);
  const approvalRemoved = { ...result, domains: { hardware_profiles: [{ ...original, requires_owner_approval: false }] } };
  assert.equal(validateAppStateHardwareProjectionV1(approvalRemoved), null);
  assert.equal(validateAppStateHardwareProjectionV1({
    ...result,
    source_sha256: '0'.repeat(64),
  }), null);
  assert.equal(validateAppStateHardwareProjectionV1({ ...result, unexpected: 'ignored-field' }), null);
});

test('hardware projection never enables provider connections', () => {
  const result = buildAppStateHardwareProjectionV1({ hardware_profiles: [profile] });
  for (const item of result.domains.hardware_profiles!) {
    assert.equal(item.status, 'disconnected');
    assert.equal(item.requires_owner_approval, true);
  }
  assert.equal(JSON.stringify(result).includes('Private operator notes'), false);
});
