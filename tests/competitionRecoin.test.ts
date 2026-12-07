import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecursiveEarthStore, retainRecentRecoinLedgerEntries } from '../server/store';

test('competition awards require Owner approval and settle once into the RECOIN ledger', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-competition-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: join(root, 'state.json'), backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find(u => u.role === 'owner')!;
    const steward = users.find(u => u.role === 'steward')!;
    const love = users.find(u => u.role === 'love')!;
    store.updateRecoinPolicy({ enabled: true }, owner);
    const start_at = new Date(Date.now() - 60_000).toISOString();
    const end_at = new Date(Date.now() + 86_400_000).toISOString();
    const created = store.createCompetition({ kind: 'currency_artwork', title: 'Currency artwork', period_key: '2026-12', description: 'Original artwork competition', start_at, end_at, prize_pool: 100 }, owner);
    assert.equal(created.ok, true);
    const id = created.competition!.id;
    assert.equal(store.setCompetitionStatus(id, 'active', owner).ok, true);
    assert.equal(store.updateUserGovernance(steward.id, { permissions: { can_access_recoin: false } }, owner).ok, true);
    assert.equal(store.listCompetitions(steward).length, 1, 'eligible Love can browse without RECOIN capability');
    assert.equal(store.submitCompetitionEntry(id, { title: 'Missing metrics', description: 'A valid description but no performance metrics.', submission_url: 'https://example.test/no-metrics' }, steward).ok, false);
    assert.equal(store.submitCompetitionEntry(id, { title: 'Invalid metrics', description: 'Artwork views must be a whole number.', submission_url: 'https://example.test/bad-metrics', performance_metrics: { views: 1.5 } }, steward).ok, false);
    const entry = store.submitCompetitionEntry(id, { title: 'First artwork', description: 'Original design with authorship evidence and creation notes.', submission_url: 'https://example.test/artwork', performance_metrics: { views: 100, votes: 10 }, allow_public_promotion: true }, steward);
    assert.equal(entry.ok, true);
    assert.equal(store.submitCompetitionEntry(id, { title: 'First artwork', description: 'Duplicate title and evidence should be rejected.', submission_url: 'https://example.test/duplicate', performance_metrics: { views: 100, votes: 10 } }, steward).ok, false);
    assert.equal(store.submitCompetitionEntry(id, { title: 'Another artwork', description: 'The same evidence URL cannot be submitted twice.', submission_url: 'https://example.test/artwork', performance_metrics: { views: 100 } }, steward).ok, false);
    assert.equal(store.judgeCompetitionEntry(id, entry.entry!.id, { score: 95, rank: 1, prize: 75, approved: true }, steward).ok, false);
    assert.equal(store.approveCompetitionPayout(id, entry.entry!.id, steward).ok, false);
    assert.equal(store.judgeCompetitionEntry(id, entry.entry!.id, { score: 95, rank: 1, prize: 75, approved: true }, owner).ok, true);
    assert.equal(store.approveCompetitionPayout(id, entry.entry!.id, owner).ok, false, 'unverified metrics must block payout');
    assert.equal(store.judgeCompetitionEntry(id, entry.entry!.id, { score: 95, rank: 1, prize: 75, approved: true, metrics_verified: true }, owner).ok, true);
    assert.equal(store.approveCompetitionPayout(id, entry.entry!.id, owner).ok, false, 'RECOIN permission must be revalidated at payout');
    assert.equal(store.updateUserGovernance(steward.id, { permissions: { can_access_recoin: true } }, owner).ok, true);
    const paid = store.approveCompetitionPayout(id, entry.entry!.id, owner);
    assert.equal(paid.ok, true);
    assert.equal(store.approveCompetitionPayout(id, entry.entry!.id, owner).ok, false);
    const state = store.getRecoinState(owner);
    assert.ok(state.ledger.some(x => x.id === paid.ledger_id && x.event_id === `competition:${id}:${entry.entry!.id}` && x.issuance_category === 'competition_prize' && x.amount === 75));
    assert.equal(store.getEconomyOverview(owner).wallets.find(w => w.owner_id === steward.id)?.earned_balance, 75);
    assert.equal(store.listCompetitions(love).find(p => p.id === id)?.entries.length, 0, 'unpublished results stay private');
    assert.equal(store.setCompetitionStatus(id, 'closed', owner).ok, true);
    assert.equal(store.publishCompetitionResults(id, true, owner).ok, true);
    assert.equal(store.listCompetitions(love).find(p => p.id === id)?.entries.some(e => e.id === entry.entry!.id), true, 'only opted-in winners appear after publication');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('competition prize commitments cannot exceed the Owner-defined pool', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-competition-budget-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: join(root, 'state.json'), backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find(u => u.role === 'owner')!;
    const steward = users.find(u => u.role === 'steward')!;
    const start_at = new Date(Date.now() - 60_000).toISOString();
    const end_at = new Date(Date.now() + 86_400_000).toISOString();
    const p = store.createCompetition({ kind: 'farmer_of_the_year', title: 'Farmer of the Year', period_key: '2026', description: '', start_at, end_at, prize_pool: 10 }, owner).competition!;
    store.setCompetitionStatus(p.id, 'active', owner);
    const e = store.submitCompetitionEntry(p.id, { title: 'Farm records', description: 'Verified production records and supporting farm evidence.', submission_url: 'https://example.test/farm', performance_metrics: { production_kg: 1200, quality_score: 90 } }, steward).entry!;
    assert.equal(store.judgeCompetitionEntry(p.id, e.id, { score: 90, rank: 1, prize: 11, approved: true }, owner).ok, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('competition payout restores the exact in-memory state when durable persistence fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-competition-persist-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: join(root, 'state.json'), backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find(u => u.role === 'owner')!;
    const steward = users.find(u => u.role === 'steward')!;
    store.updateRecoinPolicy({ enabled: true }, owner);
    const start_at = new Date(Date.now() - 60_000).toISOString();
    const end_at = new Date(Date.now() + 86_400_000).toISOString();
    const p = store.createCompetition({ kind: 'video_ambassador', title: 'Video Ambassador', period_key: '2026-12', description: '', start_at, end_at, prize_pool: 100 }, owner).competition!;
    store.setCompetitionStatus(p.id, 'active', owner);
    const entry = store.submitCompetitionEntry(p.id, {
      title: 'Launch video', description: 'Video campaign with source analytics and audience evidence.',
      submission_url: 'https://example.test/video', performance_metrics: { views: 500, likes: 50, shares: 10, watch_minutes: 120 },
    }, steward).entry!;
    store.judgeCompetitionEntry(p.id, entry.id, { score: 90, rank: 1, prize: 75, approved: true, metrics_verified: true }, owner);
    const internal = store as unknown as { persistToDisk: () => void; lastPersistError: string | null; lastPersistPrimaryCommitted: boolean };
    const originalPersist = internal.persistToDisk;
    internal.persistToDisk = () => { internal.lastPersistPrimaryCommitted = false; internal.lastPersistError = 'simulated atomic write failure'; };
    const payout = store.approveCompetitionPayout(p.id, entry.id, owner);
    internal.persistToDisk = originalPersist;
    internal.lastPersistError = null;
    assert.equal(payout.ok, false);
    assert.equal(store.getRecoinState(owner).ledger.some(x => x.event_id === `competition:${p.id}:${entry.id}`), false);
    const restored = store.listCompetitions(owner).find(x => x.id === p.id)!.entries.find(x => x.id === entry.id)!;
    assert.equal(restored.status, 'approved_for_payout');
    assert.equal(restored.payout_ledger_id, null);
    assert.notEqual(store.getEconomyOverview(owner).wallets.find(w => w.owner_id === steward.id)?.earned_balance, 75);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('Owner annual calendar creates 10 sequential artwork, 12 advertiser, 12 video and one farmer draft without funding', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-competition-calendar-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: join(root, 'state.json'), backupRoot: join(root, 'backups') });
    const users = store.listUsersForOwner();
    const owner = users.find(u => u.role === 'owner')!;
    const steward = users.find(u => u.role === 'steward')!;
    assert.equal(store.generateAnnualCompetitionCalendar(2027, steward).ok, false, 'only Owner may generate the calendar');
    const result = store.generateAnnualCompetitionCalendar(2027, owner);
    assert.equal(result.ok, true);
    assert.equal(result.created, 35);
    const programmes = store.listCompetitions(owner).filter(p => p.period_key.startsWith('2027') || p.period_key === '2027');
    assert.equal(programmes.length, 35);
    assert.equal(programmes.filter(p => p.kind === 'currency_artwork').length, 10);
    assert.deepEqual(programmes.filter(p => p.kind === 'currency_artwork').map(p => p.artwork_sequence).sort((a,b)=>(a||0)-(b||0)), [1,2,3,4,5,6,7,8,9,10]);
    assert.equal(programmes.filter(p => p.kind === 'monthly_advertiser').length, 12);
    assert.equal(programmes.filter(p => p.kind === 'video_ambassador').length, 12);
    assert.equal(programmes.filter(p => p.kind === 'farmer_of_the_year').length, 1);
    assert.ok(programmes.every(p => p.status === 'draft' && p.prize_pool === 0 && p.paid_total === 0 && p.entries.length === 0));
    const duplicate = store.generateAnnualCompetitionCalendar(2027, owner);
    assert.equal(duplicate.ok, false);
    assert.equal(store.listCompetitions(owner).length, 35, 'duplicate generation must not create a partial second calendar');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('annual calendar generation rolls back completely when durable persistence fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-competition-calendar-persist-'));
  try {
    const store = new RecursiveEarthStore({ dataFile: join(root, 'state.json'), backupRoot: join(root, 'backups') });
    const owner = store.listUsersForOwner().find(u => u.role === 'owner')!;
    const internal = store as unknown as { persistToDisk: () => void; lastPersistError: string | null; lastPersistPrimaryCommitted: boolean };
    const originalPersist = internal.persistToDisk;
    internal.persistToDisk = () => { internal.lastPersistPrimaryCommitted = false; internal.lastPersistError = 'simulated atomic write failure'; };
    const result = store.generateAnnualCompetitionCalendar(2028, owner);
    internal.persistToDisk = originalPersist;
    internal.lastPersistError = null;
    assert.equal(result.ok, false);
    assert.equal(store.listCompetitions(owner).length, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('RECOIN ledger retention preserves every current-day award beyond the 300-entry history window', () => {
  const now = new Date('2026-12-05T19:00:00.000Z');
  const yesterday = '2026-12-04T23:59:59.000Z';
  const today = '2026-12-05T00:00:01.000Z';
  const entries = Array.from({ length: 300 }, (_, i) => ({
    id: `older-${i}`, recipient_id: 'recipient', recipient_email: 'recipient@example.test',
    amount: 1, reason: 'older retained history', verified_source_type: 'test',
    verified_source_id: String(i), status: 'awarded' as const, created_at: yesterday,
  }));
  const currentDayEntries = Array.from({ length: 5 }, (_, i) => ({
    id: `today-${i}`, recipient_id: 'recipient', recipient_email: 'recipient@example.test',
    amount: 1, reason: 'current-day award', verified_source_type: 'test',
    verified_source_id: String(i), status: 'awarded' as const, created_at: today,
  }));
  const retained = retainRecentRecoinLedgerEntries([...entries, ...currentDayEntries], now);
  assert.equal(retained.length, 305, 'all current-day awards survive even when older history fills the first 300 slots');
  assert.equal(retained.filter(entry => entry.created_at.startsWith('2026-12-05')).length, 5);
  assert.ok(retained.slice(0, 300).every(entry => entry.id.startsWith('older-')));
});


test('RECOIN transfer rolls back in memory when the primary state commit fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-primary-failure-'));
  try {
    const dataFile = join(root, 'state.json');
    const store = new RecursiveEarthStore({ dataFile, backupRoot: join(root, 'backups') });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    store.updateRecoinPolicy({ enabled: true }, owner);
    const funding = store.awardVerifiedRecoin({
      recipient: owner, amount: 25, reason: 'Verified isolated transfer funding',
      verified_source_type: 'test', verified_source_id: 'transfer-funding-1',
      dedupeKey: 'test:transfer-funding-1',
    });
    assert.equal(funding.awardedAmount, 25);
    const beforeWallets = JSON.stringify(store.getEconomyOverview(owner).wallets);
    const beforeLedger = JSON.stringify(store.getRecoinState(owner).ledger);
    const beforeDisk = readFileSync(dataFile, 'utf8');

    const internal = store as unknown as {
      persistToDisk: (targetState?: unknown) => void;
      lastPersistError: string | null;
      lastPersistPrimaryCommitted: boolean;
    };
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    internal.persistToDisk = () => {
      calls++;
      internal.lastPersistPrimaryCommitted = false;
      internal.lastPersistError = 'injected primary state write failure';
    };

    const result = store.transferRecoin({
      to_wallet_id: 'wallet-treasury', amount: 10, note: 'isolated failure-injection test',
    }, owner);

    internal.persistToDisk = originalPersist;
    internal.lastPersistError = null;
    assert.equal(calls, 1, 'transfer and its audit event must share one persistence attempt');
    assert.equal(result.ok, false);
    assert.equal(JSON.stringify(store.getEconomyOverview(owner).wallets), beforeWallets);
    assert.equal(JSON.stringify(store.getRecoinState(owner).ledger), beforeLedger);
    assert.equal(readFileSync(dataFile, 'utf8'), beforeDisk);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RECOIN transfer remains committed when primary state is durable but last-good promotion fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-recoin-shadow-failure-'));
  try {
    const dataFile = join(root, 'state.json');
    const backupRoot = join(root, 'backups');
    const store = new RecursiveEarthStore({ dataFile, backupRoot });
    const owner = store.listUsersForOwner().find(user => user.role === 'owner')!;
    store.updateRecoinPolicy({ enabled: true }, owner);
    const funding = store.awardVerifiedRecoin({
      recipient: owner, amount: 25, reason: 'Verified isolated transfer funding',
      verified_source_type: 'test', verified_source_id: 'transfer-funding-2',
      dedupeKey: 'test:transfer-funding-2',
    });
    assert.equal(funding.awardedAmount, 25);
    const sourceId = `wallet-user-${owner.id}`;
    const internal = store as unknown as {
      state: unknown;
      persistToDisk: (targetState?: unknown) => void;
      lastPersistError: string | null;
      lastPersistPrimaryCommitted: boolean;
    };
    const originalPersist = internal.persistToDisk;
    let calls = 0;
    internal.persistToDisk = (targetState) => {
      calls++;
      // Simulate the real persistence order: primary state atomic commit succeeds,
      // then the separate .last-good promotion fails.
      writeFileSync(dataFile, JSON.stringify(targetState ?? internal.state, null, 2));
      internal.lastPersistPrimaryCommitted = true;
      internal.lastPersistError = 'injected .last-good promotion failure';
    };

    const result = store.transferRecoin({
      to_wallet_id: 'wallet-treasury', amount: 10, note: 'isolated shadow-failure test',
    }, owner);

    internal.persistToDisk = originalPersist;
    assert.equal(calls, 1, 'audit must not cause an earlier independent commit');
    assert.equal(result.ok, true, 'a committed transfer must not be reported as failed/retryable');
    assert.match(result.warning || '', /last-good promotion failure/);

    const memoryWallets = store.getEconomyOverview(owner).wallets;
    const diskState = JSON.parse(readFileSync(dataFile, 'utf8'));
    const memorySource = memoryWallets.find(wallet => wallet.id === sourceId)!;
    const memoryTreasury = memoryWallets.find(wallet => wallet.id === 'wallet-treasury')!;
    const diskSource = diskState.recoin_wallets.find((wallet: any) => wallet.id === sourceId);
    const diskTreasury = diskState.recoin_wallets.find((wallet: any) => wallet.id === 'wallet-treasury');
    assert.equal(memorySource.earned_balance, diskSource.earned_balance);
    assert.equal(memoryTreasury.earned_balance, diskTreasury.earned_balance);

    const restarted = new RecursiveEarthStore({ dataFile, backupRoot });
    const restartedWallets = restarted.getEconomyOverview(owner).wallets;
    assert.equal(restartedWallets.find(wallet => wallet.id === sourceId)!.earned_balance, memorySource.earned_balance);
    assert.equal(restartedWallets.find(wallet => wallet.id === 'wallet-treasury')!.earned_balance, memoryTreasury.earned_balance);
    assert.equal(restarted.getRecoinState(owner).ledger.some(entry =>
      entry.issuance_category === 'transfer' && entry.verified_source_id === sourceId && entry.amount === 10
    ), true, 'restart must recover exactly one committed transfer');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('RECOIN ledger retention never evicts pending Owner decisions', () => {
  const now = new Date('2026-12-07T21:00:00.000Z');
  const oldEntries = Array.from({ length: 350 }, (_, i) => ({
    id: `older-${i}`, recipient_id: 'recipient', recipient_email: 'recipient@example.test',
    amount: 1, reason: 'older retained history', verified_source_type: 'test',
    verified_source_id: String(i), status: 'awarded' as const, created_at: '2026-01-01T00:00:00.000Z',
  }));
  const pending = {
    id: 'pending-owner-decision', recipient_id: 'recipient', recipient_email: 'recipient@example.test',
    amount: 0, requested_amount: 50, reason: 'Awaiting Owner review', verified_source_type: 'test',
    verified_source_id: 'pending-1', status: 'pending_owner_approval' as const,
    created_at: '2026-01-01T00:00:00.000Z',
  };
  const retained = retainRecentRecoinLedgerEntries([...oldEntries, pending], now);
  assert.equal(retained.length, 351, 'older accounting history must remain append-only beyond the 300-entry display window');
  assert.ok(retained.some(entry => entry.id === pending.id),
    'an unresolved Owner decision must not disappear when the recent-history window rolls forward');
});
