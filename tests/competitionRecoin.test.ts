import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecursiveEarthStore } from '../server/store';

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
    const internal = store as unknown as { persistToDisk: () => void; lastPersistError: string | null };
    const originalPersist = internal.persistToDisk;
    internal.persistToDisk = () => { internal.lastPersistError = 'simulated atomic write failure'; };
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
