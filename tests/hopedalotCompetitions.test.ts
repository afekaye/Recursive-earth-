import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RecursiveEarthStore } from '../server/store.ts';

test('HOPEDALOT competitions enforce Owner controls, private entries and idempotent earnings', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-hopedalot-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: path.join(root, 'state.json'),
      backupRoot: path.join(root, 'backups'),
    });
    const owner = store.getUserById(store.getOwnerId())!;
    const participant = store.getUserByEmail('love.marcus@recursive.earth')!;
    assert.equal(owner.role, 'owner');
    assert.equal(participant.role, 'love');

    const denied = store.createHopedalotCompetition({
      stream: 'currency_artwork',
      title: 'Unauthorized cycle',
      cycle_label: 'test',
      starts_at: new Date(Date.now() - 60_000).toISOString(),
      ends_at: new Date(Date.now() + 60_000).toISOString(),
      rules_summary: 'test rules',
    }, participant);
    assert.equal(denied.ok, false);

    const created = store.createHopedalotCompetition({
      stream: 'currency_artwork',
      title: 'Artwork Competition 01',
      cycle_label: 'Test cycle',
      sequence_number: 1,
      starts_at: new Date(Date.now() - 60_000).toISOString(),
      ends_at: new Date(Date.now() + 60_000).toISOString(),
      rules_summary: 'Original artwork; rights required.',
    }, owner);
    assert.equal(created.ok, true);
    assert.equal(created.competition?.entry_fee_enabled, false);
    const competitionId = created.competition!.id;
    const duplicateSequence = store.createHopedalotCompetition({
      stream: 'currency_artwork',
      title: 'Duplicate artwork slot',
      cycle_label: 'Test cycle',
      sequence_number: 1,
      starts_at: new Date(Date.now() + 120_000).toISOString(),
      ends_at: new Date(Date.now() + 180_000).toISOString(),
      rules_summary: 'Duplicate slot must be rejected.',
    }, owner);
    assert.equal(duplicateSequence.ok, false);

    const submitted = store.submitHopedalotEntry(competitionId, {
      submission_title: 'My currency artwork',
      description: 'Original design',
      media_references: ['https://example.invalid/artwork.png'],
      rights_confirmed: true,
    }, participant);
    assert.equal(submitted.ok, true);
    const entryId = submitted.entry!.id;

    assert.equal(store.getHopedalotCompetitionSnapshot(participant).entries.length, 1);
    assert.equal(store.reviewHopedalotEntry(entryId, { status: 'approved' }, owner).ok, false);
    assert.equal(store.reviewHopedalotEntry(entryId, { status: 'approved', score: 90 }, owner).ok, true);
    const earningInput = {
      competition_id: competitionId,
      entry_id: entryId,
      participant_id: participant.id,
      participant_name: participant.display_name,
      source_type: 'prize' as const,
      amount: 25,
      unit: 'RECOIN' as const,
      idempotency_key: 'test-earning-001',
      evidence_reference: 'owner-approved-test-evidence',
    };
    const earning = store.recordHopedalotEarning(earningInput, owner);
    assert.equal(earning.ok, true);
    assert.equal(earning.earning?.status, 'pending_owner_release');
    assert.equal(store.recordHopedalotEarning(earningInput, owner).ok, false);
    assert.equal(store.getHopedalotCompetitionSnapshot(participant).earnings.length, 1);
    assert.equal(store.getHopedalotCompetitionSnapshot(owner).earnings.length, 1);
    assert.equal(store.releaseHopedalotEarning(earning.earning!.id, owner).earning?.status, 'released');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
