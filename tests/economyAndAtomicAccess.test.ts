import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecursiveEarthStore } from '../server/store';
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
    const readOnlyState = store.getRecoinState(missingFlags);
    assert.ok(readOnlyState.ledger.every((entry) =>
      entry.recipient_id === missingFlags.id ||
      entry.wallet_id === `wallet-user-${missingFlags.id}` ||
      entry.counterparty_wallet_id === `wallet-user-${missingFlags.id}`
    ), 'users without sector access may see only their own wallet history');
    assert.equal(readOnlyState.balances[missingFlags.email], store.getEconomyOverview(missingFlags).wallets[0]?.balance ?? 0);
    const readOnlyEconomy = store.getEconomyOverview(missingFlags);
    assert.ok(readOnlyEconomy.wallets.every((wallet) => wallet.owner_type === 'user' && wallet.owner_id === missingFlags.id));
    assert.equal(readOnlyEconomy.love_contributions.length, 0);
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


test('RECOIN awards are Treasury-funded, double-entry, idempotent, and never inflate intelligence pools', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-funded-awards-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: join(root, 'state.json'), backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    const permitted = { ...steward, permissions: { ...steward.permissions, can_access_recoin: true } } as EcosystemUser;
    const before = store.getEconomyOverview(owner);
    const treasuryBeforeBalance = before.wallets.find((wallet) => wallet.id === 'wallet-treasury')!.balance;
    const treasuryBeforeEarned = before.wallets.find((wallet) => wallet.id === 'wallet-treasury')!.earned_balance;
    const recipientBeforeBalance = before.wallets.find((wallet) => wallet.id === `wallet-user-${steward.id}`)!.balance;
    const recipientBeforeEarned = before.wallets.find((wallet) => wallet.id === `wallet-user-${steward.id}`)!.earned_balance;
    const poolBeforeBalance = before.wallets.find((wallet) => wallet.id === 'wallet-intel-positive')!.balance;
    const awarded = store.awardVerifiedRecoin({
      recipient: permitted,
      amount: 17,
      reason: 'Verified Treasury-funded POSITIVE reward',
      verified_source_type: 'test_verified_event',
      verified_source_id: 'recoin-funded-test',
      dedupeKey: 'recoin-funded-test',
      issuance_category: 'positive_intelligence',
      intelligence_pool_id: 'wallet-intel-positive',
    });
    assert.equal(awarded.awardedAmount, 17);
    const after = store.getEconomyOverview(owner);
    const treasuryAfter = after.wallets.find((wallet) => wallet.id === 'wallet-treasury')!;
    const recipientAfter = after.wallets.find((wallet) => wallet.id === `wallet-user-${steward.id}`)!;
    const poolAfter = after.wallets.find((wallet) => wallet.id === 'wallet-intel-positive')!;
    assert.equal(treasuryBeforeBalance - treasuryAfter.balance, 17);
    assert.equal(treasuryBeforeEarned - treasuryAfter.earned_balance, 17);
    assert.equal(recipientAfter.balance - recipientBeforeBalance, 17);
    assert.equal(recipientAfter.earned_balance - recipientBeforeEarned, 17);
    assert.equal(poolAfter.balance, poolBeforeBalance, 'intelligence attribution must not mint a second copy');
    assert.equal(awarded.entry?.direction, 'credit');
    const internal = store as unknown as { state: { recoin_ledger: Array<{ transaction_id?: string; direction?: string; event_id?: string }> } };
    const legs = internal.state.recoin_ledger.filter((entry) => entry.transaction_id === awarded.entry?.transaction_id);
    assert.deepEqual(legs.map((entry) => entry.direction).sort(), ['credit', 'debit']);
    assert.equal(store.awardVerifiedRecoin({
      recipient: permitted,
      amount: 17,
      reason: 'Verified Treasury-funded POSITIVE reward',
      verified_source_type: 'test_verified_event',
      verified_source_id: 'recoin-funded-test',
      dedupeKey: 'recoin-funded-test',
      issuance_category: 'positive_intelligence',
    }).awardedAmount, 17, 'same event is idempotent and returns the original award');
    assert.equal(store.getEconomyOverview(owner).wallets.find((wallet) => wallet.id === 'wallet-user-' + steward.id)!.balance, recipientAfter.balance);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RECOIN rejects non-finite and fractional amounts and enforces Owner policy bounds', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-invalid-amounts-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: join(root, 'state.json'), backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    const permitted = { ...steward, permissions: { ...steward.permissions, can_access_recoin: true } } as EcosystemUser;
    for (const amount of [Number.NaN, Number.POSITIVE_INFINITY, -5, 1.5]) {
      assert.equal(store.awardVerifiedRecoin({
        recipient: permitted, amount, reason: 'Invalid award attempt',
        verified_source_type: 'test', verified_source_id: String(amount),
        dedupeKey: `invalid-${String(amount)}`,
      }).entry, null);
    }
    assert.throws(() => store.updateRecoinPolicy({ billing_enabled: true }, owner), /billing is locked/i);
    assert.throws(() => store.updateRecoinPolicy({ daily_user_cap: Number.NaN }, owner), /whole number/i);
    assert.throws(() => store.updateRecoinPolicy({ treasury_reserve_ratio_pct: 101 }, owner), /reserve ratio/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RECOIN login rewards use the same Treasury, daily-cap, cooldown and idempotency controls', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-login-funding-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: join(root, 'state.json'), backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    const permitted = { ...steward, permissions: { ...steward.permissions, can_access_recoin: true } } as EcosystemUser;
    store.updateRecoinPolicy({ login_coin_reward: 5, login_cooldown_minutes: 15 }, owner);
    const before = store.getEconomyOverview(owner);
    const treasuryBefore = before.wallets.find((wallet) => wallet.id === 'wallet-treasury')!.balance;
    const reward = store.awardLoginCoin(permitted, 'verified-session-0001');
    assert.equal(reward.awarded, true);
    assert.equal(reward.amount, 5);
    const after = store.getEconomyOverview(owner);
    assert.equal(after.wallets.find((wallet) => wallet.id === 'wallet-treasury')!.balance, treasuryBefore - 5);
    assert.equal(after.wallets.find((wallet) => wallet.id === `wallet-user-${steward.id}`)!.login_rewards_balance >= 5, true);
    assert.equal(store.awardLoginCoin(permitted, 'verified-session-0001').awarded, false);
    assert.equal(store.awardLoginCoin(permitted, 'verified-session-0002').awarded, false, 'cooldown applies across authenticated sessions');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RECOIN high-value awards wait for Owner approval and are funded only on approval', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-owner-approval-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: join(root, 'state.json'), backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    const permitted = { ...steward, permissions: { ...steward.permissions, can_access_recoin: true } } as EcosystemUser;
    store.updateRecoinPolicy({ require_owner_approval_above: 5 }, owner);
    const before = store.getEconomyOverview(owner);
    const treasuryBefore = before.wallets.find((wallet) => wallet.id === 'wallet-treasury')!.balance;
    const walletBefore = before.wallets.find((wallet) => wallet.id === `wallet-user-${steward.id}`)!.balance;
    const held = store.awardVerifiedRecoin({
      recipient: permitted, amount: 10, reason: 'High-value verified award',
      verified_source_type: 'test', verified_source_id: 'high-value',
      dedupeKey: 'high-value-award',
    });
    assert.equal(held.awardedAmount, 0);
    assert.equal(held.entry?.status, 'pending_owner_approval');
    assert.equal(store.getEconomyOverview(owner).wallets.find((wallet) => wallet.id === 'wallet-treasury')!.balance, treasuryBefore);
    assert.equal(store.getEconomyOverview(owner).wallets.find((wallet) => wallet.id === `wallet-user-${steward.id}`)!.balance, walletBefore);
    const reviewed = store.reviewPendingRecoin(held.entry!.id, 'approve', owner);
    assert.equal(reviewed.ok, true);
    assert.equal(reviewed.entry?.amount, 10);
    const after = store.getEconomyOverview(owner);
    assert.equal(after.wallets.find((wallet) => wallet.id === 'wallet-treasury')!.balance, treasuryBefore - 10);
    assert.equal(after.wallets.find((wallet) => wallet.id === `wallet-user-${steward.id}`)!.balance, walletBefore + 10);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('LOVE contributions remain unvalued until Owner evidence review and ULVEES settlement', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-ulvees-owner-review-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: join(root, 'state.json'), backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const love = users.find((user) => user.role === 'love')!;
    const permitted = { ...love, permissions: { ...love.permissions, can_access_recoin: true } } as EcosystemUser;
    const before = store.getEconomyOverview(owner);
    const treasuryBefore = before.wallets.find((wallet) => wallet.id === 'wallet-treasury')!.balance;
    const submitted = store.submitLoveContribution({
      love_category: 'idea',
      title: 'Evidence-backed water conservation design',
      description: 'A detailed contribution describing measurable water conservation improvements and a reproducible validation method.',
    }, permitted);
    assert.equal(submitted.ok, true);
    assert.equal(submitted.contribution?.status, 'pending_review');
    assert.equal(submitted.contribution?.recoin_awarded, 0);
    assert.equal(submitted.value_item?.valuation_units, 0);
    assert.equal(submitted.value_item?.owner_approved, false);
    assert.equal(submitted.ulvees_record?.status, 'pending_review');
    assert.equal(store.getEconomyOverview(owner).wallets.find((wallet) => wallet.id === 'wallet-treasury')!.balance, treasuryBefore);

    const reviewed = store.reviewLoveContribution(submitted.contribution!.id, 'approve', 80, owner);
    assert.equal(reviewed.ok, true);
    assert.equal(reviewed.contribution?.status, 'verified');
    assert.equal(reviewed.contribution?.verified_value_score, 80);
    assert.equal(reviewed.contribution?.recoin_awarded, 14);
    const after = store.getEconomyOverview(owner);
    assert.equal(after.wallets.find((wallet) => wallet.id === 'wallet-treasury')!.balance, treasuryBefore - 14);
    assert.equal(after.ulvees_exchanges.find((item) => item.id === submitted.ulvees_record?.id)?.status, 'settled');
    assert.equal(after.value_registry.find((item) => item.id === submitted.value_item?.id)?.owner_approved, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RECOIN transaction ledger retains more than 300 events for audit and duplicate controls', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-unbounded-ledger-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: join(root, 'state.json'), backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    const permitted = { ...steward, permissions: { ...steward.permissions, can_access_recoin: true } } as EcosystemUser;
    for (let index = 0; index < 160; index += 1) {
      const out = store.awardVerifiedRecoin({
        recipient: permitted,
        amount: 1,
        reason: `Distinct verified micro-award ${index}`,
        verified_source_type: 'ledger_retention_test',
        verified_source_id: `retention-${index}`,
        dedupeKey: `retention-${index}`,
      });
      assert.equal(out.awardedAmount, 1);
    }
    const internal = store as unknown as { state: { recoin_ledger: unknown[] } };
    assert.ok(internal.state.recoin_ledger.length > 300, 'ledger history must not be truncated at 300 records');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('Verified Loved Ones require both consents and Owner tier verification before peer transfers', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-loved-ones-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: join(root, 'state.json'), backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    const love = users.find((user) => user.role === 'love')!;
    const request = store.createRecoinLovedOnesRelationship(steward.email, love);
    assert.equal(request.ok, true);
    assert.equal(request.relationship?.status, 'pending_consent');
    assert.equal(store.verifyRecoinLovedOnesRelationship(request.relationship!.id, {
      verification_tier: 'Basic', verification_reference_hash: 'a'.repeat(64),
    }, owner).ok, false, 'Owner cannot verify until both participants consent');
    const consent = store.consentRecoinLovedOnesRelationship(request.relationship!.id, true, steward);
    assert.equal(consent.relationship?.status, 'pending_owner_verification');

    const verified = store.verifyRecoinLovedOnesRelationship(request.relationship!.id, {
      verification_tier: 'Basic',
      verification_reference_hash: 'a'.repeat(64),
    }, owner);
    assert.equal(verified.ok, true);
    assert.equal(verified.relationship?.status, 'active');
    assert.equal(verified.relationship?.transfer_limit_per_transaction, 1000);
    assert.equal(verified.relationship?.transfer_daily_limit, 5000);
    assert.equal(verified.relationship?.loan_limit, 1000);

    store.updateRecoinPolicy({ daily_user_cap: 1000, require_owner_approval_above: 1000 }, owner);
    const earned = store.awardVerifiedRecoin({
      recipient: love,
      amount: 500,
      reason: 'Verified relationship transfer funding',
      verified_source_type: 'loved_ones_test',
      verified_source_id: 'loved-ones-funding',
      dedupeKey: 'loved-ones-funding',
    });
    assert.equal(earned.awardedAmount, 500);
    const transfer = store.transferRecoin({
      to_wallet_id: `wallet-user-${steward.id}`,
      amount: 300,
      note: 'Consented Loved Ones transfer',
    }, love);
    assert.equal(transfer.ok, true);
    assert.equal(store.transferRecoin({
      to_wallet_id: `wallet-user-${steward.id}`,
      amount: 1001,
      note: 'Above Basic tier limit',
    }, love).ok, false);
    const internal = store as unknown as { state: { recoin_ledger: Array<{ relationship_id?: string; issuance_category?: string; direction?: string }> } };
    const transferLegs = internal.state.recoin_ledger.filter((entry) =>
      entry.relationship_id === request.relationship!.id && entry.issuance_category === 'transfer'
    );
    assert.deepEqual(transferLegs.slice(0, 2).map((entry) => entry.direction).sort(), ['credit', 'debit']);
    assert.equal(store.listRecoinLovedOnes(love).length, 1);
    assert.equal(store.listRecoinLovedOnes(owner).length, 1);
    assert.equal(store.revokeRecoinLovedOnesRelationship(request.relationship!.id, 'Test revocation', owner).ok, true);
    assert.equal(store.transferRecoin({
      to_wallet_id: `wallet-user-${steward.id}`,
      amount: 10,
      note: 'Should be blocked after revocation',
    }, love).ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Verified Loved Ones lending requires lender consent and Owner funding approval; repayments are zero-interest', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-loved-ones-loan-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: join(root, 'state.json'), backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    const love = users.find((user) => user.role === 'love')!;
    const relationship = store.createRecoinLovedOnesRelationship(steward.id, love).relationship!;
    assert.equal(store.consentRecoinLovedOnesRelationship(relationship.id, true, steward).ok, true);
    assert.equal(store.verifyRecoinLovedOnesRelationship(relationship.id, {
      verification_tier: 'Basic',
      verification_reference_hash: 'b'.repeat(64),
    }, owner).ok, true);
    store.updateRecoinPolicy({ daily_user_cap: 1000, require_owner_approval_above: 1000 }, owner);
    assert.equal(store.awardVerifiedRecoin({
      recipient: steward, amount: 600, reason: 'Lender earned balance funding',
      verified_source_type: 'test', verified_source_id: 'loan-lender-funding',
      dedupeKey: 'loan-lender-funding',
    }).awardedAmount, 600);

    const request = store.requestRecoinLoan({
      relationship_id: relationship.id,
      lender_id: steward.id,
      amount: 400,
      purpose: 'Emergency farm equipment repair',
      due_at: new Date(Date.now() + 30 * 86400000).toISOString(),
    }, love);
    assert.equal(request.ok, true);
    assert.equal(request.loan?.status, 'requested');
    assert.equal(request.loan?.interest_rate_bps, 0);
    assert.equal(store.approveRecoinLoan(request.loan!.id, owner).ok, false, 'Owner cannot fund before lender consent');
    assert.equal(store.respondToRecoinLoan(request.loan!.id, true, steward).ok, true);
    const funded = store.approveRecoinLoan(request.loan!.id, owner);
    assert.equal(funded.ok, true);
    assert.equal(funded.loan?.status, 'active');
    assert.equal(funded.loan?.outstanding_balance, 400);
    const afterLoanReward = store.awardVerifiedRecoin({
      recipient: love, amount: 800, reason: 'Independent verified reward after loan funding',
      verified_source_type: 'test', verified_source_id: 'after-loan-reward',
      dedupeKey: 'after-loan-reward',
    });
    assert.equal(afterLoanReward.awardedAmount, 800, 'loan disbursement is not counted against daily reward issuance caps');

    const partial = store.repayRecoinLoan(request.loan!.id, 150, love);
    assert.equal(partial.ok, true);
    assert.equal(partial.loan?.outstanding_balance, 250);
    assert.equal(partial.loan?.status, 'active');
    const final = store.repayRecoinLoan(request.loan!.id, 250, love);
    assert.equal(final.ok, true);
    assert.equal(final.loan?.outstanding_balance, 0);
    assert.equal(final.loan?.status, 'repaid');

    const overview = store.getEconomyOverview(owner);
    assert.equal(overview.loans.find((loan) => loan.id === request.loan!.id)?.status, 'repaid');
    const internal = store as unknown as { state: { recoin_ledger: Array<{ issuance_category?: string; direction?: string; amount: number }> } };
    const loanEntries = internal.state.recoin_ledger.filter((entry) =>
      entry.issuance_category === 'loan_disbursement' || entry.issuance_category === 'loan_repayment'
    );
    assert.equal(loanEntries.length, 6, 'disbursement and two repayments each have debit and credit legs');
    assert.equal(loanEntries.reduce((sum, entry) => sum + (entry.direction === 'credit' ? entry.amount : -entry.amount), 0), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('RECOIN generosity is reserve-funded and Owner reserve coverage target blocks excess issuance', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-reserve-coverage-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: join(root, 'state.json'), backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    const permitted = { ...steward, permissions: { ...steward.permissions, can_access_recoin: true } } as EcosystemUser;
    const initial = store.getEconomyOverview(owner);
    const reserve = initial.wallets.find((wallet) => wallet.id === 'wallet-reserve')!;
    const userGenerosity = initial.wallets.filter((wallet) => wallet.owner_type === 'user')
      .reduce((sum, wallet) => sum + wallet.generosity_balance, 0);
    assert.equal(reserve.balance + userGenerosity, 2500000, 'initial generosity must be funded out of the reserve allocation');

    const treasuryBefore = initial.wallets.find((wallet) => wallet.id === 'wallet-treasury')!.balance;
    store.updateRecoinPolicy({ treasury_reserve_ratio_pct: 100 }, owner);
    const held = store.awardVerifiedRecoin({
      recipient: permitted,
      amount: 1,
      reason: 'Award blocked by reserve coverage target',
      verified_source_type: 'reserve_coverage_test',
      verified_source_id: 'reserve-coverage',
      dedupeKey: 'reserve-coverage-test',
    });
    assert.equal(held.awardedAmount, 0);
    assert.equal(held.entry?.status, 'blocked_insufficient_funds');
    assert.equal(store.getEconomyOverview(owner).wallets.find((wallet) => wallet.id === 'wallet-treasury')!.balance, treasuryBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Loved Ones and RECOIN loan mutations roll back fully when durable persistence is blocked', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-persistence-rollback-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: join(root, 'state.json'), backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    const love = users.find((user) => user.role === 'love')!;
    const internal = store as unknown as {
      state: { recoin_loved_ones_relationships: unknown[]; recoin_loans: unknown[]; recoin_wallets: Array<{ id: string; balance: number; earned_balance: number }>; recoin_ledger: unknown[] };
      persistenceBlockedOnCorruption: boolean;
    };
    const relationshipsBefore = structuredClone(internal.state.recoin_loved_ones_relationships || []);
    internal.persistenceBlockedOnCorruption = true;
    const failedRequest = store.createRecoinLovedOnesRelationship(steward.id, love);
    assert.equal(failedRequest.ok, false);
    assert.deepEqual(internal.state.recoin_loved_ones_relationships || [], relationshipsBefore,
      'failed durable writes must not leave a phantom relationship or consent record');
    internal.persistenceBlockedOnCorruption = false;

    const relationship = store.createRecoinLovedOnesRelationship(steward.id, love).relationship!;
    assert.equal(store.consentRecoinLovedOnesRelationship(relationship.id, true, steward).ok, true);
    assert.equal(store.verifyRecoinLovedOnesRelationship(relationship.id, {
      verification_tier: 'Basic', verification_reference_hash: 'c'.repeat(64),
    }, owner).ok, true);
    store.updateRecoinPolicy({ daily_user_cap: 1000, require_owner_approval_above: 1000 }, owner);
    assert.equal(store.awardVerifiedRecoin({
      recipient: steward, amount: 500, reason: 'Loan rollback test funding',
      verified_source_type: 'test', verified_source_id: 'loan-rollback-funding',
      dedupeKey: 'loan-rollback-funding',
    }).awardedAmount, 500);
    const request = store.requestRecoinLoan({
      relationship_id: relationship.id, lender_id: steward.id, amount: 200,
      purpose: 'Test persistence rollback for loan repayment',
    }, love);
    assert.equal(request.ok, true);
    assert.equal(store.respondToRecoinLoan(request.loan!.id, true, steward).ok, true);
    assert.equal(store.approveRecoinLoan(request.loan!.id, owner).ok, true);

    const walletsBefore = structuredClone(internal.state.recoin_wallets);
    const loansBefore = structuredClone(internal.state.recoin_loans);
    const ledgerBefore = structuredClone(internal.state.recoin_ledger);
    internal.persistenceBlockedOnCorruption = true;
    const failedRepayment = store.repayRecoinLoan(request.loan!.id, 50, love);
    assert.equal(failedRepayment.ok, false);
    assert.deepEqual(internal.state.recoin_wallets, walletsBefore, 'wallet balances must roll back together');
    assert.deepEqual(internal.state.recoin_loans, loansBefore, 'loan principal and status must roll back');
    assert.deepEqual(internal.state.recoin_ledger, ledgerBefore, 'neither ledger leg may survive a failed commit');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RECOIN transfers, Loved Ones relationship changes, and loan movements fail closed during offline replay', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-offline-finance-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const love = users.find((user) => user.role === 'love')!;
    const actor = {
      ...love,
      permissions: { ...love.permissions, can_access_recoin: true },
    } as EcosystemUser;
    const internal = store as unknown as {
      state: {
        recoin_wallets: unknown[];
        recoin_loans: unknown[];
        recoin_loved_ones_relationships: unknown[];
      };
    };
    const walletsBefore = structuredClone(internal.state.recoin_wallets);
    const loansBefore = structuredClone(internal.state.recoin_loans || []);
    const relationshipsBefore = structuredClone(internal.state.recoin_loved_ones_relationships || []);
    const baseRevision = store.getCurrentDescendantSyncRevision();
    const endpoints = [
      { endpoint: '/api/economy/transfer', method: 'POST' as const, payload: { to_wallet_id: 'wallet-treasury', amount: 1, note: 'offline replay must not transfer' } },
      { endpoint: '/api/economy/loved-ones/relationships', method: 'POST' as const, payload: { other_user_id: users.find((user) => user.id !== love.id)?.id || '' } },
      { endpoint: '/api/economy/loved-ones/loans', method: 'POST' as const, payload: { relationship_id: 'offline-relationship', lender_id: 'offline-lender', amount: 1, purpose: 'offline replay must not create a loan' } },
      { endpoint: '/api/economy/loved-ones/loans/offline-loan/repay', method: 'POST' as const, payload: { amount: 1 } },
    ];
    const result = store.reconcileOfflineMutations(endpoints.map((item, index) => ({
      id: `offline-recoin-${index}`,
      transaction_id: `offline-recoin-tx-${index}`,
      base_revision: baseRevision,
      endpoint: item.endpoint,
      method: item.method,
      payload: item.payload,
      created_at: new Date(index * 1000).toISOString(),
      label: 'RECOIN offline safety regression',
    })), actor);

    assert.equal(result.results.length, endpoints.length);
    assert.ok(result.results.every((item) => item.status === 'rejected_unauthorized'));
    assert.ok(result.results.every((item) => item.message.includes('not permitted for offline replay')));
    assert.deepEqual(internal.state.recoin_wallets, walletsBefore, 'offline replay must not move any RECOIN balance');
    assert.deepEqual(internal.state.recoin_loans || [], loansBefore, 'offline replay must not create, fund, or repay loans');
    assert.deepEqual(internal.state.recoin_loved_ones_relationships || [], relationshipsBefore, 'offline replay must not change consent or relationship status');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
