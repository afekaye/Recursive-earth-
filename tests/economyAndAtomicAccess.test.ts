import test from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, fsyncSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecursiveEarthStore } from '../server/store';
import { RecoinTransferProtocolPoc, createRecoinTransferSnapshot, verifyRecoinTransferSnapshot } from '../server/recoinTransferProtocol.poc';
import { createRecoinTransferFileCommitAdapter } from '../server/recoinTransferFileStore.poc';
import { applyDurableOfflineServerReceipt, createOfflineOutboxSnapshot, enqueueForAuthenticatedActor, listOfflineOutboxForActor, prepareOfflineReplay, quarantineLegacyOfflineEntries } from '../server/offlineOutboxIsolation.poc';
import type { DurableOfflineServerReceipt, OfflineOutboxSnapshot } from '../server/offlineOutboxIsolation.poc';
import type { EcosystemUser } from '../src/types/recursiveEarth';

function atomicInput(title: string) {
  return {
    title,
    scale_level: 'atomic' as const,
    epistemic_status: 'simulation' as const,
    atomic_model_summary: 'Isolated access-control regression design.',
    materials_spec: ['simulated silicon lattice'],
    safety_constraints: ['simulation only'],
    machine_name: `${title} simulation rig`,
    bom_items: ['simulated frame'],
    manufacturing_plan: 'No physical manufacturing; isolated test fixture.',
    cnc_or_instruction_program: 'SIMULATION ONLY',
  };
}

