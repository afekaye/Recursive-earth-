import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateUncertaintyFence,
  type UncertaintyAnchorRecord,
  type UncertaintyJournalObservation,
} from '../server/completionAgentUncertaintyModel';

const sha = 'a'.repeat(64);
const anchor: UncertaintyAnchorRecord = {
  installation_id: 'installation-test',
  journal_id: 'journal-test',
  sequence: 8,
  state: 'COMMITTED',
  previous_generation: 7,
  candidate_generation: 8,
  candidate_sha256: sha,
};
const journal: UncertaintyJournalObservation = {
  installation_id: 'installation-test',
  journal_id: 'journal-test',
  generation: 8,
  snapshot_sha256: sha,
};

test('uncertainty model permits writes only for an exact committed anchor match', () => {
  assert.deepEqual(evaluateUncertaintyFence(anchor, journal, 8), {
    write_allowed: true,
    reason: 'ANCHORED_GENERATION_MATCH',
  });
});

test('uncertainty model fails closed for unavailable or missing anchor', () => {
  assert.equal(evaluateUncertaintyFence(anchor, journal, 8, false).reason, 'ANCHOR_UNAVAILABLE');
  assert.equal(evaluateUncertaintyFence(null, journal, 8).reason, 'ANCHOR_MISSING');
});

test('uncertainty model blocks PREPARED commits and stale anchor sequences', () => {
  assert.equal(evaluateUncertaintyFence({ ...anchor, state: 'PREPARED' }, journal, 8).reason, 'COMMIT_UNCERTAIN');
  assert.equal(evaluateUncertaintyFence({ ...anchor, sequence: 7 }, journal, 8).reason, 'ANCHOR_ROLLBACK_OR_STALE');
});

test('uncertainty model blocks identity mismatch, rollback and generation/digest disagreement', () => {
  assert.equal(evaluateUncertaintyFence({ ...anchor, journal_id: 'other' }, journal, 8).reason, 'ANCHOR_IDENTITY_MISMATCH');
  assert.equal(evaluateUncertaintyFence(anchor, { ...journal, generation: 7 }, 8).reason, 'JOURNAL_ROLLBACK');
  assert.equal(evaluateUncertaintyFence(anchor, { ...journal, snapshot_sha256: 'b'.repeat(64) }, 8).reason, 'JOURNAL_GENERATION_MISMATCH');
});

test('uncertainty model rejects malformed records and absent independent high-water', () => {
  assert.equal(evaluateUncertaintyFence({ ...anchor, candidate_generation: 10 }, journal, 8).reason, 'ANCHOR_MALFORMED');
  assert.equal(evaluateUncertaintyFence(anchor, journal, null).reason, 'ANCHOR_ROLLBACK_OR_STALE');
});
