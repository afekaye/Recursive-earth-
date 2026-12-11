import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { RecursiveEarthStore } from '../server/store';

test('critical Owner operations abort when their mandatory pre-operation backup fails', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-preop-gates-'));
  const dataFile = path.join(root, '.recursive-earth-state.json');
  const backupRoot = path.join(root, 'backups');
  try {
    const store = new RecursiveEarthStore({ dataFile, backupRoot });
    const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const target = store.listUsersForOwner().find((user) => user.role === 'steward')!;
    const coreSectorId = '20000000-0000-4000-8000-000000000001';
    const policyBefore = JSON.stringify(store.getPolicies());
    const sectorBefore = store.listSectorsForUser(owner).find((sector) => sector.id === coreSectorId)!;
    const sectorStatusBefore = sectorBefore.status;
    const recoinBefore = JSON.stringify(store.getRecoinState().policy);
    const targetBefore = store.listUsersForOwner().find((user) => user.id === target.id)!;
    const targetRoleBefore = targetBefore.role;
    const stateBeforeLifecycle = JSON.stringify(
      (store as unknown as { state: { creation_overrides?: Record<string, unknown> } }).state.creation_overrides || {}
    );

    fs.mkdirSync(backupRoot, { recursive: true });
    const localBackupDir = path.join(backupRoot, 'local');
    fs.rmSync(localBackupDir, { recursive: true, force: true });
    fs.writeFileSync(localBackupDir, 'backup-directory-blocked');

    const governance = store.updateUserGovernance(target.id, { role: 'restricted' }, owner);
    assert.equal(governance.ok, false);
    assert.equal(governance.code, 'PRE_OPERATION_BACKUP_FAILED');
    assert.equal(store.listUsersForOwner().find((user) => user.id === target.id)?.role, targetRoleBefore);

    const policies = store.updatePolicies({ allow_external_integrations: true }, owner);
    assert.equal(policies, null);
    assert.equal(JSON.stringify(store.getPolicies()), policyBefore);

    const sector = store.updateSector(coreSectorId, { status: 'archived' }, owner);
    assert.equal(sector, null);
    assert.equal(store.listSectorsForUser(owner).find((item) => item.id === coreSectorId)?.status, sectorStatusBefore);

    const recoin = store.updateRecoinPolicy({ login_coin_reward: 99 }, owner);
    assert.equal(recoin, null);
    assert.equal(JSON.stringify(store.getRecoinState().policy), recoinBefore);

    const lifecycle = store.updateCreationLifecycle('preop-gate-test-creation', 'retire', owner);
    assert.equal(lifecycle.ok, false);
    assert.equal(lifecycle.code, 'PRE_OPERATION_BACKUP_FAILED');
    assert.equal(
      JSON.stringify((store as unknown as { state: { creation_overrides?: Record<string, unknown> } }).state.creation_overrides || {}),
      stateBeforeLifecycle
    );

    const oldSecret = process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET;
    const oldPasscode = process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
    try {
      delete process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
      process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET = 'test-only-owner-claim-secret-with-32-chars';
      const claim = store.claimOwnerPassword(owner.email, 'Valid-Test-Password-123', process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET);
      assert.equal(claim.ok, false);
      assert.equal(claim.code, 'PRE_OPERATION_BACKUP_FAILED');
      const state = (store as unknown as { state: { owner_claimed: boolean; users: Array<{ role: string; password_hash: string | null }> } }).state;
      assert.equal(state.owner_claimed, false);
      assert.equal(state.users.find((user) => user.role === 'owner')?.password_hash, null);
    } finally {
      if (oldSecret === undefined) delete process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET;
      else process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET = oldSecret;
      if (oldPasscode === undefined) delete process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
      else process.env.RECURSIVE_EARTH_OWNER_PASSCODE = oldPasscode;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Supabase hydration checks its pre-sync backup before merge and any remote write-back', () => {
  const source = readFileSync(path.join(process.cwd(), 'server/store.ts'), 'utf8');
  const start = source.indexOf('public async hydrateAndSyncSupabase()');
  const end = source.indexOf('// Anti-Reverse-Engineering Security', start);
  assert.ok(start >= 0 && end > start);
  const method = source.slice(start, end);
  const backupCheck = method.indexOf('if (!preSyncBackup)');
  const merge = method.indexOf('mergeHydratedStateSafely(this.state, remote)');
  const firstRemoteWrite = method.indexOf('await syncProfileToSupabase');
  assert.ok(backupCheck >= 0);
  assert.ok(merge > backupCheck);
  assert.ok(firstRemoteWrite > backupCheck);
  assert.match(method.slice(backupCheck, merge), /backupBlocked: true/);
});