test('RECOIN and Atomic Earth require explicit permissions and scope private records', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-economy-access-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    const love = users.find((user) => user.role === 'love')!;
    assert.ok(owner && steward && love, 'seeded Owner, Steward, and Love fixtures must exist');

    const missingFlags = {
      ...steward,
      permissions: { ...steward.permissions },
    } as EcosystemUser;
    delete (missingFlags.permissions as unknown as Record<string, unknown>).can_access_recoin;
    delete (missingFlags.permissions as unknown as Record<string, unknown>).can_access_atomic_earth;

    assert.equal(store.hasRecoinAccess(missingFlags), false);
    assert.equal(
      store.awardVerifiedRecoin({
        recipient: missingFlags,
        amount: 10,
        reason: 'Unauthorized reward attempt',
        verified_source_type: 'test',
        verified_source_id: 'no-access',
        dedupeKey: 'no-access-reward',
      }).entry,
      null
    );
    assert.equal(
      store.awardLoginCoin(missingFlags, 'no-access-login-session').awarded,
      false
    );
    assert.equal(store.getRecoinState(missingFlags).ledger.length, 0);
    assert.deepEqual(store.getRecoinState(missingFlags).balances, {});
    assert.equal(store.getEconomyOverview(missingFlags).wallets.length, 0);
    assert.equal(store.getEconomyOverview(missingFlags).love_contributions.length, 0);
    assert.equal(
      store.transferRecoin({ to_wallet_id: 'wallet-treasury', amount: 10, note: 'blocked test' }, missingFlags).ok,
      false
    );
    assert.equal(
      store.submitLoveContribution({
        love_category: 'idea',
        title: 'Blocked contribution',
        description: 'This contribution should be rejected without explicit RECOIN permission.',
      }, missingFlags).ok,
      false
    );
    assert.throws(
      () => store.registerValueAsset({
        title: 'Blocked value asset',
        asset_kind: 'creation',
        valuation_units: 10,
        valuation_method: 'test',
        evidence: [],
      }, missingFlags),
      /RECOIN access requires explicit/
    );

    assert.equal(store.hasRecoinAccess(steward), true);
    assert.equal(store.hasRecoinAccess({ ...steward, role: 'restricted' } as EcosystemUser), false);
    assert.equal(store.hasRecoinAccess(owner), true);

    assert.equal(store.hasAtomicEarthAccess(missingFlags), false);
    assert.deepEqual(store.getAtomicEarthOverview(missingFlags).projects, []);
    assert.deepEqual(store.getAtomicEarthOverview(missingFlags).digital_twins, []);
    assert.throws(
      () => store.createAtomicProject(atomicInput('Blocked Atomic Project'), missingFlags),
      /ATOMIC-EARTH access requires explicit/
    );
    assert.equal(store.hasAtomicEarthAccess(steward), true);
    assert.equal(store.hasAtomicEarthAccess({ ...steward, role: 'restricted' } as EcosystemUser), false);
    assert.equal(store.hasAtomicEarthAccess(owner), true);

    const stewardProject = store.createAtomicProject(atomicInput('Steward Atomic Project'), steward).project;
    const ownerProject = store.createAtomicProject(atomicInput('Owner Atomic Project'), owner).project;

    const stewardOverview = store.getAtomicEarthOverview(steward);
    assert.ok(stewardOverview.projects.some((project) => project.id === stewardProject.id));
    assert.equal(stewardOverview.projects.some((project) => project.id === ownerProject.id), false);
    assert.ok(stewardOverview.digital_twins.every((twin) => twin.project_id === stewardProject.id));

    const ownerOverview = store.getAtomicEarthOverview(owner);
    assert.ok(ownerOverview.projects.some((project) => project.id === stewardProject.id));
    assert.ok(ownerOverview.projects.some((project) => project.id === ownerProject.id));

    assert.equal(
      store.advanceAtomicLifecycle(stewardProject.id, 'simulated', love).ok,
      false,
      'another Love must not advance a project created by the Steward'
    );
    assert.equal(
      store.advanceAtomicLifecycle(stewardProject.id, 'simulated', steward).ok,
      true,
      'the project creator may advance within the permitted lifecycle stages'
    );

    assert.equal(
      store.recordReinvestment({
        source_creation: stewardProject.id,
        income_units: 100,
        reinvestment_target: 'test reinvestment',
        allocation_pct: 25,
        notes: 'creator-owned source',
      }, steward).ok,
      true
    );
    assert.equal(
      store.recordReinvestment({
        source_creation: ownerProject.id,
        income_units: 100,
        reinvestment_target: 'unauthorized source',
        allocation_pct: 25,
        notes: 'must not attach to another creator project',
      }, steward).ok,
      false
    );
    assert.equal(
      store.recordReinvestment({
        source_creation: stewardProject.id,
        income_units: 100,
        reinvestment_target: 'no permission',
        allocation_pct: 25,
        notes: 'missing flag',
      }, missingFlags).ok,
      false
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('RECOIN and Atomic Earth HTTP routes enforce the server access predicates', () => {
  const source = readFileSync(join(process.cwd(), 'server.ts'), 'utf8');
  assert.match(source, /app\.get\('\/api\/recoin\/status'[\s\S]*?hasRecoinAccess\(user\)/);
  assert.match(source, /app\.get\('\/api\/economy\/overview'[\s\S]*?hasRecoinAccess\(user\)/);
  assert.match(source, /app\.post\('\/api\/economy\/transfer'[\s\S]*?hasRecoinAccess\(user\)/);
  assert.match(source, /app\.patch\('\/api\/owner\/recoin\/policy'[\s\S]*?requireOwner[\s\S]*?store\.updateRecoinPolicy[\s\S]*?catch[\s\S]*?res\.status\(status\)/);
  assert.match(source, /app\.get\('\/api\/atomic-earth\/overview'[\s\S]*?hasAtomicEarthAccess\(user\)/);
  assert.match(source, /app\.post\('\/api\/atomic-earth\/projects'[\s\S]*?hasAtomicEarthAccess\(user\)/);
  assert.match(source, /atomic_overview:\s*store\.getAtomicEarthOverview\(user\)/);
});


test('RECOIN personal economy views isolate contribution, value, and ULVEES records', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-private-views-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    const love = users.find((user) => user.role === 'love')!;
    const permittedSteward = {
      ...steward,
      permissions: { ...steward.permissions, can_access_recoin: true },
    } as EcosystemUser;
    const permittedLove = {
      ...love,
      permissions: { ...love.permissions, can_access_recoin: true },
    } as EcosystemUser;

    assert.equal(store.submitLoveContribution({
      love_category: 'idea',
      title: 'Steward private contribution',
      description: 'A steward-only contribution used to verify personal record isolation.',
    }, permittedSteward).ok, true);
    assert.equal(store.submitLoveContribution({
      love_category: 'idea',
      title: 'Love private contribution',
      description: 'A Love-only contribution used to verify personal record isolation.',
    }, permittedLove).ok, true);

    const stewardView = store.getEconomyOverview(permittedSteward);
    const loveView = store.getEconomyOverview(permittedLove);
    assert.ok(stewardView.wallets.every((wallet) => wallet.owner_type === 'user' && wallet.owner_id === steward.id));
    assert.ok(loveView.wallets.every((wallet) => wallet.owner_type === 'user' && wallet.owner_id === love.id));
    assert.ok(loveView.intelligence.treasury_reserve > 0, 'aggregate treasury transparency remains available without exposing wallet rows');
    assert.ok(stewardView.love_contributions.every((record) => record.contributor_id === steward.id));
    assert.ok(loveView.love_contributions.every((record) => record.contributor_id === love.id));
    assert.ok(stewardView.value_registry.every((item) => item.attribution === steward.email));
    assert.ok(loveView.value_registry.every((item) => item.attribution === love.email));
    assert.ok(stewardView.ulvees_exchanges.every((record) =>
      record.to_wallet_id === `wallet-user-${steward.id}`
    ));
    assert.ok(loveView.ulvees_exchanges.every((record) =>
      record.to_wallet_id === `wallet-user-${love.id}`
    ));
    assert.equal(store.getEconomyOverview(owner).love_contributions.length >= 2, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RECOIN preserves Treasury deposits and pauses unverified peer/system transfers', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-wallet-target-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const steward = users.find((user) => user.role === 'steward')!;
    const love = users.find((user) => user.role === 'love')!;
    const owner = users.find((user) => user.role === 'owner')!;
    store.updateRecoinPolicy({ enabled: true }, owner);
    const permittedSteward = {
      ...steward,
      permissions: { ...steward.permissions, can_access_recoin: true },
    } as EcosystemUser;
    const permittedLove = {
      ...love,
      permissions: { ...love.permissions, can_access_recoin: true },
    } as EcosystemUser;

    assert.ok(store.awardVerifiedRecoin({
      recipient: permittedSteward,
      amount: 20,
      reason: 'Verified test reward',
      verified_source_type: 'test',
      verified_source_id: 'treasury-transfer-test',
      dedupeKey: 'treasury-transfer-test',
    }).awardedAmount > 0);

    assert.equal(
      store.transferRecoin({ to_wallet_id: 'wallet-treasury', amount: 10, note: 'Treasury contribution' }, permittedSteward).ok,
      true,
      'non-Owner users may contribute earned RECOIN to the canonical Treasury'
    );
    assert.equal(
      store.transferRecoin({ to_wallet_id: 'wallet-intel-negative', amount: 10, note: 'must be Owner-only' }, permittedSteward).ok,
      false
    );

    assert.ok(store.awardVerifiedRecoin({
      recipient: permittedLove,
      amount: 10,
      reason: 'Recipient test wallet seed',
      verified_source_type: 'test',
      verified_source_id: 'peer-transfer-test',
      dedupeKey: 'peer-transfer-test',
    }).awardedAmount > 0);
    assert.ok(store.awardVerifiedRecoin({
      recipient: owner,
      amount: 10,
      reason: 'Owner system-wallet test seed',
      verified_source_type: 'test',
      verified_source_id: 'owner-system-transfer-test',
      dedupeKey: 'owner-system-transfer-test',
    }).awardedAmount > 0);
    assert.equal(
      store.transferRecoin({ to_wallet_id: `wallet-user-${love.id}`, amount: 5, note: 'peer transfer' }, permittedSteward).ok,
      false,
      'peer transfers stay paused until relationship verification, recipient consent, and Owner authorization are recorded'
    );

    assert.equal(
      store.transferRecoin({ to_wallet_id: 'wallet-intel-negative', amount: 1, note: 'Owner-authorized system movement' }, owner).ok,
      true,
      'Owner retains authority over internal system wallet transfers'
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('RECOIN does not reseed empty wallets when ledger history exists', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-missing-wallet-history-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internal = store as unknown as {
      state: { recoin_wallets: unknown[]; recoin_ledger: unknown[] };
    };
    internal.state.recoin_wallets = [];
    internal.state.recoin_ledger = [{ id: 'historical-entry-must-be-preserved' }];
    assert.throws(
      () => store.getEconomyOverview(owner),
      /wallet records are missing while ledger history exists/
    );
    assert.equal(internal.state.recoin_wallets.length, 0, 'must not invent replacement balances');
    assert.equal(internal.state.recoin_ledger.length, 1, 'must preserve existing ledger history');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('RECOIN frozen wallets reject every verified reward path without ledger or balance changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-frozen-award-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const steward = store.listUsersForOwner().find((user) => user.role === 'steward')!;
    const permitted = { ...steward, permissions: { ...steward.permissions, can_access_recoin: true } } as EcosystemUser;
    store.updateRecoinPolicy({ enabled: true }, owner);
    store.getEconomyOverview(permitted);
    const internal = store as unknown as { state: { recoin_wallets: Array<{ id: string; frozen: boolean; balance: number }> ; recoin_ledger: unknown[] } };
    const wallet = internal.state.recoin_wallets.find((item) => item.id === `wallet-user-${steward.id}`)!;
    wallet.frozen = true;
    const beforeBalance = wallet.balance;
    const beforeLedger = internal.state.recoin_ledger.length;
    const award = store.awardVerifiedRecoin({
      recipient: permitted, amount: 10, reason: 'Verified frozen-wallet reward',
      verified_source_type: 'test', verified_source_id: 'frozen-wallet',
      dedupeKey: 'frozen-wallet-award',
    });
    assert.equal(award.awardedAmount, 0);
    assert.equal(award.entry, null);
    assert.equal(wallet.balance, beforeBalance);
    assert.equal(internal.state.recoin_ledger.length, beforeLedger);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RECOIN transfers reject fractional, unsafe, zero and negative amounts instead of rounding', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-transfer-amount-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const steward = store.listUsersForOwner().find((user) => user.role === 'steward')!;
    const permitted = { ...steward, permissions: { ...steward.permissions, can_access_recoin: true } } as EcosystemUser;
    store.updateRecoinPolicy({ enabled: true }, owner);
    for (const amount of [0.4, 1.5, 0, -1, Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal(
        store.transferRecoin({ to_wallet_id: 'wallet-treasury', amount, note: 'invalid amount test' }, permitted).ok,
        false,
        `must reject invalid transfer amount ${amount}`
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('RECOIN verified rewards, login rewards and transfers roll back completely when durable persistence fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-atomic-persist-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const steward = store.listUsersForOwner().find((user) => user.role === 'steward')!;
    const permitted = { ...steward, permissions: { ...steward.permissions, can_access_recoin: true } } as EcosystemUser;
    store.updateRecoinPolicy({ enabled: true }, owner);
    store.getEconomyOverview(permitted);
    const internal = store as unknown as {
      state: unknown;
      persistToDisk: () => void;
      lastPersistError: string | null;
      lastPersistPrimaryCommitted: boolean;
    };
    const originalPersist = internal.persistToDisk;
    const assertRollback = (run: () => unknown) => {
      const before = JSON.stringify(internal.state);
      internal.persistToDisk = () => { internal.lastPersistPrimaryCommitted = false; internal.lastPersistError = 'simulated atomic write failure'; };
      run();
      internal.persistToDisk = originalPersist;
      internal.lastPersistError = null;
      assert.equal(JSON.stringify(internal.state), before, 'failed RECOIN persistence must restore the exact prior in-memory state');
    };

    assertRollback(() => store.awardVerifiedRecoin({
      recipient: permitted, amount: 10, reason: 'Atomic persistence test reward',
      verified_source_type: 'test', verified_source_id: 'atomic-reward',
      dedupeKey: 'atomic-reward',
    }));
    assertRollback(() => store.awardLoginCoin(permitted, 'atomic-login-session'));
    const seed = store.awardVerifiedRecoin({
      recipient: permitted, amount: 20, reason: 'Seed earned balance for transfer rollback',
      verified_source_type: 'test', verified_source_id: 'atomic-transfer-seed',
      dedupeKey: 'atomic-transfer-seed',
    });
    assert.equal(seed.awardedAmount, 20);
    assertRollback(() => store.transferRecoin({
      to_wallet_id: 'wallet-treasury', amount: 5, note: 'Atomic transfer persistence test',
    }, permitted));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('pending RECOIN awards preserve requested amounts and require Owner approval or rejection', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-owner-decisions-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find(user => user.role === 'owner')!;
    const steward = users.find(user => user.role === 'steward')!;
    store.updateRecoinPolicy({ enabled: true, require_owner_approval_above: 10 }, owner);

    const pending = store.awardVerifiedRecoin({
      recipient: steward, amount: 25, reason: 'Verified reward requiring Owner decision',
      verified_source_type: 'test', verified_source_id: 'pending-approval-1',
      dedupeKey: 'pending-approval-1',
    });
    assert.equal(pending.awardedAmount, 0);
    assert.equal(pending.entry?.status, 'pending_owner_approval');
    assert.equal(pending.entry?.amount, 0);
    assert.equal(pending.entry?.requested_amount, 25);
    assert.equal(
      store.getEconomyOverview(owner).wallets.find(wallet => wallet.owner_id === steward.id)?.earned_balance,
      0,
      'pending award must not credit the recipient wallet'
    );

    const denied = store.decidePendingRecoinAward(pending.entry!.id, 'approve', steward);
    assert.equal(denied.ok, false, 'a non-Owner cannot decide a pending award');
    assert.equal(store.listPendingRecoinAwards(steward).length, 0);
    assert.equal(store.listPendingRecoinAwards(owner).length, 1);

    const approved = store.decidePendingRecoinAward(pending.entry!.id, 'approve', owner, 'Evidence reviewed and approved.');
    assert.equal(approved.ok, true);
    assert.equal(approved.status, 'awarded');
    assert.equal(approved.amount, 25);
    const approvedEntry = store.getRecoinState(owner).ledger.find(entry => entry.id === pending.entry!.id)!;
    assert.equal(approvedEntry.amount, 25);
    assert.equal(approvedEntry.owner_decision?.decision, 'approved');
    assert.equal(approvedEntry.owner_decision?.decided_by_id, owner.id);
    assert.equal(store.getEconomyOverview(owner).wallets.find(wallet => wallet.owner_id === steward.id)?.earned_balance, 25);
    assert.equal(store.decidePendingRecoinAward(pending.entry!.id, 'approve', owner).ok, false,
      'a decided award cannot be approved twice');

    const rejectedPending = store.awardVerifiedRecoin({
      recipient: steward, amount: 30, reason: 'Second verified reward requiring rejection',
      verified_source_type: 'test', verified_source_id: 'pending-rejection-1',
      dedupeKey: 'pending-rejection-1',
    });
    assert.equal(rejectedPending.entry?.status, 'pending_owner_approval');
    const rejected = store.decidePendingRecoinAward(rejectedPending.entry!.id, 'reject', owner, 'Insufficient evidence.');
    assert.equal(rejected.ok, true);
    assert.equal(rejected.status, 'rejected_owner');
    const rejectedEntry = store.getRecoinState(owner).ledger.find(entry => entry.id === rejectedPending.entry!.id)!;
    assert.equal(rejectedEntry.amount, 0);
    assert.equal(rejectedEntry.requested_amount, 30);
    assert.equal(rejectedEntry.owner_decision?.decision, 'rejected');
    assert.equal(store.getEconomyOverview(owner).wallets.find(wallet => wallet.owner_id === steward.id)?.earned_balance, 25,
      'rejected award must not credit the recipient wallet');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pending RECOIN approvals fail closed when the requested amount would exceed the daily cap', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-owner-cap-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find(user => user.role === 'owner')!;
    const steward = users.find(user => user.role === 'steward')!;
    store.updateRecoinPolicy({
      enabled: true,
      require_owner_approval_above: 10,
      daily_user_cap: 30,
    }, owner);
    const first = store.awardVerifiedRecoin({
      recipient: steward, amount: 20, reason: 'First approved pending award',
      verified_source_type: 'test', verified_source_id: 'cap-pending-1',
      dedupeKey: 'cap-pending-1',
    });
    const second = store.awardVerifiedRecoin({
      recipient: steward, amount: 15, reason: 'Second pending award exceeds cap',
      verified_source_type: 'test', verified_source_id: 'cap-pending-2',
      dedupeKey: 'cap-pending-2',
    });
    assert.equal(first.entry?.status, 'pending_owner_approval');
    assert.equal(second.entry?.status, 'pending_owner_approval',
      'both requests are pending before either Owner decision is made');

    const internal = store as unknown as { state: { recoin_ledger: any[] } };
    const firstEntry = internal.state.recoin_ledger.find(entry => entry.id === first.entry!.id)!;
    firstEntry.created_at = new Date(Date.now() - 86_400_000).toISOString();
    assert.equal(store.decidePendingRecoinAward(first.entry!.id, 'approve', owner).ok, true);

    const before = JSON.stringify(store.getRecoinState(owner).ledger);
    const result = store.decidePendingRecoinAward(second.entry!.id, 'approve', owner);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /daily RECOIN issuance limit/);
    assert.equal(JSON.stringify(store.getRecoinState(owner).ledger), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('pending RECOIN listing and decision endpoints are Owner-only', () => {
  const serverSource = readFileSync(join(process.cwd(), 'server.ts'), 'utf8');
  assert.match(serverSource, /app\.get\('\/api\/owner\/recoin\/awards\/pending', requireAuth, requireOwner/);
  assert.match(serverSource, /app\.post\('\/api\/owner\/recoin\/awards\/:id\/decision', requireAuth, requireOwner/);
});


test('LOVE contribution submission and pending records commit together in one durable write without RECOIN issuance', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-love-pending-atomic-'));
  try {
    const dataFile = join(root, 'state.json');
    const backupRoot = join(root, 'backups');
    const store = new RecursiveEarthStore({ dataFile, backupRoot });
    const users = store.listUsersForOwner();
    const owner = users.find(user => user.role === 'owner')!;
    const steward = users.find(user => user.role === 'steward')!;
    const permittedSteward = {
      ...steward,
      permissions: { ...steward.permissions, can_access_recoin: true },
    } as EcosystemUser;
    store.updateRecoinPolicy({ enabled: true, love_contribution_base_reward: 18 }, owner);

    const internal = store as unknown as {
      state: { recoin_ledger: any[] };
      persistToDisk: (targetState?: unknown) => void;
    };
    const ledgerBefore = internal.state.recoin_ledger.length;
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    internal.persistToDisk = function (targetState) {
      calls++;
      originalPersist.call(store, targetState);
    };

    const result = store.submitLoveContribution({
      love_category: 'idea',
      title: 'Atomic pending LOVE contribution',
      description: 'The contribution is pending until evidence and Owner approval are verified.',
    }, permittedSteward);

    internal.persistToDisk = originalPersist;
    assert.equal(result.ok, true);
    assert.equal(calls, 1, 'submission, pending value record, ULVEES record and audit share one persistence attempt');
    assert.equal(result.contribution?.status, 'pending_review');
    assert.equal(result.contribution?.recoin_awarded, 0);
    assert.equal(result.value_item?.valuation_units, 0);
    assert.equal(result.value_item?.owner_approved, false);
    assert.equal(result.ulvees_record?.status, 'pending_review');
    assert.equal(result.ulvees_record?.recoin_amount, 0);

    const persisted = JSON.parse(readFileSync(dataFile, 'utf8'));
    assert.ok(persisted.love_contributions.some((item: any) => item.id === result.contribution!.id));
    assert.ok(persisted.value_registry.some((item: any) => item.id === result.value_item!.id));
    assert.ok(persisted.ulvees_exchanges.some((item: any) => item.id === result.ulvees_record!.id));
    assert.equal(persisted.recoin_ledger.length, ledgerBefore);
    assert.equal(persisted.recoin_ledger.some((item: any) => item.verified_source_id === result.contribution!.id), false);

    const restarted = new RecursiveEarthStore({ dataFile, backupRoot });
    const restartedOwner = restarted.listUsersForOwner().find(user => user.role === 'owner')!;
    const ownerView = restarted.getEconomyOverview(restartedOwner);
    assert.ok(ownerView.love_contributions.some(item => item.id === result.contribution!.id));
    assert.ok(ownerView.value_registry.some(item => item.id === result.value_item!.id));
    assert.equal(restarted.getRecoinState(restartedOwner).ledger.length, ledgerBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('LOVE contribution submission rolls back all pending records when the primary commit fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-love-atomic-failure-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find(user => user.role === 'owner')!;
    const steward = users.find(user => user.role === 'steward')!;
    store.updateRecoinPolicy({ enabled: true, love_contribution_base_reward: 18 }, owner);
    const internal = store as unknown as {
      state: unknown;
      persistToDisk: () => void;
      lastPersistError: string | null;
      lastPersistPrimaryCommitted: boolean;
    };
    const before = JSON.stringify(internal.state);
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    internal.persistToDisk = () => {
      calls++;
      internal.lastPersistPrimaryCommitted = false;
      internal.lastPersistError = 'injected primary state write failure';
    };

    const result = store.submitLoveContribution({
      love_category: 'idea',
      title: 'Uncommitted LOVE contribution',
      description: 'No contribution or reward may survive failed primary persistence.',
    }, steward);

    internal.persistToDisk = originalPersist;
    internal.lastPersistError = null;
    assert.equal(calls, 1);
    assert.equal(result.ok, false);
    assert.equal(JSON.stringify(internal.state), before,
      'failed primary commit must roll back the contribution, pending value item, ULVEES record and audit together');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('NEGATIVE sandbox scenario requests remain unexecuted and cannot issue RECOIN', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-negative-sandbox-pending-'));
  try {
    const dataFile = join(root, 'state.json');
    const backupRoot = join(root, 'backups');
    const store = new RecursiveEarthStore({ dataFile, backupRoot });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    store.updateRecoinPolicy({ enabled: true }, owner);
    const internal = store as unknown as {
      state: { recoin_ledger: any[]; recoin_wallets: any[] };
      persistToDisk: (targetState?: unknown) => void;
    };
    const ledgerBefore = internal.state.recoin_ledger.length;
    const walletIdsBefore = internal.state.recoin_wallets.map(wallet => wallet.id).sort();
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    internal.persistToDisk = function (targetState) {
      calls++;
      originalPersist.call(store, targetState);
    };
    const result = store.runNegativeSandboxSimulation({
      scenario_type: 'failure_cascade',
      title: 'Pending negative scenario request',
      target_model: 'Synthetic isolated topology',
    }, owner);
    internal.persistToDisk = originalPersist;

    assert.equal(result.ok, true);
    assert.equal(calls, 1);
    assert.equal(result.simulation?.execution_status, 'not_executed');
    assert.equal(result.simulation?.validation_status, 'pending_review');
    assert.equal(result.simulation?.isolated_sandbox, false);
    assert.equal(result.simulation?.production_data_touched, false);
    assert.equal(result.simulation?.resilience_score, 0);
    assert.equal(result.simulation?.findings.length, 0);
    assert.equal(result.simulation?.recovery_steps.length, 0);
    assert.equal(result.simulation?.rollback_verified, false);
    assert.equal(result.simulation?.recoin_awarded, 0);
    assert.equal(internal.state.recoin_ledger.length, ledgerBefore);
    assert.deepEqual(internal.state.recoin_wallets.map(wallet => wallet.id).sort(), walletIdsBefore);

    const persisted = JSON.parse(readFileSync(dataFile, 'utf8'));
    assert.ok(persisted.sandbox_simulations.some((run: any) =>
      run.id === result.simulation!.id && run.execution_status === 'not_executed' &&
      run.validation_status === 'pending_review' && run.recoin_awarded === 0
    ));
    assert.equal(persisted.recoin_ledger.length, ledgerBefore);
    assert.equal(persisted.recoin_ledger.some((entry: any) => entry.verified_source_id === result.simulation!.id), false);

    const restarted = new RecursiveEarthStore({ dataFile, backupRoot });
    const restartedOwner = restarted.listUsersForOwner().find(user => user.role === 'owner')!;
    const saved = restarted.getDualEcosystemSnapshot(restartedOwner).sandbox_simulations
      .find(run => run.id === result.simulation!.id);
    assert.equal(saved?.execution_status, 'not_executed');
    assert.equal(saved?.validation_status, 'pending_review');
    assert.equal(restarted.getRecoinState(restartedOwner).ledger.length, ledgerBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('NEGATIVE sandbox scenario request rolls back when primary persistence fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-negative-sandbox-failure-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    store.updateRecoinPolicy({ enabled: true }, owner);
    const internal = store as unknown as {
      state: unknown;
      persistToDisk: () => void;
      lastPersistError: string | null;
      lastPersistPrimaryCommitted: boolean;
    };
    const before = JSON.stringify(internal.state);
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    internal.persistToDisk = () => {
      calls++;
      internal.lastPersistPrimaryCommitted = false;
      internal.lastPersistError = 'injected primary write failure';
    };
    const result = store.runNegativeSandboxSimulation({
      scenario_type: 'failure_cascade',
      title: 'Uncommitted negative scenario request',
      target_model: 'Synthetic isolated topology',
    }, owner);
    internal.persistToDisk = originalPersist;
    internal.lastPersistError = null;
    assert.equal(calls, 1);
    assert.equal(result.ok, false);
    assert.equal(JSON.stringify(internal.state), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('NEGATIVE challenges remain pending and cannot issue RECOIN without independent validation', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-negative-challenge-pending-'));
  try {
    const dataFile = join(root, 'state.json');
    const backupRoot = join(root, 'backups');
    const store = new RecursiveEarthStore({ dataFile, backupRoot });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    store.updateRecoinPolicy({ enabled: true }, owner);
    const internal = store as unknown as {
      state: { recoin_ledger: any[]; recoin_wallets: any[] };
    };
    const ledgerBefore = internal.state.recoin_ledger.length;
    const walletIdsBefore = internal.state.recoin_wallets.map(wallet => wallet.id).sort();

    const first = store.executeNegativeChallenge({
      target_scope: 'Offline recovery boundary',
      target_title: 'Retry amplification',
      challenge_thesis: 'A persistent retry queue can amplify stale mutations after a partial write failure.',
      severity: 'high',
    }, owner);
    const second = store.executeNegativeChallenge({
      target_scope: 'Offline recovery boundary',
      target_title: 'Unique title must not bypass evidence review',
      challenge_thesis: 'A paraphrased queue replay can create a second claim without proof of impact.',
      severity: 'critical',
    }, owner);

    for (const result of [first, second]) {
      assert.equal(result.ok, true);
      assert.equal(result.challenge?.manufactured_risk_check, 'pending_review');
      assert.equal(result.challenge?.validation_status, 'pending_review');
      assert.ok(result.challenge?.validation_note);
      assert.equal(result.challenge?.recoin_awarded, 0);
      assert.equal(result.challenge?.hidden_weaknesses.length, 0);
      assert.equal(result.challenge?.contradictions.length, 0);
    }
    assert.equal(internal.state.recoin_ledger.length, ledgerBefore);
    assert.deepEqual(internal.state.recoin_wallets.map(wallet => wallet.id).sort(), walletIdsBefore);

    const persisted = JSON.parse(readFileSync(dataFile, 'utf8'));
    assert.equal(persisted.negative_challenges.length, 2);
    assert.ok(persisted.negative_challenges.every((item: any) =>
      item.manufactured_risk_check === 'pending_review' &&
      item.validation_status === 'pending_review' &&
      item.recoin_awarded === 0 &&
      item.hidden_weaknesses.length === 0 &&
      item.contradictions.length === 0
    ));
    assert.equal(persisted.recoin_ledger.length, ledgerBefore);

    const restarted = new RecursiveEarthStore({ dataFile, backupRoot });
    const restartedOwner = restarted.listUsersForOwner().find(user => user.role === 'owner')!;
    assert.equal(restarted.listNegativeChallenges().filter(item => item.validation_status === 'pending_review').length, 2);
    assert.equal(restarted.getRecoinState(restartedOwner).ledger.length, ledgerBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('NEGATIVE challenge submission rolls back its pending record when primary persistence fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-negative-challenge-failure-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    store.updateRecoinPolicy({ enabled: true }, owner);
    const internal = store as unknown as {
      state: unknown;
      persistToDisk: () => void;
      lastPersistError: string | null;
      lastPersistPrimaryCommitted: boolean;
    };
    const before = JSON.stringify(internal.state);
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    internal.persistToDisk = () => {
      calls++;
      internal.lastPersistPrimaryCommitted = false;
      internal.lastPersistError = 'injected primary write failure';
    };
    const result = store.executeNegativeChallenge({
      target_scope: 'Offline recovery boundary',
      target_title: 'Uncommitted challenge',
      challenge_thesis: 'A stale cache can permit retry amplification after a partial persistence failure.',
      severity: 'high',
    }, owner);
    internal.persistToDisk = originalPersist;
    internal.lastPersistError = null;
    assert.equal(calls, 1);
    assert.equal(result.ok, false);
    assert.equal(JSON.stringify(internal.state), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('BALANCE snapshots remain provisional and cannot issue RECOIN before independent validation', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-balance-pending-'));
  try {
    const dataFile = join(root, 'state.json');
    const backupRoot = join(root, 'backups');
    const store = new RecursiveEarthStore({ dataFile, backupRoot });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    store.updateRecoinPolicy({ enabled: true }, owner);
    const internal = store as unknown as {
      state: { recoin_ledger: any[]; recoin_wallets: any[]; sandbox_simulations: any[] };
      persistToDisk: (targetState?: unknown) => void;
    };
    const ledgerBefore = internal.state.recoin_ledger.length;
    const walletIdsBefore = internal.state.recoin_wallets.map(wallet => wallet.id).sort();
    // Legacy template scores must not be treated as verified sandbox evidence.
    internal.state.sandbox_simulations.push({
      id: 'legacy-unverified-sandbox-score',
      resilience_score: 99,
      rollback_verified: true,
      created_at: new Date().toISOString(),
    } as any);
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    internal.persistToDisk = function (targetState) {
      calls++;
      originalPersist.call(store, targetState);
    };

    const report = store.createBalanceComparison({
      title: 'Provisional BALANCE report',
      topic: 'No independent validation receipt',
      evaluation_scope: 'ecosystem',
    }, owner);
    internal.persistToDisk = originalPersist;

    assert.equal(calls, 1);
    assert.equal(report.validation_status, 'pending_review');
    assert.equal(report.neutral_observer_enforced, false);
    assert.ok(report.validation_note);
    assert.equal(report.recoin_awarded, 0);
    assert.equal(report.positive_metrics.reliability_score, 0);
    assert.equal(report.positive_metrics.security_score, 0);
    assert.equal(report.negative_metrics.reliability_score, 0);
    assert.equal(report.negative_metrics.security_score, 0);
    assert.ok(report.negative_evidence.some(line => line.includes('0 execution(s) have a verified runner receipt')));
    assert.match(report.recommendation, /provisional snapshot only/i);
    assert.equal(internal.state.recoin_ledger.length, ledgerBefore);
    assert.deepEqual(internal.state.recoin_wallets.map(wallet => wallet.id).sort(), walletIdsBefore);

    const persisted = JSON.parse(readFileSync(dataFile, 'utf8'));
    assert.ok(persisted.balance_reports.some((item: any) =>
      item.id === report.id && item.validation_status === 'pending_review' &&
      item.neutral_observer_enforced === false && item.recoin_awarded === 0
    ));
    assert.equal(persisted.recoin_ledger.length, ledgerBefore);
    assert.equal(persisted.recoin_ledger.some((entry: any) =>
      entry.verified_source_id === report.id && entry.issuance_category === 'balance_intelligence'
    ), false);

    const restarted = new RecursiveEarthStore({ dataFile, backupRoot });
    const restartedOwner = restarted.listUsersForOwner().find(user => user.role === 'owner')!;
    const restartedState = restarted as unknown as { state: { balance_reports: any[] } };
    const saved = restartedState.state.balance_reports.find(item => item.id === report.id);
    assert.equal(saved?.validation_status, 'pending_review');
    assert.equal(saved?.neutral_observer_enforced, false);
    assert.equal(restarted.getRecoinState(restartedOwner).ledger.length, ledgerBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('BALANCE provisional snapshot rolls back when the primary commit fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-balance-atomic-failure-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    store.updateRecoinPolicy({ enabled: true }, owner);
    const internal = store as unknown as {
      state: unknown;
      persistToDisk: () => void;
      lastPersistError: string | null;
      lastPersistPrimaryCommitted: boolean;
    };
    const before = JSON.stringify(internal.state);
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    internal.persistToDisk = () => {
      calls++;
      internal.lastPersistPrimaryCommitted = false;
      internal.lastPersistError = 'injected primary state write failure';
    };
    assert.throws(() => store.createBalanceComparison({
      title: 'Uncommitted BALANCE report',
      topic: 'Failure injection',
      evaluation_scope: 'ecosystem',
    }, owner), /primary state commit failed/);
    internal.persistToDisk = originalPersist;
    internal.lastPersistError = null;
    assert.equal(calls, 1);
    assert.equal(JSON.stringify(internal.state), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('descendant creation records an untested blueprint and issues no RECOIN before validation', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-descendant-pending-'));
  try {
    const dataFile = join(root, 'state.json');
    const backupRoot = join(root, 'backups');
    const store = new RecursiveEarthStore({ dataFile, backupRoot });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    store.updateRecoinPolicy({ enabled: true, positive_reward_amount: 12 }, owner);
    const internal = store as unknown as {
      state: { recoin_ledger: any[]; recoin_wallets: any[]; ucre_records: any[] };
      persistToDisk: (targetState?: unknown) => void;
    };
    const ledgerBefore = internal.state.recoin_ledger.length;
    const ownerWalletBefore = internal.state.recoin_wallets.find(wallet =>
      wallet.owner_type === 'user' && wallet.owner_id === owner.id
    )?.balance;
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    internal.persistToDisk = function (targetState) {
      calls++;
      originalPersist.call(store, targetState);
    };
    const result = store.createDescendant({
      name: 'Pending validation descendant',
      purpose: 'Verify descendant creation does not imply testing or verified value.',
      sector_id: '20000000-0000-4000-8000-000000000004',
      ecosystem_face: 'positive',
      parent_descendant_id: null,
      access_policy: 'authorized_loves',
      permissions: {
        allow_fork: false, allow_export: false, allow_reverse_engineering: false,
        allow_commercialization: false, allow_external_share: false,
      },
      protected_resources: [],
      runtime: 'Test runtime',
      modules: ['CoreIdentity', 'PolicyGuard'],
    }, owner);
    internal.persistToDisk = originalPersist;

    assert.equal(result.ok, true);
    assert.equal(calls, 1);
    const persisted = JSON.parse(readFileSync(dataFile, 'utf8'));
    assert.ok(persisted.descendants.some((item: any) => item.id === result.descendant!.id));
    const ucre = persisted.ucre_records.find((item: any) => item.creation_id === result.descendant!.id);
    assert.ok(ucre);
    assert.equal(ucre.lifecycle_stage, 'designed');
    assert.equal(ucre.testing_status, 'untested');
    assert.ok(persisted.recoin_wallets.some((item: any) =>
      item.id === `wallet-desc-${result.descendant!.id}` && item.balance === 0
    ));
    assert.ok(persisted.recoin_wallets.every((wallet: any) =>
      wallet.balance === 0 && wallet.generosity_balance === 0 &&
      wallet.earned_balance === 0 && wallet.login_rewards_balance === 0
    ), 'descendant wallet creation must not bootstrap unrelated funded wallets');
    assert.equal(persisted.recoin_wallets.some((wallet: any) => wallet.owner_type === 'user'), false,
      'descendant creation must not silently create unrelated user generosity wallets');
    assert.equal(persisted.recoin_ledger.length, ledgerBefore);
    assert.equal(persisted.recoin_ledger.some((entry: any) =>
      entry.verified_source_id === result.descendant!.id && entry.issuance_category === 'positive_intelligence'
    ), false);
    assert.equal(persisted.recoin_wallets.find((wallet: any) =>
      wallet.owner_type === 'user' && wallet.owner_id === owner.id
    )?.balance, ownerWalletBefore);

    const restarted = new RecursiveEarthStore({ dataFile, backupRoot });
    const restartedOwner = restarted.listUsersForOwner().find(user => user.role === 'owner')!;
    assert.ok(restarted.getDescendantById(result.descendant!.id));
    const restartedUcre = (restarted as unknown as { state: { ucre_records: any[] } }).state.ucre_records
      .find(item => item.creation_id === result.descendant!.id);
    assert.equal(restartedUcre?.lifecycle_stage, 'designed');
    assert.equal(restartedUcre?.testing_status, 'untested');
    assert.equal(restarted.getRecoinState(restartedOwner).ledger.length, ledgerBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('descendant creation blocks missing wallet state when ledger history exists without partial mutation', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-descendant-wallet-integrity-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    const internal = store as unknown as {
      state: { recoin_wallets: any[]; recoin_ledger: any[] };
      descendantSeals: Map<string, unknown>;
    };
    internal.state.recoin_wallets = [];
    internal.state.recoin_ledger.push({ id: 'synthetic-existing-ledger-history' });
    const before = JSON.stringify(internal.state);
    const sealsBefore = internal.descendantSeals.size;

    const result = store.createDescendant({
      name: 'Blocked wallet-integrity descendant',
      purpose: 'Must not trigger automatic RECOIN wallet bootstrap when financial history exists.',
      sector_id: '20000000-0000-4000-8000-000000000004',
      ecosystem_face: 'positive',
      parent_descendant_id: null,
      access_policy: 'authorized_loves',
      permissions: {
        allow_fork: false, allow_export: false, allow_reverse_engineering: false,
        allow_commercialization: false, allow_external_share: false,
      },
      protected_resources: [],
      runtime: 'Test runtime',
      modules: ['CoreIdentity'],
    }, owner);

    assert.equal(result.ok, false);
    assert.match(result.error || '', /wallet records are missing while ledger history exists/i);
    assert.equal(JSON.stringify(internal.state), before,
      'wallet-integrity block must not leave a descendant, UCRE record, wallet or audit mutation');
    assert.equal(internal.descendantSeals.size, sealsBefore,
      'wallet-integrity block must not leave a descendant seal');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('descendant creation rolls back UCRE, zero-balance wallet and seal when primary persistence fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-descendant-atomic-failure-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    store.updateRecoinPolicy({ enabled: true, positive_reward_amount: 12 }, owner);
    const internal = store as unknown as {
      state: unknown;
      descendantSeals: Map<string, unknown>;
      persistToDisk: () => void;
      lastPersistError: string | null;
      lastPersistPrimaryCommitted: boolean;
    };
    const before = JSON.stringify(internal.state);
    const sealsBefore = internal.descendantSeals.size;
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    internal.persistToDisk = () => {
      calls++;
      internal.lastPersistPrimaryCommitted = false;
      internal.lastPersistError = 'injected primary write failure';
    };
    const result = store.createDescendant({
      name: 'Uncommitted descendant',
      purpose: 'Must not survive failed primary persistence.',
      sector_id: '20000000-0000-4000-8000-000000000004',
      ecosystem_face: 'positive',
      parent_descendant_id: null,
      access_policy: 'authorized_loves',
      permissions: {
        allow_fork: false, allow_export: false, allow_reverse_engineering: false,
        allow_commercialization: false, allow_external_share: false,
      },
      protected_resources: [],
      runtime: 'Test runtime',
      modules: ['CoreIdentity'],
    }, owner);
    internal.persistToDisk = originalPersist;
    internal.lastPersistError = null;
    assert.equal(calls, 1);
    assert.equal(result.ok, false);
    assert.equal(JSON.stringify(internal.state), before);
    assert.equal(internal.descendantSeals.size, sealsBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('offline descendant reconciliation treats primary commit as applied despite shadow backup failure', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-offline-shadow-commit-'));
  try {
    const dataFile = join(root, 'state.json');
    const backupRoot = join(root, 'backups');
    const store = new RecursiveEarthStore({ dataFile, backupRoot });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    store.updateRecoinPolicy({ enabled: true, positive_reward_amount: 12 }, owner);
    const internal = store as unknown as {
      state: unknown;
      persistToDisk: (targetState?: unknown) => void;
      lastPersistError: string | null;
      lastPersistPrimaryCommitted: boolean;
    };
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    internal.persistToDisk = function (targetState) {
      calls++;
      if (calls === 1) {
        writeFileSync(dataFile, JSON.stringify(targetState ?? internal.state, null, 2));
        internal.lastPersistPrimaryCommitted = true;
        internal.lastPersistError = 'simulated .last-good promotion failure';
        return;
      }
      originalPersist.call(store, targetState);
    };
    const mutation = {
      id: 'offline-descendant-1',
      owner_user_id: owner.id,
      transaction_id: 'offline-descendant-tx-1',
      base_revision: store.getCurrentDescendantSyncRevision(),
      endpoint: '/api/descendants',
      method: 'POST' as const,
      payload: {
        name: 'Offline committed descendant',
        purpose: 'Test offline descendant source and reward commit.',
        sector_id: '20000000-0000-4000-8000-000000000004',
        ecosystem_face: 'positive',
        permissions: { allow_fork: false },
      },
      created_at: new Date().toISOString(),
      label: 'Create offline descendant',
    };
    const result = store.reconcileOfflineMutations([mutation], owner);
    internal.persistToDisk = originalPersist;
    assert.equal(result.results[0].status, 'applied');
    assert.match(result.results[0].message, /last-good backup promotion failed/);
    const persisted = JSON.parse(readFileSync(dataFile, 'utf8'));
    const descendant = persisted.descendants.find((item: any) => item.name === 'Offline committed descendant');
    assert.ok(descendant);
    assert.equal(persisted.recoin_ledger.some((entry: any) =>
      entry.verified_source_id === descendant.id && entry.issuance_category === 'positive_intelligence'
    ), false);
    const createdUcre = persisted.ucre_records.find((item: any) => item.creation_id === descendant.id);
    assert.equal(createdUcre?.lifecycle_stage, 'designed');
    assert.equal(createdUcre?.testing_status, 'untested');
    assert.ok(persisted.processed_tx_receipts.some((receipt: any) => receipt.transaction_id === 'offline-descendant-tx-1' && receipt.actor_id === owner.id));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('offline descendant reconciliation rolls back all staged state when the primary commit fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-offline-primary-failure-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    store.updateRecoinPolicy({ enabled: true, positive_reward_amount: 12 }, owner);
    const internal = store as unknown as {
      state: unknown;
      persistToDisk: () => void;
      lastPersistError: string | null;
      lastPersistPrimaryCommitted: boolean;
    };
    const before = JSON.stringify(internal.state);
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    internal.persistToDisk = () => {
      calls++;
      internal.lastPersistPrimaryCommitted = false;
      internal.lastPersistError = 'injected primary write failure';
    };
    const mutation = {
      id: 'offline-descendant-failure-1',
      owner_user_id: owner.id,
      transaction_id: 'offline-descendant-failure-tx-1',
      base_revision: store.getCurrentDescendantSyncRevision(),
      endpoint: '/api/descendants',
      method: 'POST' as const,
      payload: {
        name: 'Uncommitted offline descendant',
        purpose: 'Must be rolled back after failed primary persistence.',
        sector_id: '20000000-0000-4000-8000-000000000004',
        ecosystem_face: 'positive',
        permissions: { allow_fork: false },
      },
      created_at: new Date().toISOString(),
      label: 'Create uncommitted offline descendant',
    };
    const result = store.reconcileOfflineMutations([mutation], owner);
    internal.persistToDisk = originalPersist;
    internal.lastPersistError = null;
    assert.equal(result.results[0].status, 'error');
    assert.equal(JSON.stringify(internal.state), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('offline transaction receipts bind actor and canonical payload across restarts without a 2,000-entry eviction window', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-offline-receipt-binding-'));
  try {
    const dataFile = join(root, 'state.json');
    const backupRoot = join(root, 'backups');
    const store = new RecursiveEarthStore({ dataFile, backupRoot });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    const mutation = {
      id: 'offline-fingerprint-1',
      owner_user_id: owner.id,
      transaction_id: 'offline-fingerprint-tx-1',
      base_revision: store.getCurrentDescendantSyncRevision(),
      endpoint: '/api/descendants',
      method: 'POST' as const,
      payload: {
        name: 'Fingerprint descendant',
        purpose: 'Test canonical request fingerprints.',
        sector_id: '20000000-0000-4000-8000-000000000004',
        ecosystem_face: 'positive',
        permissions: { allow_fork: false, allow_export: false },
      },
      created_at: new Date().toISOString(),
      label: 'Create fingerprint descendant',
    };
    const first = store.reconcileOfflineMutations([mutation], owner);
    assert.equal(first.results[0].status, 'applied');

    const internal = store as unknown as {
      state: { processed_tx_receipts: any[] };
      persistToDisk: () => void;
    };
    const originalReceipt = internal.state.processed_tx_receipts.find(
      receipt => receipt.transaction_id === mutation.transaction_id
    )!;
    for (let i = 0; i < 2050; i++) {
      internal.state.processed_tx_receipts.push({
        transaction_id: `older-receipt-${i}`,
        actor_id: owner.id,
        request_fingerprint: `fingerprint-${i}`,
        endpoint: '/api/descendants',
        method: 'POST',
        applied_at: new Date(Date.now() - (i + 1) * 1000).toISOString(),
        current_revision: 1,
      });
    }
    internal.persistToDisk();

    const restarted = new RecursiveEarthStore({ dataFile, backupRoot });
    const restartedOwner = restarted.listUsersForOwner().find(user => user.role === 'owner')!;
    const reorderedReplay = {
      ...mutation,
      payload: {
        permissions: { allow_export: false, allow_fork: false },
        ecosystem_face: 'positive',
        sector_id: '20000000-0000-4000-8000-000000000004',
        purpose: 'Test canonical request fingerprints.',
        name: 'Fingerprint descendant',
      },
    };
    const replay = restarted.reconcileOfflineMutations([reorderedReplay], restartedOwner);
    assert.equal(replay.results[0].status, 'already_applied_idempotent',
      'stable key ordering and restart must preserve the original receipt');
    const changedPayload = {
      ...reorderedReplay,
      payload: { ...reorderedReplay.payload, name: 'Changed payload under same transaction ID' },
    };
    const conflict = restarted.reconcileOfflineMutations([changedPayload], restartedOwner);
    assert.equal(conflict.results[0].status, 'conflict_review',
      'same actor and transaction ID with a different payload must not be treated as a successful replay');
    const state = restarted as unknown as { state: { descendants: any[]; processed_tx_receipts: any[] } };
    assert.equal(state.state.descendants.filter(d => d.name === 'Fingerprint descendant').length, 1);
    assert.ok(state.state.processed_tx_receipts.some(receipt => receipt.transaction_id === originalReceipt.transaction_id));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('legacy global offline receipts without actor and payload provenance require Owner review', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-legacy-offline-receipt-'));
  try {
    const dataFile = join(root, 'state.json');
    const backupRoot = join(root, 'backups');
    const store = new RecursiveEarthStore({ dataFile, backupRoot });
    const internal = store as unknown as {
      state: { processed_tx_ids: string[]; processed_tx_receipts: any[] };
      persistToDisk: () => void;
    };
    const legacyTransactionId = 'legacy-global-unknown-transaction';
    internal.state.processed_tx_ids.push(legacyTransactionId);
    internal.persistToDisk();

    // Simulate a restart from a pre-structured-receipt state file.
    const restarted = new RecursiveEarthStore({ dataFile, backupRoot });
    const owner = restarted.listUsersForOwner().find(user => user.role === 'owner')!;
    const beforeDescendants = restarted.listDescendantsForUser(owner).length;
    const mutation = {
      id: 'legacy-replay-1',
      owner_user_id: owner.id,
      transaction_id: legacyTransactionId,
      base_revision: restarted.getCurrentDescendantSyncRevision(),
      endpoint: '/api/descendants',
      method: 'POST' as const,
      payload: {
        name: 'Legacy receipt must not discard this mutation',
        purpose: 'Actor and original payload cannot be reconstructed from the legacy global ID.',
      },
      created_at: new Date().toISOString(),
      label: 'Legacy receipt provenance test',
    };

    const result = restarted.reconcileOfflineMutations([mutation], owner);
    assert.equal(result.results[0].status, 'conflict_review');
    assert.match(result.results[0].message, /no actor or payload proof/i);
    assert.equal(restarted.listDescendantsForUser(owner).length, beforeDescendants,
      'ambiguous legacy receipt must not claim success or apply the queued mutation');
    const after = restarted as unknown as {
      state: { processed_tx_ids: string[]; processed_tx_receipts: any[] };
    };
    assert.ok(after.state.processed_tx_ids.includes(legacyTransactionId),
      'preserve the historical global receipt without rewriting it');
    assert.equal(after.state.processed_tx_receipts.length, 0,
      'do not manufacture missing actor or payload provenance');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('LOVE submissions remain pending and create no RECOIN award or confirmed valuation before independent validation', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-love-validation-gate-'));
  try {
    const dataFile = join(root, 'state.json');
    const backupRoot = join(root, 'backups');
    const store = new RecursiveEarthStore({ dataFile, backupRoot });
    const users = store.listUsersForOwner();
    const owner = users.find(user => user.role === 'owner')!;
    const steward = users.find(user => user.role === 'steward')!;
    const permittedSteward = {
      ...steward,
      permissions: { ...steward.permissions, can_access_recoin: true },
    } as EcosystemUser;
    store.updateRecoinPolicy({ enabled: true, love_contribution_base_reward: 18 }, owner);

    const internal = store as unknown as {
      state: { recoin_ledger: any[]; recoin_wallets: any[] };
    };
    const ledgerBefore = internal.state.recoin_ledger.length;
    const walletIdsBefore = internal.state.recoin_wallets.map(wallet => wallet.id).sort();

    const stewardResult = store.submitLoveContribution({
      love_category: 'idea',
      title: 'Pending steward contribution',
      description: 'A submitted idea is not independently verified evidence.',
    }, permittedSteward);
    const ownerResult = store.submitLoveContribution({
      love_category: 'solution',
      title: 'Pending Owner contribution',
      description: 'Owner authorship is not a separate approval decision.',
    }, owner);

    for (const result of [stewardResult, ownerResult]) {
      assert.equal(result.ok, true);
      assert.equal(result.contribution?.status, 'pending_review');
      assert.equal(result.contribution?.verified_value_score, 0);
      assert.equal(result.contribution?.recoin_awarded, 0);
      assert.equal(result.value_item?.valuation_units, 0);
      assert.equal(result.value_item?.owner_approved, false,
        'submission by the Owner is not itself a separate approval decision');
      assert.equal(result.value_item?.evidence.length, 0,
        'unvalidated submission text must not be represented as verified evidence');
      assert.equal(result.ulvees_record?.status, 'pending_review');
      assert.equal(result.ulvees_record?.recoin_amount, 0);
    }

    assert.equal(internal.state.recoin_ledger.length, ledgerBefore,
      'submitting contributions must not issue RECOIN before independent validation');
    assert.deepEqual(internal.state.recoin_wallets.map(wallet => wallet.id).sort(), walletIdsBefore,
      'pending submissions must not create or fund wallets');

    const persisted = JSON.parse(readFileSync(dataFile, 'utf8'));
    assert.equal(persisted.recoin_ledger.length, ledgerBefore);
    assert.equal(persisted.love_contributions.length, 2);
    const contributionIds = [stewardResult.contribution!.id, ownerResult.contribution!.id];
    const valueItemIds = [stewardResult.value_item!.id, ownerResult.value_item!.id];
    const ulveesIds = [stewardResult.ulvees_record!.id, ownerResult.ulvees_record!.id];
    assert.ok(persisted.love_contributions.filter((item: any) => contributionIds.includes(item.id))
      .every((item: any) => item.status === 'pending_review' && item.recoin_awarded === 0));
    assert.ok(persisted.value_registry.filter((item: any) => valueItemIds.includes(item.id))
      .every((item: any) => item.valuation_units === 0 && item.owner_approved === false));
    assert.ok(persisted.ulvees_exchanges.filter((item: any) => ulveesIds.includes(item.id))
      .every((item: any) => item.status === 'pending_review' && item.recoin_amount === 0));

    const restarted = new RecursiveEarthStore({ dataFile, backupRoot });
    const restartedOwner = restarted.listUsersForOwner().find(user => user.role === 'owner')!;
    assert.equal(restarted.getEconomyOverview(restartedOwner).love_contributions.length, 2);
    assert.equal(restarted.getRecoinState(restartedOwner).ledger.length, ledgerBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('Owner checkpoint creation records a hashed descendants-only snapshot in one atomic commit', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-descendant-snapshot-create-'));
  try {
    const dataFile = join(root, 'state.json');
    const backupRoot = join(root, 'backups');
    const store = new RecursiveEarthStore({ dataFile, backupRoot });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    const internal = store as unknown as {
      state: { ecosystem_checkpoints: any[] };
      persistToDisk: (targetState?: unknown) => void;
    };
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    internal.persistToDisk = function (targetState) {
      calls++;
      originalPersist.call(store, targetState);
    };

    const result = store.createEcosystemCheckpoint('positive', 'Owner descendant snapshot', owner);
    internal.persistToDisk = originalPersist;

    assert.equal(result.ok, true);
    assert.equal(calls, 1, 'snapshot and audit must share one primary persistence operation');
    const checkpoint = result.checkpoint!;
    assert.equal(checkpoint.snapshot_scope, 'descendants_only');
    assert.deepEqual(checkpoint.included_components, ['descendants']);
    assert.ok(checkpoint.excluded_components?.includes('recoin_balances_and_ledger_history'));
    assert.ok(checkpoint.excluded_components?.includes('quantum_experiments'));
    assert.match(checkpoint.snapshot_hash || '', /^[a-f0-9]{64}$/);
    assert.equal(checkpoint.verification_status, 'hash_recorded_unverified');
    assert.equal(checkpoint.restore_status, 'not_restored');

    const persisted = JSON.parse(readFileSync(dataFile, 'utf8'));
    assert.ok(persisted.ecosystem_checkpoints.some((item: any) =>
      item.id === checkpoint.id &&
      item.snapshot_scope === 'descendants_only' &&
      item.snapshot_hash === checkpoint.snapshot_hash &&
      item.verification_status === 'hash_recorded_unverified'
    ));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Owner checkpoint creation rolls back snapshot and audit when the primary commit fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-descendant-snapshot-failure-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    const internal = store as unknown as {
      state: unknown;
      persistToDisk: () => void;
      lastPersistError: string | null;
      lastPersistPrimaryCommitted: boolean;
    };
    const before = JSON.stringify(internal.state);
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    internal.persistToDisk = () => {
      calls++;
      internal.lastPersistPrimaryCommitted = false;
      internal.lastPersistError = 'injected primary write failure';
    };
    const result = store.createEcosystemCheckpoint('positive', 'Uncommitted descendant snapshot', owner);
    internal.persistToDisk = originalPersist;
    internal.lastPersistError = null;
    assert.equal(calls, 1);
    assert.equal(result.ok, false);
    assert.equal(JSON.stringify(internal.state), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('checkpoint restore verifies the descendants-only hash and refuses tampered or legacy snapshots before mutation', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-descendant-snapshot-integrity-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    const created = store.createDescendant({
      name: 'Snapshot integrity descendant',
      purpose: 'Test descendant snapshot integrity and restore guards.',
      sector_id: '20000000-0000-4000-8000-000000000004',
      ecosystem_face: 'positive',
      parent_descendant_id: null,
      access_policy: 'authorized_loves',
      permissions: {
        allow_fork: false, allow_export: false, allow_reverse_engineering: false,
        allow_commercialization: false, allow_external_share: false,
      },
      protected_resources: [],
      runtime: 'Test runtime',
      modules: ['CoreIdentity'],
    }, owner);
    assert.equal(created.ok, true);
    const checkpoint = store.createEcosystemCheckpoint('positive', 'Integrity test snapshot', owner).checkpoint!;
    const internal = store as unknown as { state: { ecosystem_checkpoints: any[] } };
    const saved = internal.state.ecosystem_checkpoints.find(item => item.id === checkpoint.id)!;

    saved.descendant_snapshots[0].name = 'Tampered snapshot content';
    const beforeTamperedRestore = JSON.stringify(internal.state);
    const tamperedResult = store.restoreEcosystemCheckpoint(checkpoint.id, owner);
    assert.equal(tamperedResult.ok, false);
    assert.equal(tamperedResult.status_code, 409);
    assert.match(tamperedResult.error || '', /integrity could not be verified/i);
    assert.equal(JSON.stringify(internal.state), beforeTamperedRestore,
      'hash mismatch must block before backup, audit, wallet or descendant mutation');

    saved.descendant_snapshots[0].name = 'Snapshot integrity descendant';
    saved.snapshot_hash = undefined;
    const beforeLegacyRestore = JSON.stringify(internal.state);
    const legacyResult = store.restoreEcosystemCheckpoint(checkpoint.id, owner);
    assert.equal(legacyResult.ok, false);
    assert.equal(legacyResult.status_code, 409);
    assert.match(legacyResult.error || '', /missing, legacy or mismatched snapshot hashes/i);
    assert.equal(JSON.stringify(internal.state), beforeLegacyRestore,
      'legacy snapshots without a hash must not be silently restored');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('valid descendant snapshot restore verifies the hash, preserves untested UCRE state and commits once after pre-operation backup', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-descendant-snapshot-restore-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    const created = store.createDescendant({
      name: 'Restorable descendant snapshot',
      purpose: 'Test hash-verified descendant-only restore behavior.',
      sector_id: '20000000-0000-4000-8000-000000000004',
      ecosystem_face: 'positive',
      parent_descendant_id: null,
      access_policy: 'authorized_loves',
      permissions: {
        allow_fork: false, allow_export: false, allow_reverse_engineering: false,
        allow_commercialization: false, allow_external_share: false,
      },
      protected_resources: [],
      runtime: 'Test runtime',
      modules: ['CoreIdentity'],
    }, owner);
    assert.equal(created.ok, true);
    const checkpoint = store.createEcosystemCheckpoint('positive', 'Valid restore snapshot', owner).checkpoint!;
    const internal = store as unknown as {
      state: { ucre_records: any[]; ecosystem_checkpoints: any[]; audit_logs: any[] };
      persistToDisk: (targetState?: unknown) => void;
    };
    const originalPersist = internal.persistToDisk;
    let restorePersistCalls = 0;
    const persistedSnapshots: any[] = [];
    internal.persistToDisk = function (targetState) {
      restorePersistCalls++;
      persistedSnapshots.push(JSON.parse(JSON.stringify(targetState ?? internal.state)));
      originalPersist.call(store, targetState);
    };

    const result = store.restoreEcosystemCheckpoint(checkpoint.id, owner);
    internal.persistToDisk = originalPersist;

    assert.equal(result.ok, true);
    assert.equal(restorePersistCalls, 2, 'one separate pre-operation backup audit commit and one atomic restore state+audit commit are expected');
    const finalPersist = persistedSnapshots[persistedSnapshots.length - 1];
    const finalCheckpoint = finalPersist.ecosystem_checkpoints.find((item: any) => item.id === checkpoint.id);
    assert.equal(finalCheckpoint?.verification_status, 'integrity_verified_at_restore');
    assert.ok(finalPersist.audit_logs.some((event: any) => event.resource_id === checkpoint.id && event.event_type === 'DESCENDANT_SNAPSHOT_RESTORED'));
    assert.equal(result.checkpoint?.verification_status, 'integrity_verified_at_restore');
    assert.equal(result.checkpoint?.restore_status, 'restored');
    assert.ok(result.checkpoint?.last_integrity_verified_at);
    const ucre = internal.state.ucre_records.find(item => item.creation_id === created.descendant!.id);
    assert.equal(ucre?.lifecycle_stage, 'designed');
    assert.equal(ucre?.testing_status, 'untested');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('checkpoint restore rolls back state and seals when the restore primary commit fails after pre-operation backup', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-descendant-snapshot-restore-failure-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    const created = store.createDescendant({
      name: 'Restore failure descendant',
      purpose: 'Test atomic rollback after a failed checkpoint restore commit.',
      sector_id: '20000000-0000-4000-8000-000000000004',
      ecosystem_face: 'positive',
      parent_descendant_id: null,
      access_policy: 'authorized_loves',
      permissions: {
        allow_fork: false, allow_export: false, allow_reverse_engineering: false,
        allow_commercialization: false, allow_external_share: false,
      },
      protected_resources: [],
      runtime: 'Test runtime',
      modules: ['CoreIdentity'],
    }, owner);
    assert.equal(created.ok, true);
    const checkpoint = store.createEcosystemCheckpoint('positive', 'Restore failure snapshot', owner).checkpoint!;
    const internal = store as unknown as {
      state: unknown;
      descendantSeals: Map<string, unknown>;
      persistToDisk: (targetState?: unknown) => void;
      lastPersistError: string | null;
      lastPersistPrimaryCommitted: boolean;
    };
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    let postBackupState = '';
    const sealsBefore = internal.descendantSeals.size;
    internal.persistToDisk = function (targetState) {
      calls++;
      if (calls === 1) {
        originalPersist.call(store, targetState);
        postBackupState = JSON.stringify(internal.state);
      } else {
        internal.lastPersistPrimaryCommitted = false;
        internal.lastPersistError = 'injected restore primary write failure';
      }
    };

    const result = store.restoreEcosystemCheckpoint(checkpoint.id, owner);
    internal.persistToDisk = originalPersist;
    internal.lastPersistError = null;

    assert.equal(calls, 2);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /primary state commit failed/i);
    assert.equal(JSON.stringify(internal.state), postBackupState,
      'failed restore must roll back to the state after the durable pre-operation backup audit');
    assert.equal(internal.descendantSeals.size, sealsBefore);
    const currentCheckpoint = (internal.state as any).ecosystem_checkpoints.find((item: any) => item.id === checkpoint.id);
    assert.equal(currentCheckpoint?.verification_status, 'hash_recorded_unverified');
    assert.equal(currentCheckpoint?.restore_status, 'not_restored');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('RECOIN policy and issuance reject fractional or non-finite values before any mutation', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-safe-integer-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find(user => user.role === 'owner')!;
    const steward = users.find(user => user.role === 'steward')!;
    const permitted = {
      ...steward,
      permissions: { ...steward.permissions, can_access_recoin: true },
    } as EcosystemUser;
    store.updateRecoinPolicy({ enabled: true }, owner);
    const internal = store as unknown as {
      state: { recoin_policy: any; recoin_wallets: any[]; recoin_ledger: any[] };
    };
    const beforeUnauthorizedPolicyChange = JSON.stringify(internal.state);
    assert.throws(
      () => store.updateRecoinPolicy({ enabled: false }, steward),
      /Only the authenticated Owner/i
    );
    assert.equal(JSON.stringify(internal.state), beforeUnauthorizedPolicyChange,
      'non-Owner policy updates must be rejected before backup or state mutation');

    for (const patch of [
      { login_coin_reward: 1.5 },
      { daily_user_cap: Number.NaN },
      { require_owner_approval_above: Number.POSITIVE_INFINITY },
      { positive_reward_amount: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      const before = JSON.stringify(internal.state);
      assert.throws(
        () => store.updateRecoinPolicy(patch, owner),
        /finite safe integer/i
      );
      assert.equal(JSON.stringify(internal.state), before,
        'invalid policy values must be rejected before backup, audit or policy mutation');
    }

    for (const amount of [1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, 0, -1]) {
      const before = JSON.stringify(internal.state);
      const result = store.awardVerifiedRecoin({
        recipient: permitted,
        amount,
        reason: 'Invalid numeric reward test',
        verified_source_type: 'test',
        verified_source_id: 'invalid-numeric-award',
        dedupeKey: `invalid-numeric-${String(amount)}`,
      });
      assert.equal(result.awardedAmount, 0);
      assert.equal(result.entry, null);
      assert.equal(JSON.stringify(internal.state), before,
        'invalid reward amounts must not create wallets, ledger entries or balances');
    }

    internal.state.recoin_wallets = [];
    internal.state.recoin_ledger = [];
    internal.state.recoin_policy.login_coin_reward = Number.NaN;
    const beforeLogin = JSON.stringify(internal.state);
    const login = store.awardLoginCoin(permitted, 'invalid-login-policy-session');
    assert.equal(login.awarded, false);
    assert.match(login.reason, /invalid numeric value/i);
    assert.equal(JSON.stringify(internal.state), beforeLogin,
      'invalid stored login reward policy must fail closed without wallet seeding');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RECOIN transfer does not seed wallets or mutate state when destination or source wallet is missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-transfer-no-seed-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const steward = users.find(user => user.role === 'steward')!;
    const permitted = {
      ...steward,
      permissions: { ...steward.permissions, can_access_recoin: true },
    } as EcosystemUser;
    const internal = store as unknown as {
      state: { recoin_wallets: any[]; recoin_ledger: any[] };
    };
    internal.state.recoin_wallets = [];
    internal.state.recoin_ledger = [];

    const beforeMissingDestination = JSON.stringify(internal.state);
    const missingDestination = store.transferRecoin({
      to_wallet_id: 'wallet-does-not-exist',
      amount: 1,
      note: 'must not initialize wallets',
    }, permitted);
    assert.equal(missingDestination.ok, false);
    assert.match(missingDestination.error || '', /Destination wallet not found/);
    assert.equal(JSON.stringify(internal.state), beforeMissingDestination,
      'missing destination must not trigger default wallet seeding');

    internal.state.recoin_wallets.push({
      id: 'wallet-treasury',
      owner_type: 'treasury',
      owner_id: 'treasury',
      owner_label: 'Ecosystem Treasury',
      balance: 0,
      generosity_balance: 0,
      earned_balance: 0,
      login_rewards_balance: 0,
      intelligence_balance: 0,
      frozen: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    const beforeMissingSource = JSON.stringify(internal.state);
    const missingSource = store.transferRecoin({
      to_wallet_id: 'wallet-treasury',
      amount: 1,
      note: 'source wallet absent',
    }, permitted);
    assert.equal(missingSource.ok, false);
    assert.match(missingSource.error || '', /Source wallet is not initialized/i);
    assert.equal(JSON.stringify(internal.state), beforeMissingSource,
      'missing source must not create a funded or zero-balance user wallet');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('RECOIN policy update rolls back when the single policy commit fails after its pre-operation backup', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-policy-commit-failure-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    const internal = store as unknown as {
      state: unknown;
      persistToDisk: (targetState?: unknown) => void;
      lastPersistError: string | null;
      lastPersistPrimaryCommitted: boolean;
    };
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    let postBackupState = '';
    internal.persistToDisk = function (targetState) {
      calls++;
      if (calls === 1) {
        originalPersist.call(store, targetState);
        postBackupState = JSON.stringify(internal.state);
      } else {
        internal.lastPersistPrimaryCommitted = false;
        internal.lastPersistError = 'injected RECOIN policy primary commit failure';
      }
    };

    assert.throws(
      () => store.updateRecoinPolicy({ login_coin_reward: 9 }, owner),
      /primary state commit failed/i
    );
    internal.persistToDisk = originalPersist;
    internal.lastPersistError = null;

    assert.equal(calls, 2, 'pre-operation backup audit and policy state+audit must be separate single commits');
    assert.equal(JSON.stringify(internal.state), postBackupState,
      'failed policy commit must retain the durable pre-operation backup audit but roll back policy and policy-audit changes');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('RECOIN policy update refuses to mutate when the mandatory pre-operation backup is unavailable', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-policy-no-backup-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    const internal = store as unknown as {
      state: unknown;
      createPreOperationBackup: (...args: unknown[]) => unknown;
    };
    const before = JSON.stringify(internal.state);
    const original = internal.createPreOperationBackup;
    internal.createPreOperationBackup = () => null;

    assert.throws(
      () => store.updateRecoinPolicy({ enabled: true }, owner),
      /pre-operation backup/i
    );
    internal.createPreOperationBackup = original;
    assert.equal(JSON.stringify(internal.state), before,
      'policy state and audit must remain unchanged when the pre-operation backup is unavailable');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('isolated RECOIN transfer protocol creates balanced postings and returns the same receipt on retry', async () => {
  const initial = createRecoinTransferSnapshot([
    { walletId: 'wallet-a', openingBalance: 100, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:a' },
    { walletId: 'wallet-b', openingBalance: 20, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:b' },
  ]);
  const model = new RecoinTransferProtocolPoc(initial);
  let durable = initial;
  let commits = 0;
  const request = {
    actorId: 'owner-1',
    idempotencyKey: 'request-key-transfer-0001',
    sourceWalletId: 'wallet-a',
    destinationWalletId: 'wallet-b',
    amount: 25,
    note: 'Invoice 42',
  };
  const commit = async (candidate: typeof initial) => {
    commits++;
    durable = candidate;
    return 'committed' as const;
  };

  const first = await model.transfer(request, commit);
  const retry = await model.transfer(request, commit);
  assert.ok(first.ok);
  assert.ok(retry.ok);
  if (!first.ok || !retry.ok) throw new Error('Expected committed transfer receipts.');
  assert.equal(first.replay, false);
  assert.equal(retry.replay, true);
  assert.equal(retry.receipt.transactionId, first.receipt.transactionId);
  assert.equal(commits, 1);

  const snapshot = model.snapshot();
  assert.equal(snapshot.wallets.find(wallet => wallet.walletId === 'wallet-a')?.balance, 75);
  assert.equal(snapshot.wallets.find(wallet => wallet.walletId === 'wallet-b')?.balance, 45);
  assert.equal(snapshot.postings.length, 2);
  assert.equal(snapshot.postings[0].direction, 'debit');
  assert.equal(snapshot.postings[1].direction, 'credit');
  assert.equal(snapshot.postings.reduce((sum, posting) => sum + posting.signedUnits, 0), 0);
  assert.equal(verifyRecoinTransferSnapshot(snapshot).ok, true);
  assert.equal(verifyRecoinTransferSnapshot(durable).ok, true);
});

test('isolated RECOIN transfer protocol rejects idempotency-key payload collisions', async () => {
  const initial = createRecoinTransferSnapshot([
    { walletId: 'wallet-a', openingBalance: 100, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:a' },
    { walletId: 'wallet-b', openingBalance: 20, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:b' },
    { walletId: 'wallet-c', openingBalance: 0, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:c' },
  ]);
  const model = new RecoinTransferProtocolPoc(initial);
  let commits = 0;
  const commit = async () => { commits++; return 'committed' as const; };
  const request = {
    actorId: 'owner-1',
    idempotencyKey: 'request-key-transfer-0002',
    sourceWalletId: 'wallet-a',
    destinationWalletId: 'wallet-b',
    amount: 10,
    note: 'Same request',
  };
  const first = await model.transfer(request, commit);
  assert.ok(first.ok);
  const conflict = await model.transfer({ ...request, destinationWalletId: 'wallet-c' }, commit);
  assert.equal(conflict.ok, false);
  if (conflict.ok) throw new Error('Expected an idempotency conflict.');
  assert.equal(conflict.code, 'idempotency_conflict');
  assert.equal(commits, 1);
  assert.equal(model.snapshot().postings.length, 2);
});

test('isolated RECOIN transfer protocol serializes concurrent duplicate requests', async () => {
  const initial = createRecoinTransferSnapshot([
    { walletId: 'wallet-a', openingBalance: 100, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:a' },
    { walletId: 'wallet-b', openingBalance: 0, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:b' },
  ]);
  const model = new RecoinTransferProtocolPoc(initial);
  let durable = initial;
  let commits = 0;
  const request = {
    actorId: 'owner-1',
    idempotencyKey: 'request-key-transfer-0003',
    sourceWalletId: 'wallet-a',
    destinationWalletId: 'wallet-b',
    amount: 7,
    note: 'Concurrent retry',
  };
  const commit = async (candidate: typeof initial) => {
    commits++;
    await Promise.resolve();
    durable = candidate;
    return 'committed' as const;
  };
  const results = await Promise.all(Array.from({ length: 12 }, () => model.transfer(request, commit)));
  assert.equal(results.filter(result => result.ok && !result.replay).length, 1);
  assert.equal(results.filter(result => result.ok && result.replay).length, 11);
  assert.equal(commits, 1);
  assert.equal(model.snapshot().postings.length, 2);
  assert.equal(durable.wallets.find(wallet => wallet.walletId === 'wallet-a')?.balance, 93);
});

test('isolated RECOIN transfer protocol uses durable revision compare-and-swap across instances', async () => {
  const initial = createRecoinTransferSnapshot([
    { walletId: 'wallet-a', openingBalance: 100, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:a' },
    { walletId: 'wallet-b', openingBalance: 0, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:b' },
    { walletId: 'wallet-c', openingBalance: 0, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:c' },
  ]);
  let durable = initial;
  const commit = async (candidate: typeof initial, expectedRevision: number) => {
    if (durable.revision !== expectedRevision) return 'conflict' as const;
    durable = candidate;
    return 'committed' as const;
  };
  const firstInstance = new RecoinTransferProtocolPoc(initial);
  const secondInstance = new RecoinTransferProtocolPoc(initial);
  const requestA = {
    actorId: 'owner-1',
    idempotencyKey: 'request-key-cas-transfer-0001',
    sourceWalletId: 'wallet-a',
    destinationWalletId: 'wallet-b',
    amount: 10,
    note: 'First independent instance',
  };
  const requestB = {
    actorId: 'owner-1',
    idempotencyKey: 'request-key-cas-transfer-0002',
    sourceWalletId: 'wallet-a',
    destinationWalletId: 'wallet-c',
    amount: 20,
    note: 'Second independent instance',
  };

  const [resultA, resultB] = await Promise.all([
    firstInstance.transfer(requestA, commit),
    secondInstance.transfer(requestB, commit),
  ]);
  assert.equal([resultA, resultB].filter(result => result.ok).length, 1);
  const conflict = resultA.ok ? resultB : resultA;
  assert.equal(conflict.ok, false);
  if (conflict.ok) throw new Error('Expected one stale instance to lose the revision race.');
  assert.equal(conflict.code, 'commit_conflict');
  assert.equal(durable.revision, 1);
  assert.equal(durable.postings.length, 2);
  assert.throws(() => (resultA.ok ? secondInstance : firstInstance).snapshot(), /reload and verify the durable snapshot/i);

  const refreshed = new RecoinTransferProtocolPoc(durable);
  const retryRequest = resultA.ok ? requestB : requestA;
  const retried = await refreshed.transfer(retryRequest, commit);
  assert.ok(retried.ok);
  assert.equal(durable.revision, 2);
  assert.equal(durable.postings.length, 4);
  assert.equal(verifyRecoinTransferSnapshot(durable).ok, true);
});

test('isolated RECOIN transfer protocol reconciles an ambiguous commit after restart using the same key', async () => {
  const initial = createRecoinTransferSnapshot([
    { walletId: 'wallet-a', openingBalance: 50, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:a' },
    { walletId: 'wallet-b', openingBalance: 0, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:b' },
  ]);
  const model = new RecoinTransferProtocolPoc(initial);
  let durable = initial;
  const request = {
    actorId: 'owner-1',
    idempotencyKey: 'request-key-transfer-0004',
    sourceWalletId: 'wallet-a',
    destinationWalletId: 'wallet-b',
    amount: 9,
    note: 'Lost acknowledgement',
  };
  const ambiguous = await model.transfer(request, async candidate => {
    durable = candidate;
    throw new Error('simulated response loss after durable commit');
  });
  assert.equal(ambiguous.ok, false);
  if (ambiguous.ok) throw new Error('Expected an ambiguous commit result.');
  assert.equal(ambiguous.code, 'commit_ambiguous');
  assert.throws(() => model.snapshot(), /reload and verify the durable snapshot/i);

  let staleInstanceCommitAttempts = 0;
  const staleInstanceRetry = await model.transfer({
    ...request,
    idempotencyKey: 'request-key-transfer-after-ambiguous',
    destinationWalletId: 'wallet-b',
    amount: 1,
  }, async () => {
    staleInstanceCommitAttempts++;
    return 'committed' as const;
  });
  assert.equal(staleInstanceRetry.ok, false);
  if (staleInstanceRetry.ok) throw new Error('Expected stale instance to remain fenced.');
  assert.equal(staleInstanceRetry.code, 'commit_ambiguous');
  assert.equal(staleInstanceCommitAttempts, 0);
  assert.equal(durable.postings.length, 2);
  assert.equal(durable.receipts.length, 1);

  const restarted = new RecoinTransferProtocolPoc(durable);
  let retryCommits = 0;
  const replay = await restarted.transfer(request, async () => {
    retryCommits++;
    return 'committed' as const;
  });
  assert.ok(replay.ok);
  if (!replay.ok) throw new Error('Expected original durable receipt after restart.');
  assert.equal(replay.replay, true);
  assert.equal(retryCommits, 0);
  assert.equal(durable.postings.length, 2);
  assert.equal(durable.receipts.length, 1);
});

test('isolated RECOIN transfer protocol leaves state unchanged on definitive commit failure', async () => {
  const initial = createRecoinTransferSnapshot([
    { walletId: 'wallet-a', openingBalance: 50, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:a' },
    { walletId: 'wallet-b', openingBalance: 0, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:b' },
  ]);
  const model = new RecoinTransferProtocolPoc(initial);
  const before = JSON.stringify(model.snapshot());
  const result = await model.transfer({
    actorId: 'owner-1',
    idempotencyKey: 'request-key-transfer-0005',
    sourceWalletId: 'wallet-a',
    destinationWalletId: 'wallet-b',
    amount: 5,
    note: 'Definitive failure',
  }, async () => 'failed');
  assert.equal(result.ok, false);
  if (result.ok) throw new Error('Expected a failed commit.');
  assert.equal(result.code, 'commit_failed');
  assert.equal(JSON.stringify(model.snapshot()), before);
});

test('isolated RECOIN transfer protocol rejects unsafe amounts, frozen wallets and insufficient funds', async () => {
  const initial = createRecoinTransferSnapshot([
    { walletId: 'wallet-a', openingBalance: 10, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:a' },
    { walletId: 'wallet-b', openingBalance: 0, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:b' },
    { walletId: 'wallet-frozen', openingBalance: 0, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:frozen', frozen: true },
  ]);
  const model = new RecoinTransferProtocolPoc(initial);
  let commits = 0;
  const commit = async () => { commits++; return 'committed' as const; };
  const base = {
    actorId: 'owner-1',
    idempotencyKey: 'request-key-transfer-0006',
    sourceWalletId: 'wallet-a',
    destinationWalletId: 'wallet-b',
    amount: 1,
    note: 'Validation',
  };

  for (const amount of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    const invalid = await model.transfer({ ...base, idempotencyKey: `invalid-key-${String(amount).padEnd(16, 'x')}`, amount }, commit);
    assert.equal(invalid.ok, false);
    if (invalid.ok) throw new Error('Expected invalid amount rejection.');
    assert.equal(invalid.code, 'invalid_request');
  }

  const frozen = await model.transfer({ ...base, idempotencyKey: 'request-key-transfer-0007', destinationWalletId: 'wallet-frozen' }, commit);
  assert.equal(frozen.ok, false);
  if (frozen.ok) throw new Error('Expected frozen wallet rejection.');
  assert.equal(frozen.code, 'frozen');

  const insufficient = await model.transfer({ ...base, idempotencyKey: 'request-key-transfer-0008', amount: 11 }, commit);
  assert.equal(insufficient.ok, false);
  if (insufficient.ok) throw new Error('Expected insufficient funds rejection.');
  assert.equal(insufficient.code, 'insufficient_funds');
  assert.equal(commits, 0);
  assert.equal(model.snapshot().postings.length, 0);
});

test('isolated RECOIN transfer protocol detects journal tampering and wallet projection drift', async () => {
  const initial = createRecoinTransferSnapshot([
    { walletId: 'wallet-a', openingBalance: 100, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:a' },
    { walletId: 'wallet-b', openingBalance: 0, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:b' },
  ]);
  const model = new RecoinTransferProtocolPoc(initial);
  const request = {
    actorId: 'owner-1',
    idempotencyKey: 'request-key-transfer-0009',
    sourceWalletId: 'wallet-a',
    destinationWalletId: 'wallet-b',
    amount: 4,
    note: 'Integrity fixture',
  };
  await model.transfer(request, async () => 'committed' as const);

  const tamperedPosting = model.snapshot();
  tamperedPosting.postings[0].amount = 5;
  assert.equal(verifyRecoinTransferSnapshot(tamperedPosting).ok, false);

  const tamperedProjection = model.snapshot();
  tamperedProjection.wallets[0].balance -= 1;
  assert.equal(verifyRecoinTransferSnapshot(tamperedProjection).ok, false);
});

test('isolated RECOIN transfer protocol rejects malformed persisted snapshot record shapes without throwing', () => {
  const malformedSnapshots = [
    { schemaVersion: 1, wallets: [null], postings: [], receipts: [] },
    { schemaVersion: 1, wallets: [], postings: [null], receipts: [] },
    { schemaVersion: 1, wallets: [], postings: [], receipts: [null] },
  ];
  for (const malformed of malformedSnapshots) {
    const result = verifyRecoinTransferSnapshot(malformed as unknown as ReturnType<typeof createRecoinTransferSnapshot>);
    assert.equal(result.ok, false);
    assert.ok(result.errors.length > 0);
  }
});

test('isolated RECOIN transfer protocol keeps old idempotency receipts beyond 500 later transfers', async () => {
  const initial = createRecoinTransferSnapshot([
    { walletId: 'wallet-a', openingBalance: 1000, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:a' },
    { walletId: 'wallet-b', openingBalance: 0, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:b' },
  ]);
  const model = new RecoinTransferProtocolPoc(initial);
  let commits = 0;
  const commit = async () => { commits++; return 'committed' as const; };
  const firstRequest = {
    actorId: 'owner-1',
    idempotencyKey: 'request-key-transfer-old',
    sourceWalletId: 'wallet-a',
    destinationWalletId: 'wallet-b',
    amount: 1,
    note: 'First request',
  };
  const first = await model.transfer(firstRequest, commit);
  assert.ok(first.ok);
  for (let index = 0; index < 500; index++) {
    const result = await model.transfer({
      actorId: 'owner-1',
      idempotencyKey: `request-key-transfer-${String(index).padStart(4, '0')}`,
      sourceWalletId: 'wallet-a',
      destinationWalletId: 'wallet-b',
      amount: 1,
      note: `Transfer ${index}`,
    }, commit);
    assert.ok(result.ok);
  }
  const replay = await model.transfer(firstRequest, commit);
  assert.ok(replay.ok);
  if (!replay.ok) throw new Error('Expected retained idempotency receipt.');
  assert.equal(replay.replay, true);
  assert.equal(commits, 501);
  assert.equal(model.snapshot().receipts.length, 501);
  assert.equal(model.snapshot().postings.length, 1002);
  assert.equal(verifyRecoinTransferSnapshot(model.snapshot()).ok, true);
});

test('isolated RECOIN file CAS adapter commits atomically, reads back exact bytes and rejects stale revisions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-cas-'));
  try {
    const statePath = join(root, 'transfer-state.json');
    const initial = createRecoinTransferSnapshot([
      { walletId: 'wallet-a', openingBalance: 100, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:a' },
      { walletId: 'wallet-b', openingBalance: 0, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:b' },
    ]);
    writeFileSync(statePath, JSON.stringify(initial, null, 2), 'utf8');
    const adapter = createRecoinTransferFileCommitAdapter(statePath);
    const request = {
      actorId: 'owner-1',
      idempotencyKey: 'file-cas-request-key-0001',
      sourceWalletId: 'wallet-a',
      destinationWalletId: 'wallet-b',
      amount: 12,
      note: 'File-backed CAS test',
    };

    const firstInstance = new RecoinTransferProtocolPoc(initial);
    const committed = await firstInstance.transfer(request, adapter);
    assert.ok(committed);
    if (!committed.ok) throw new Error('Expected file-backed CAS commit.');
    const exactReadBack = readFileSync(statePath, 'utf8');
    assert.equal(exactReadBack, JSON.stringify(firstInstance.snapshot(), null, 2));
    const persisted = JSON.parse(exactReadBack);
    assert.equal(persisted.revision, 1);
    assert.equal(verifyRecoinTransferSnapshot(persisted).ok, true);

    const staleInstance = new RecoinTransferProtocolPoc(initial);
    const beforeStaleAttempt = readFileSync(statePath, 'utf8');
    const stale = await staleInstance.transfer({
      ...request,
      idempotencyKey: 'file-cas-request-key-0002',
      amount: 5,
      note: 'Stale revision must not overwrite',
    }, adapter);
    assert.equal(stale.ok, false);
    if (stale.ok) throw new Error('Expected stale revision conflict.');
    assert.equal(stale.code, 'commit_conflict');
    assert.equal(readFileSync(statePath, 'utf8'), beforeStaleAttempt);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('isolated RECOIN file CAS adapter treats post-rename directory-fsync failure as ambiguous and replays after reload', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-fsync-'));
  try {
    const statePath = join(root, 'transfer-state.json');
    const initial = createRecoinTransferSnapshot([
      { walletId: 'wallet-a', openingBalance: 60, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:a' },
      { walletId: 'wallet-b', openingBalance: 0, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:b' },
    ]);
    writeFileSync(statePath, JSON.stringify(initial, null, 2), 'utf8');
    let directorySyncCalls = 0;
    const adapter = createRecoinTransferFileCommitAdapter(statePath, {
      syncDirectory: (directory) => {
        directorySyncCalls++;
        if (directorySyncCalls === 2) {
          throw new Error('injected directory fsync failure after atomic rename');
        }
        const fd = openSync(directory, 'r');
        try {
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
      },
    });
    const request = {
      actorId: 'owner-1',
      idempotencyKey: 'file-fsync-request-key-0001',
      sourceWalletId: 'wallet-a',
      destinationWalletId: 'wallet-b',
      amount: 9,
      note: 'Ambiguous post-rename durability',
    };
    const model = new RecoinTransferProtocolPoc(initial);
    const result = await model.transfer(request, adapter);
    assert.equal(result.ok, false);
    if (result.ok) throw new Error('Expected ambiguous commit after directory fsync failure.');
    assert.equal(result.code, 'commit_ambiguous');
    assert.throws(() => model.snapshot(), /reload and verify the durable snapshot/i);

    const persisted = JSON.parse(readFileSync(statePath, 'utf8'));
    assert.equal(persisted.revision, 1);
    assert.equal(persisted.wallets.find((wallet: { walletId: string }) => wallet.walletId === 'wallet-a')?.balance, 51);
    assert.equal(verifyRecoinTransferSnapshot(persisted).ok, true);

    const restarted = new RecoinTransferProtocolPoc(persisted);
    const replay = await restarted.transfer(request, adapter);
    assert.ok(replay.ok);
    if (!replay.ok) throw new Error('Expected durable receipt replay after reload.');
    assert.equal(replay.replay, true);
    assert.equal(directorySyncCalls, 3);
    assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).revision, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('isolated RECOIN file CAS adapter fails closed when a lock already exists', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-lock-'));
  try {
    const statePath = join(root, 'transfer-state.json');
    const lockPath = `${statePath}.lock`;
    const initial = createRecoinTransferSnapshot([
      { walletId: 'wallet-a', openingBalance: 40, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:a' },
      { walletId: 'wallet-b', openingBalance: 0, openingBalanceApprovalRef: 'synthetic-owner-approved-fixture:b' },
    ]);
    writeFileSync(statePath, JSON.stringify(initial, null, 2), 'utf8');
    writeFileSync(lockPath, 'synthetic lock holder', 'utf8');
    const before = readFileSync(statePath, 'utf8');
    const model = new RecoinTransferProtocolPoc(initial);
    const result = await model.transfer({
      actorId: 'owner-1',
      idempotencyKey: 'file-lock-request-key-0001',
      sourceWalletId: 'wallet-a',
      destinationWalletId: 'wallet-b',
      amount: 4,
      note: 'Lock contention test',
    }, createRecoinTransferFileCommitAdapter(statePath));
    assert.equal(result.ok, false);
    if (result.ok) throw new Error('Expected existing lock rejection.');
    assert.equal(result.code, 'commit_conflict');
    assert.equal(readFileSync(statePath, 'utf8'), before);
    assert.equal(readFileSync(lockPath, 'utf8'), 'synthetic lock holder');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('isolated offline outbox prevents cross-account replay and preserves the originating account queue', () => {
  const empty = createOfflineOutboxSnapshot();
  const queued = enqueueForAuthenticatedActor(empty, 'user-A', {
    transactionId: 'offline-descendant-create-001',
    operation: 'descendant_create',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'A-owned offline draft', purpose: 'synthetic test' },
  });
  assert.ok(queued.ok);
  if (!queued.ok || !queued.snapshot) throw new Error('Expected User A queue entry.');
  assert.equal(listOfflineOutboxForActor(queued.snapshot, 'user-B').length, 0);
  assert.equal(listOfflineOutboxForActor(queued.snapshot, 'user-A').length, 1);
  queued.entry.payload.name = 'mutated returned copy';
  const listedCopy = listOfflineOutboxForActor(queued.snapshot, 'user-A');
  listedCopy[0].payload.name = 'mutated list copy';
  assert.equal(queued.snapshot.entries[0].payload.name, 'A-owned offline draft');

  const blocked = prepareOfflineReplay(queued.snapshot, queued.entry.id, 'user-B');
  assert.equal(blocked.ok, false);
  if (blocked.ok) throw new Error('User B must not replay User A queue entry.');
  assert.equal(blocked.code, 'actor_mismatch');
  assert.equal(queued.snapshot.entries[0].status, 'queued_local');

  const ownerReplay = prepareOfflineReplay(queued.snapshot, queued.entry.id, 'user-A');
  assert.ok(ownerReplay.ok);
  if (!ownerReplay.ok) throw new Error('Originating user should retain access to their queue entry.');
  assert.equal(ownerReplay.entry.status, 'awaiting_server');
});

test('isolated offline outbox quarantines legacy unbound rows without assigning an account', () => {
  const snapshot = createOfflineOutboxSnapshot();
  const legacy = [
    { id: 'legacy-A', endpoint: '/api/descendants', payload: { name: 'legacy A' } },
    { id: 'legacy-B', endpoint: '/api/descendants', payload: { name: 'legacy B' } },
  ];
  const migrated = quarantineLegacyOfflineEntries(snapshot, legacy, '2026-12-09T00:00:00.000Z');
  assert.equal(migrated.entries.length, 0);
  assert.equal(migrated.quarantinedLegacy.length, 2);
  assert.deepEqual(migrated.quarantinedLegacy.map(item => item.raw), legacy);
  assert.equal(listOfflineOutboxForActor(migrated, 'user-A').length, 0);
  assert.equal(listOfflineOutboxForActor(migrated, 'user-B').length, 0);
});

test('isolated quarantine identity is stable across reordered and chunked batches and restart replay', () => {
  const rows = [
    { id: 'legacy-duplicate', payload: { row: 'A' } },
    { id: 'legacy-duplicate', payload: { row: 'B' } },
    { id: 'legacy-duplicate', payload: { row: 'C' } },
  ];
  const ids = ['source-row-A', 'source-row-B', 'source-row-C'];
  const forward = quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), rows);
  const reverse = quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), [...rows].reverse());
  assert.deepEqual(
    forward.quarantinedLegacy.map(item => item.id).sort(),
    reverse.quarantinedLegacy.map(item => item.id).sort(),
    'content-derived identity must not depend on row order'
  );
  const firstChunk = quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), rows.slice(0, 2), '2026-12-09T00:00:00.000Z', ids.slice(0, 2));
  const reloaded = JSON.parse(JSON.stringify(firstChunk)) as ReturnType<typeof createOfflineOutboxSnapshot>;
  const chunked = quarantineLegacyOfflineEntries(reloaded, [rows[2]], '2026-12-09T00:00:00.000Z', [ids[2]]);
  const replayed = quarantineLegacyOfflineEntries(chunked, [rows[1], rows[0], rows[2]], '2026-12-10T00:00:00.000Z', [ids[1], ids[0], ids[2]]);
  assert.equal(replayed.quarantinedLegacy.length, 3);
  assert.deepEqual(
    replayed.quarantinedLegacy.map(item => [item.sourceId, item.raw]).sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    rows.map(raw => [raw.id, raw]).sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  );
  assert.equal(new Set(replayed.quarantinedLegacy.map(item => item.id)).size, 3);
});

test('isolated quarantine preserves duplicate source IDs and hostile suffix-like IDs without identity collision', () => {
  const rows = [
    { id: 'legacy#duplicate-2#collision-3', payload: { row: 1 } },
    { id: 'legacy#duplicate-2#collision-3', payload: { row: 2 } },
    { id: 'legacy#collision-2', payload: { row: 3 } },
  ];
  const migrated = quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), rows);
  assert.equal(migrated.quarantinedLegacy.length, 3);
  assert.deepEqual(migrated.quarantinedLegacy.map(item => item.raw), rows);
  assert.equal(new Set(migrated.quarantinedLegacy.map(item => item.id)).size, 3);
  assert.deepEqual(migrated.quarantinedLegacy.map(item => item.sourceId), rows.map(row => row.id));
});

test('isolated quarantine fails closed for indistinguishable duplicates and ambiguous replay without stable row IDs', () => {
  const duplicate = { id: 'same-source', payload: { identical: true } };
  assert.throws(
    () => quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), [duplicate, duplicate]),
    /legacy_duplicate_identity_ambiguous/
  );
  const first = quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), [duplicate], '2026-12-09T00:00:00.000Z', ['stable-row-1']);
  assert.throws(() => quarantineLegacyOfflineEntries(first, [duplicate]), /legacy_replay_ambiguous/);
  const replay = quarantineLegacyOfflineEntries(first, [duplicate], '2026-12-10T00:00:00.000Z', ['stable-row-1']);
  assert.equal(replay.quarantinedLegacy.length, 1, 'stable source-row identity makes restart replay idempotent');
});

test('isolated quarantine rejects a stable-row identity reused for different source content', () => {
  const original = { id: 'source-A', payload: { value: 1 } };
  const changed = { id: 'source-A', payload: { value: 2 } };
  const first = quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), [original], '2026-12-09T00:00:00.000Z', ['stable-row-A']);
  assert.throws(
    () => quarantineLegacyOfflineEntries(first, [changed], '2026-12-10T00:00:00.000Z', ['stable-row-A']),
    /legacy_quarantine_identity_collision/
  );
  assert.equal(first.quarantinedLegacy.length, 1, 'failed collision must not mutate the prior snapshot');
});

test('isolated quarantine rejects unsupported and lossy raw values without mutating the input snapshot', () => {
  const circular: Record<string, unknown> = { id: 'circular' };
  circular.self = circular;
  const bigIntRow = { id: 'bigint', value: BigInt(1) };
  const sparse: unknown[] = [];
  sparse.length = 2;
  sparse[1] = 'present';
  const snapshot = createOfflineOutboxSnapshot();
  for (const row of [circular, bigIntRow, sparse, undefined, -0]) {
    assert.throws(() => quarantineLegacyOfflineEntries(snapshot, [row]), /legacy_raw_unsupported_at_index_0/);
  }
  assert.equal(snapshot.quarantinedLegacy.length, 0);
});

test('isolated quarantine rejects symbol, non-enumerable, accessor, custom-prototype and array-extra properties without invoking accessors', () => {
  const symbolKey = Symbol('hidden');
  const symbolRow = { id: 'symbol-row', payload: 1 } as Record<PropertyKey, unknown>;
  symbolRow[symbolKey] = 'must-not-be-dropped';

  const hiddenRow = { id: 'hidden-row', payload: 1 };
  Object.defineProperty(hiddenRow, 'hidden', { value: 'must-not-be-dropped', enumerable: false });

  let getterCalls = 0;
  const accessorRow = { id: 'accessor-row' };
  Object.defineProperty(accessorRow, 'payload', {
    enumerable: true,
    get() { getterCalls++; return 'must-not-be-read'; },
  });

  const customPrototypeRow = Object.assign(Object.create({ inherited: true }), { id: 'custom-prototype-row' });
  const arrayExtra: unknown[] = ['valid'];
  Object.defineProperty(arrayExtra, 'extra', { value: 'must-not-be-dropped', enumerable: true });
  const shared = { value: 'shared-reference' };
  const aliasedRow = { id: 'aliased-row', first: shared, second: shared };

  const snapshot = createOfflineOutboxSnapshot();
  for (const row of [symbolRow, hiddenRow, accessorRow, customPrototypeRow, arrayExtra, aliasedRow]) {
    assert.throws(() => quarantineLegacyOfflineEntries(snapshot, [row]), /legacy_raw_unsupported_at_index_0/);
  }
  assert.equal(getterCalls, 0, 'validation must reject accessors without invoking them');
  assert.equal(snapshot.quarantinedLegacy.length, 0, 'rejected inputs must not mutate the snapshot');
});

test('isolated quarantine rejects root, nested, array and revoked proxies before reflection traps execute', () => {
  let reflectionTrapCalls = 0;
  const handler: ProxyHandler<object> = {
    get() { reflectionTrapCalls++; return undefined; },
    getPrototypeOf() { reflectionTrapCalls++; return Object.prototype; },
    ownKeys() { reflectionTrapCalls++; return ['id']; },
    getOwnPropertyDescriptor() { reflectionTrapCalls++; return { configurable: true, enumerable: true, value: 'spoofed' }; },
  };
  const rootProxy = new Proxy({ id: 'root-proxy' }, handler);
  const nestedProxy = new Proxy({ value: 'nested-proxy' }, handler);
  const nestedRow = { id: 'nested-row', payload: nestedProxy };
  const arrayProxy = new Proxy(['array-proxy'], handler);
  const revoked = Proxy.revocable({ id: 'revoked-proxy' }, handler);
  revoked.revoke();

  const snapshot = createOfflineOutboxSnapshot();
  for (const row of [rootProxy, nestedRow, arrayProxy, revoked.proxy]) {
    assert.throws(
      () => quarantineLegacyOfflineEntries(snapshot, [row]),
      /legacy_raw_unsupported_at_index_0/
    );
  }
  assert.equal(reflectionTrapCalls, 0, 'Proxy detection must happen before any caller-controlled reflection trap');
  assert.equal(snapshot.quarantinedLegacy.length, 0, 'rejected Proxy inputs must not mutate the snapshot');
});

test('isolated quarantine requires stable IDs to disambiguate identical source rows across chunks', () => {
  const row = { id: 'same-source', payload: { identical: true } };
  assert.throws(
    () => quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), [row, row]),
    /legacy_duplicate_identity_ambiguous/
  );
  const migrated = quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), [row, row], '2026-12-09T00:00:00.000Z', ['row-1', 'row-2']);
  assert.equal(migrated.quarantinedLegacy.length, 2);
  assert.equal(new Set(migrated.quarantinedLegacy.map(item => item.id)).size, 2);
});

test('isolated offline outbox binds idempotency to actor and payload', () => {
  const empty = createOfflineOutboxSnapshot();
  const request = {
    transactionId: 'shared-transaction-id-001',
    operation: 'descendant_create' as const,
    endpoint: '/api/descendants',
    method: 'POST' as const,
    payload: { name: 'same', nested: { b: 2, a: 1 } },
  };
  const first = enqueueForAuthenticatedActor(empty, 'user-A', request);
  assert.ok(first.ok);
  if (!first.ok || !first.snapshot) throw new Error('Expected first queue record.');
  const replay = enqueueForAuthenticatedActor(first.snapshot, 'user-A', {
    ...request,
    payload: { nested: { a: 1, b: 2 }, name: 'same' },
  });
  assert.ok(replay.ok);
  if (!replay.ok) throw new Error('Canonical key ordering should produce the same payload hash.');
  assert.equal(replay.replay, true);

  const collision = enqueueForAuthenticatedActor(first.snapshot, 'user-A', {
    ...request,
    payload: { name: 'changed', nested: { a: 1, b: 2 } },
  });
  assert.equal(collision.ok, false);
  if (collision.ok) throw new Error('Changed payload must conflict.');
  assert.equal(collision.code, 'idempotency_conflict');

  const otherActor = enqueueForAuthenticatedActor(first.snapshot, 'user-B', request);
  assert.ok(otherActor.ok);
  if (!otherActor.ok) throw new Error('Different actor has a distinct scoped idempotency namespace.');
  assert.notEqual(otherActor.entry.idempotencyKeyHash, first.entry.idempotencyKeyHash);

  const disallowed = enqueueForAuthenticatedActor(first.snapshot, 'user-A', {
    ...request,
    operation: 'recoin_transfer',
    endpoint: '/api/descendants',
    method: 'POST',
  });
  assert.equal(disallowed.ok, false);
});

test('isolated RECOIN offline intent remains a draft until a matching durable server receipt arrives', () => {
  const empty = createOfflineOutboxSnapshot();
  const queued = enqueueForAuthenticatedActor(empty, 'user-A', {
    transactionId: 'recoin-offline-transfer-001',
    operation: 'recoin_transfer',
    endpoint: '/api/economy/transfer',
    method: 'POST',
    payload: { to_wallet_id: 'wallet-treasury', amount: 25, note: 'offline draft' },
  });
  assert.ok(queued.ok);
  if (!queued.ok || !queued.snapshot) throw new Error('Expected a queued RECOIN draft.');
  assert.equal(queued.entry.status, 'queued_local');
  assert.equal(queued.entry.financialIntent?.state, 'draft_only');
  assert.equal(queued.entry.financialIntent?.confirmedBalanceDelta, 0);

  const replay = prepareOfflineReplay(queued.snapshot, queued.entry.id, 'user-A');
  assert.ok(replay.ok);
  if (!replay.ok || !replay.snapshot) throw new Error('Expected server-pending RECOIN intent.');
  assert.equal(replay.entry.status, 'awaiting_server');
  assert.equal(replay.entry.financialIntent?.state, 'draft_only');

  const invalidReceipt = applyDurableOfflineServerReceipt(replay.snapshot, queued.entry.id, 'user-A', {
    receiptId: 'receipt-wrong',
    ownerUserId: 'user-B',
    transactionId: queued.entry.transactionId,
    payloadHash: queued.entry.payloadHash,
    status: 'committed',
    durable: true,
  });
  assert.equal(invalidReceipt.ok, false);
  if (invalidReceipt.ok) throw new Error('Mismatched actor receipt must not settle the draft.');
  assert.equal(invalidReceipt.code, 'receipt_invalid');

  const settled = applyDurableOfflineServerReceipt(replay.snapshot, queued.entry.id, 'user-A', {
    receiptId: 'receipt-valid-001',
    ownerUserId: 'user-A',
    transactionId: queued.entry.transactionId,
    payloadHash: queued.entry.payloadHash,
    status: 'committed',
    durable: true,
  });
  assert.ok(settled.ok);
  if (!settled.ok) throw new Error('Expected matching durable receipt to confirm intent.');
  assert.equal(settled.entry.status, 'confirmed');
  assert.equal(settled.entry.financialIntent?.state, 'settled');
  assert.equal(settled.entry.financialIntent?.confirmedBalanceDelta, 0);
});

test('isolated offline outbox retains its established payload hashing behavior for shared JSON references', () => {
  const shared = { value: 'same nested value' };
  const result = enqueueForAuthenticatedActor(createOfflineOutboxSnapshot(), 'user-A', {
    transactionId: 'shared-reference-payload-001',
    operation: 'descendant_create',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { first: shared, second: shared },
  });
  assert.ok(result.ok, 'request hashing must not inherit quarantine-only shared-reference rejection');
  if (!result.ok) throw new Error('Expected established offline outbox payload behavior.');
  assert.deepEqual(result.entry.payload, {
    first: { value: 'same nested value' },
    second: { value: 'same nested value' },
  });
});


test('isolated quarantine rejects proxied or accessor-backed input collections before collection traps execute', () => {
  let trapCalls = 0;
  const handler: ProxyHandler<object> = {
    get() { trapCalls++; return undefined; },
    getPrototypeOf() { trapCalls++; return Array.prototype; },
    ownKeys() { trapCalls++; return ['0', 'length']; },
    getOwnPropertyDescriptor() { trapCalls++; return { configurable: true, enumerable: true, value: { id: 'spoofed' } }; },
  };
  const proxyRows = new Proxy([{ id: 'proxy-collection-row' }], handler) as unknown[];
  const revokedRows = Proxy.revocable([{ id: 'revoked-collection-row' }], handler);
  const proxyIds = new Proxy(['stable-row-1'], handler) as string[];
  const revokedIds = Proxy.revocable(['stable-row-2'], handler);
  revokedRows.revoke();
  revokedIds.revoke();

  const snapshot = createOfflineOutboxSnapshot();
  assert.throws(() => quarantineLegacyOfflineEntries(snapshot, proxyRows), /legacy_rows_invalid/);
  assert.throws(() => quarantineLegacyOfflineEntries(snapshot, revokedRows.proxy as unknown[]), /legacy_rows_invalid/);
  assert.throws(() => quarantineLegacyOfflineEntries(snapshot, [{ id: 'ordinary-row' }], undefined, proxyIds), /legacy_row_identity_invalid/);
  assert.throws(() => quarantineLegacyOfflineEntries(snapshot, [{ id: 'ordinary-row' }], undefined, revokedIds.proxy as string[]), /legacy_row_identity_invalid/);

  let accessorCalls = 0;
  const accessorRows: unknown[] = [];
  Object.defineProperty(accessorRows, '0', {
    configurable: true,
    enumerable: true,
    get() { accessorCalls++; return { id: 'must-not-run' }; },
  });
  accessorRows.length = 1;
  assert.throws(() => quarantineLegacyOfflineEntries(snapshot, accessorRows), /legacy_rows_invalid/);
  assert.equal(trapCalls, 0, 'Proxy collection detection must precede all reflection and array operations');
  assert.equal(accessorCalls, 0, 'collection accessors must be rejected without invocation');
  assert.equal(snapshot.quarantinedLegacy.length, 0, 'rejected collections must not mutate the snapshot');
});


test('isolated quarantine rejects hostile snapshot roots and nested data before snapshot getters or Proxy traps execute', () => {
  let trapCalls = 0;
  let getterCalls = 0;
  const handler: ProxyHandler<object> = {
    get() { trapCalls++; return undefined; },
    getPrototypeOf() { trapCalls++; return Object.prototype; },
    ownKeys() { trapCalls++; return ['schemaVersion', 'entries', 'quarantinedLegacy']; },
    getOwnPropertyDescriptor() { trapCalls++; return { configurable: true, enumerable: true, value: [] }; },
  };
  const proxySnapshot = new Proxy(createOfflineOutboxSnapshot(), handler) as unknown as OfflineOutboxSnapshot;
  const revoked = Proxy.revocable(createOfflineOutboxSnapshot(), handler);
  revoked.revoke();
  const nestedProxySnapshot = createOfflineOutboxSnapshot();
  nestedProxySnapshot.entries.push(new Proxy({ id: 'nested-proxy' }, handler) as never);
  const accessorSnapshot = createOfflineOutboxSnapshot();
  Object.defineProperty(accessorSnapshot, 'entries', {
    configurable: true,
    enumerable: true,
    get() { getterCalls++; return []; },
  });
  const rows = [{ id: 'ordinary-row' }];

  assert.throws(() => quarantineLegacyOfflineEntries(proxySnapshot, rows), /offline_snapshot_invalid/);
  assert.throws(() => quarantineLegacyOfflineEntries(revoked.proxy as unknown as OfflineOutboxSnapshot, rows), /offline_snapshot_invalid/);
  assert.throws(() => quarantineLegacyOfflineEntries(nestedProxySnapshot, rows), /offline_snapshot_invalid/);
  assert.throws(() => quarantineLegacyOfflineEntries(accessorSnapshot, rows), /offline_snapshot_invalid/);
  assert.equal(trapCalls, 0, 'snapshot Proxy detection must precede reflection traps');
  assert.equal(getterCalls, 0, 'snapshot accessors must be rejected without invocation');
});


test('isolated offline outbox validates complete entry and quarantine record schemas at every snapshot boundary', () => {
  const queued = enqueueForAuthenticatedActor(createOfflineOutboxSnapshot(), 'schema-owner', {
    transactionId: 'schema-validation-transaction-001',
    operation: 'descendant_create',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'schema fixture' },
  });
  assert.ok(queued.ok && queued.snapshot);
  if (!queued.ok || !queued.snapshot) throw new Error('Expected a valid schema fixture.');
  const valid = queued.snapshot;
  const malformed: OfflineOutboxSnapshot[] = [];

  const badStatus = JSON.parse(JSON.stringify(valid)) as OfflineOutboxSnapshot;
  (badStatus.entries[0] as unknown as Record<string, unknown>).status = 'unknown_status';
  malformed.push(badStatus);

  const missingHash = JSON.parse(JSON.stringify(valid)) as OfflineOutboxSnapshot;
  delete (missingHash.entries[0] as unknown as Record<string, unknown>).payloadHash;
  malformed.push(missingHash);

  const badPayload = JSON.parse(JSON.stringify(valid)) as OfflineOutboxSnapshot;
  (badPayload.entries[0] as unknown as Record<string, unknown>).payload = [];
  malformed.push(badPayload);

  const extraField = JSON.parse(JSON.stringify(valid)) as OfflineOutboxSnapshot;
  (extraField as unknown as Record<string, unknown>).unexpected = true;
  malformed.push(extraField);

  const legacy = quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), [{ id: 'schema-legacy', value: 1 }]);
  const badLegacy = JSON.parse(JSON.stringify(legacy)) as OfflineOutboxSnapshot;
  delete (badLegacy.quarantinedLegacy[0] as unknown as Record<string, unknown>).identityHash;
  malformed.push(badLegacy);

  for (const snapshot of malformed) {
    assert.throws(() => listOfflineOutboxForActor(snapshot, 'schema-owner'), /offline_snapshot_invalid/);
    assert.throws(() => enqueueForAuthenticatedActor(snapshot, 'schema-owner', {
      transactionId: 'schema-validation-next-001',
      operation: 'descendant_create',
      endpoint: '/api/descendants',
      method: 'POST',
      payload: { name: 'next' },
    }), /offline_snapshot_invalid/);
    assert.throws(() => prepareOfflineReplay(snapshot, valid.entries[0].id, 'schema-owner'), /offline_snapshot_invalid/);
    assert.throws(() => applyDurableOfflineServerReceipt(snapshot, valid.entries[0].id, 'schema-owner', {
      receiptId: 'schema-receipt-001',
      ownerUserId: 'schema-owner',
      transactionId: valid.entries[0].transactionId,
      payloadHash: valid.entries[0].payloadHash,
      status: 'committed',
      durable: true,
    }), /offline_snapshot_invalid/);
    assert.throws(() => quarantineLegacyOfflineEntries(snapshot, []), /offline_snapshot_invalid/);
  }
});

test('all exported offline snapshot consumers reject hostile roots, nested proxies and accessors without executing traps', () => {
  let trapCalls = 0;
  let getterCalls = 0;
  const handler: ProxyHandler<object> = {
    get() { trapCalls++; return undefined; },
    getPrototypeOf() { trapCalls++; return Object.prototype; },
    ownKeys() { trapCalls++; return ['schemaVersion', 'entries', 'quarantinedLegacy']; },
    getOwnPropertyDescriptor() { trapCalls++; return { configurable: true, enumerable: true, value: [] }; },
  };
  const valid = createOfflineOutboxSnapshot();
  const rootProxy = new Proxy(valid, handler) as unknown as OfflineOutboxSnapshot;
  const revoked = Proxy.revocable(createOfflineOutboxSnapshot(), handler);
  revoked.revoke();
  const nestedProxy = createOfflineOutboxSnapshot();
  nestedProxy.entries.push(new Proxy({ id: 'nested' }, handler) as never);
  const accessor = createOfflineOutboxSnapshot();
  Object.defineProperty(accessor, 'entries', {
    configurable: true,
    enumerable: true,
    get() { getterCalls++; return []; },
  });
  const request = {
    transactionId: 'hostile-boundary-transaction-001',
    operation: 'descendant_create' as const,
    endpoint: '/api/descendants',
    method: 'POST' as const,
    payload: { name: 'hostile boundary' },
  };
  const receipt = {
    receiptId: 'hostile-boundary-receipt',
    ownerUserId: 'hostile-owner',
    transactionId: 'hostile-boundary-transaction-001',
    payloadHash: '0'.repeat(64),
    status: 'committed' as const,
    durable: true as const,
  };
  const consumers = [
    (snapshot: OfflineOutboxSnapshot) => listOfflineOutboxForActor(snapshot, 'hostile-owner'),
    (snapshot: OfflineOutboxSnapshot) => enqueueForAuthenticatedActor(snapshot, 'hostile-owner', request),
    (snapshot: OfflineOutboxSnapshot) => prepareOfflineReplay(snapshot, 'missing-entry', 'hostile-owner'),
    (snapshot: OfflineOutboxSnapshot) => applyDurableOfflineServerReceipt(snapshot, 'missing-entry', 'hostile-owner', receipt),
    (snapshot: OfflineOutboxSnapshot) => quarantineLegacyOfflineEntries(snapshot, []),
  ];
  for (const hostile of [rootProxy, revoked.proxy as unknown as OfflineOutboxSnapshot, nestedProxy, accessor]) {
    for (const consume of consumers) assert.throws(() => consume(hostile), /offline_snapshot_invalid/);
  }
  assert.equal(trapCalls, 0, 'no caller-controlled Proxy trap may run at any exported snapshot boundary');
  assert.equal(getterCalls, 0, 'no caller-controlled snapshot getter may run');
  assert.equal(valid.entries.length, 0, 'rejected hostile inputs must not mutate the original snapshot');
});


test('offline snapshot semantic integrity recomputes entry hashes, identifiers and RECOIN intent bindings', () => {
  const queued = enqueueForAuthenticatedActor(createOfflineOutboxSnapshot(), 'semantic-owner', {
    transactionId: 'semantic-integrity-transaction-001',
    operation: 'descendant_create',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'semantic fixture' },
  });
  assert.ok(queued.ok && queued.snapshot);
  if (!queued.ok || !queued.snapshot) throw new Error('Expected a valid semantic fixture.');
  const mutations: Array<(snapshot: OfflineOutboxSnapshot) => void> = [
    snapshot => { snapshot.entries[0].payloadHash = '0'.repeat(64); },
    snapshot => { snapshot.entries[0].idempotencyKeyHash = '1'.repeat(64); },
    snapshot => { snapshot.entries[0].id = 'outbox:forged'; },
    snapshot => { snapshot.entries[0].endpoint = '/api/economy/transfer'; },
  ];
  for (const mutate of mutations) {
    const forged = JSON.parse(JSON.stringify(queued.snapshot)) as OfflineOutboxSnapshot;
    mutate(forged);
    assert.throws(() => listOfflineOutboxForActor(forged, 'semantic-owner'), /offline_snapshot_invalid/);
  }

  const legacy = quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), [{ id: 'semantic-legacy', value: 7 }]);
  const forgedLegacy = JSON.parse(JSON.stringify(legacy)) as OfflineOutboxSnapshot;
  forgedLegacy.quarantinedLegacy[0].identityHash = '2'.repeat(64);
  forgedLegacy.quarantinedLegacy[0].id = 'legacy:2'.repeat(64);
  assert.throws(() => listOfflineOutboxForActor(forgedLegacy, 'semantic-owner'), /offline_snapshot_invalid/);

  const recoin = enqueueForAuthenticatedActor(createOfflineOutboxSnapshot(), 'semantic-owner', {
    transactionId: 'semantic-recoin-transaction-001',
    operation: 'recoin_transfer',
    endpoint: '/api/economy/transfer',
    method: 'POST',
    payload: { amount: 12, to_wallet_id: 'wallet-destination' },
  });
  assert.ok(recoin.ok && recoin.snapshot);
  if (!recoin.ok || !recoin.snapshot) throw new Error('Expected a valid RECOIN intent fixture.');
  const forgedIntent = JSON.parse(JSON.stringify(recoin.snapshot)) as OfflineOutboxSnapshot;
  forgedIntent.entries[0].financialIntent!.amount = 99;
  assert.throws(() => listOfflineOutboxForActor(forgedIntent, 'semantic-owner'), /offline_snapshot_invalid/);
});


test('durable receipt validation rejects proxies and accessors before caller-controlled traps execute', () => {
  const queued = enqueueForAuthenticatedActor(createOfflineOutboxSnapshot(), 'receipt-owner', {
    transactionId: 'hostile-receipt-transaction-001',
    operation: 'descendant_create',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'receipt fixture' },
  });
  assert.ok(queued.ok && queued.snapshot);
  if (!queued.ok || !queued.snapshot) throw new Error('Expected receipt fixture.');
  const pending = prepareOfflineReplay(queued.snapshot, queued.entry.id, 'receipt-owner');
  assert.ok(pending.ok && pending.snapshot);
  if (!pending.ok || !pending.snapshot) throw new Error('Expected replay fixture.');
  let trapCalls = 0;
  const handler: ProxyHandler<object> = {
    get() { trapCalls++; return 'spoofed'; },
    getPrototypeOf() { trapCalls++; return Object.prototype; },
    ownKeys() { trapCalls++; return ['receiptId', 'ownerUserId', 'transactionId', 'payloadHash', 'status', 'durable']; },
    getOwnPropertyDescriptor() { trapCalls++; return { configurable: true, enumerable: true, value: 'spoofed' }; },
  };
  const proxy = new Proxy({}, handler) as DurableOfflineServerReceipt;
  const revoked = Proxy.revocable({}, handler);
  revoked.revoke();
  let getterCalls = 0;
  const accessor = {
    receiptId: 'accessor-receipt',
    ownerUserId: 'receipt-owner',
    transactionId: queued.entry.transactionId,
    payloadHash: queued.entry.payloadHash,
    status: 'committed' as const,
    durable: true as const,
  };
  Object.defineProperty(accessor, 'receiptId', {
    enumerable: true,
    get() { getterCalls++; return 'must-not-run'; },
  });
  const validShape = {
    receiptId: 'receipt-hostile-001',
    ownerUserId: 'receipt-owner',
    transactionId: queued.entry.transactionId,
    payloadHash: queued.entry.payloadHash,
    status: 'committed' as const,
    durable: true as const,
  };
  for (const hostile of [proxy, revoked.proxy as DurableOfflineServerReceipt, accessor as DurableOfflineServerReceipt]) {
    const result = applyDurableOfflineServerReceipt(pending.snapshot, queued.entry.id, 'receipt-owner', hostile);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, 'receipt_invalid');
  }
  assert.equal(trapCalls, 0, 'receipt Proxies must be rejected before traps execute');
  assert.equal(getterCalls, 0, 'receipt accessors must be rejected without invocation');
  const accepted = applyDurableOfflineServerReceipt(pending.snapshot, queued.entry.id, 'receipt-owner', validShape);
  assert.ok(accepted.ok);
});

test('offline snapshot validation rejects duplicate entry and quarantine identities and receipt IDs', () => {
  const first = enqueueForAuthenticatedActor(createOfflineOutboxSnapshot(), 'duplicate-owner', {
    transactionId: 'duplicate-identity-transaction-001',
    operation: 'descendant_create',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'first' },
  });
  assert.ok(first.ok && first.snapshot);
  if (!first.ok || !first.snapshot) throw new Error('Expected first duplicate fixture.');
  const duplicateEntry = JSON.parse(JSON.stringify(first.snapshot)) as OfflineOutboxSnapshot;
  duplicateEntry.entries.push({ ...duplicateEntry.entries[0] });
  assert.throws(() => listOfflineOutboxForActor(duplicateEntry, 'duplicate-owner'), /offline_snapshot_invalid/);

  const legacy = quarantineLegacyOfflineEntries(createOfflineOutboxSnapshot(), [{ id: 'duplicate-legacy', payload: 1 }]);
  const duplicateLegacy = JSON.parse(JSON.stringify(legacy)) as OfflineOutboxSnapshot;
  duplicateLegacy.quarantinedLegacy.push({ ...duplicateLegacy.quarantinedLegacy[0] });
  assert.throws(() => listOfflineOutboxForActor(duplicateLegacy, 'duplicate-owner'), /offline_snapshot_invalid/);

  const second = enqueueForAuthenticatedActor(first.snapshot, 'duplicate-owner', {
    transactionId: 'duplicate-identity-transaction-002',
    operation: 'descendant_create',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'second' },
  });
  assert.ok(second.ok && second.snapshot);
  if (!second.ok || !second.snapshot) throw new Error('Expected second duplicate fixture.');
  const reusedReceipt = JSON.parse(JSON.stringify(second.snapshot)) as OfflineOutboxSnapshot;
  reusedReceipt.entries[0].serverReceiptId = 'shared-receipt-id';
  reusedReceipt.entries[1].serverReceiptId = 'shared-receipt-id';
  assert.throws(() => listOfflineOutboxForActor(reusedReceipt, 'duplicate-owner'), /offline_snapshot_invalid/);
});


test('offline snapshot settlement state requires matching durable receipt metadata', () => {
  const queued = enqueueForAuthenticatedActor(createOfflineOutboxSnapshot(), 'state-owner', {
    transactionId: 'state-machine-transaction-001',
    operation: 'recoin_transfer',
    endpoint: '/api/economy/transfer',
    method: 'POST',
    payload: { amount: 9, to_wallet_id: 'wallet-state-target' },
  });
  assert.ok(queued.ok && queued.snapshot);
  if (!queued.ok || !queued.snapshot) throw new Error('Expected RECOIN state fixture.');

  const confirmedWithoutReceipt = JSON.parse(JSON.stringify(queued.snapshot)) as OfflineOutboxSnapshot;
  confirmedWithoutReceipt.entries[0].status = 'confirmed';
  confirmedWithoutReceipt.entries[0].financialIntent!.state = 'settled';
  assert.throws(() => listOfflineOutboxForActor(confirmedWithoutReceipt, 'state-owner'), /offline_snapshot_invalid/);

  const receiptWithoutConfirmation = JSON.parse(JSON.stringify(queued.snapshot)) as OfflineOutboxSnapshot;
  receiptWithoutConfirmation.entries[0].serverReceiptId = 'forged-receipt-id';
  assert.throws(() => listOfflineOutboxForActor(receiptWithoutConfirmation, 'state-owner'), /offline_snapshot_invalid/);

  const settledWhileQueued = JSON.parse(JSON.stringify(queued.snapshot)) as OfflineOutboxSnapshot;
  settledWhileQueued.entries[0].financialIntent!.state = 'settled';
  assert.throws(() => listOfflineOutboxForActor(settledWhileQueued, 'state-owner'), /offline_snapshot_invalid/);

  const awaiting = prepareOfflineReplay(queued.snapshot, queued.entry.id, 'state-owner');
  assert.ok(awaiting.ok && awaiting.snapshot);
  if (!awaiting.ok || !awaiting.snapshot) throw new Error('Expected awaiting-server state.');
  const settledWithReceipt = JSON.parse(JSON.stringify(awaiting.snapshot)) as OfflineOutboxSnapshot;
  settledWithReceipt.entries[0].status = 'confirmed';
  settledWithReceipt.entries[0].serverReceiptId = 'receipt-state-001';
  assert.throws(() => listOfflineOutboxForActor(settledWithReceipt, 'state-owner'), /offline_snapshot_invalid/);
});

test('durable receipts cannot settle entries before replay and repeated matching receipts are idempotent', () => {
  const queued = enqueueForAuthenticatedActor(createOfflineOutboxSnapshot(), 'state-owner', {
    transactionId: 'receipt-state-machine-transaction-002',
    operation: 'descendant_create',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'receipt state fixture' },
  });
  assert.ok(queued.ok && queued.snapshot);
  if (!queued.ok || !queued.snapshot) throw new Error('Expected receipt state fixture.');
  const receipt: DurableOfflineServerReceipt = {
    receiptId: 'receipt-state-machine-002',
    ownerUserId: 'state-owner',
    transactionId: queued.entry.transactionId,
    payloadHash: queued.entry.payloadHash,
    status: 'committed',
    durable: true,
  };
  const premature = applyDurableOfflineServerReceipt(queued.snapshot, queued.entry.id, 'state-owner', receipt);
  assert.equal(premature.ok, false);
  if (!premature.ok) assert.equal(premature.code, 'receipt_invalid');

  const awaiting = prepareOfflineReplay(queued.snapshot, queued.entry.id, 'state-owner');
  assert.ok(awaiting.ok && awaiting.snapshot);
  if (!awaiting.ok || !awaiting.snapshot) throw new Error('Expected awaiting-server state.');
  const confirmed = applyDurableOfflineServerReceipt(awaiting.snapshot, queued.entry.id, 'state-owner', receipt);
  assert.ok(confirmed.ok && confirmed.snapshot);
  if (!confirmed.ok || !confirmed.snapshot) throw new Error('Expected receipt confirmation.');
  const repeated = applyDurableOfflineServerReceipt(confirmed.snapshot, queued.entry.id, 'state-owner', receipt);
  assert.ok(repeated.ok);
  if (!repeated.ok) throw new Error('The exact same durable receipt should be idempotent.');
  assert.equal(repeated.entry.serverReceiptId, receipt.receiptId);
  const different = applyDurableOfflineServerReceipt(confirmed.snapshot, queued.entry.id, 'state-owner', {
    ...receipt,
    receiptId: 'receipt-state-machine-replacement',
  });
  assert.equal(different.ok, false);
});
