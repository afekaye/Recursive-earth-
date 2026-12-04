import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecursiveEarthStore } from '../server/store';

test('dual ecosystem snapshots expose private runs, reports, and checkpoints only to their creator or Owner', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-dual-snapshot-access-'));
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
        sandbox_simulations: { id: string; created_by: string }[];
        balance_reports: { id: string; created_by: string }[];
        ecosystem_checkpoints: { id: string; created_by: string }[];
      };
    };
    internal.state.sandbox_simulations = [
      { id: 'owner-sandbox', created_by: owner.email },
      { id: 'steward-sandbox', created_by: steward.email },
    ];
    internal.state.balance_reports = [
      { id: 'owner-balance', created_by: owner.email },
      { id: 'steward-balance', created_by: steward.email },
    ];
    internal.state.ecosystem_checkpoints = [
      { id: 'owner-checkpoint', created_by: owner.email },
      { id: 'steward-checkpoint', created_by: steward.email },
    ];

    const stewardView = store.getDualEcosystemSnapshot(steward);
    assert.deepEqual(stewardView.sandbox_simulations.map((item) => item.id), ['steward-sandbox']);
    assert.deepEqual(stewardView.balance_reports.map((item) => item.id), ['steward-balance']);
    assert.deepEqual(stewardView.ecosystem_checkpoints.map((item) => item.id), ['steward-checkpoint']);

    const ownerView = store.getDualEcosystemSnapshot(owner);
    assert.deepEqual(ownerView.sandbox_simulations.map((item) => item.id), ['owner-sandbox', 'steward-sandbox']);
    assert.deepEqual(ownerView.balance_reports.map((item) => item.id), ['owner-balance', 'steward-balance']);
    assert.deepEqual(ownerView.ecosystem_checkpoints.map((item) => item.id), ['owner-checkpoint', 'steward-checkpoint']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
