/**
 * Pure uncertainty-fence reference model for tests and design validation only.
 *
 * This module has no I/O, persistence, cryptographic authority, trusted anchor,
 * Owner approval path, or production writer integration. A production adapter
 * must obtain the anchor and anti-rollback witness from independently qualified
 * failure/rollback domains before it may use an equivalent decision.
 */
export type UncertaintyAnchorRecord = {
  installation_id: string;
  journal_id: string;
  sequence: number;
  state: 'PREPARED' | 'COMMITTED';
  previous_generation: number;
  candidate_generation: number;
  candidate_sha256: string;
};

export type UncertaintyJournalObservation = {
  installation_id: string;
  journal_id: string;
  generation: number;
  snapshot_sha256: string | null;
};

export type UncertaintyFenceDecision =
  | { write_allowed: true; reason: 'ANCHORED_GENERATION_MATCH' }
  | {
      write_allowed: false;
      reason:
        | 'ANCHOR_UNAVAILABLE'
        | 'ANCHOR_MISSING'
        | 'ANCHOR_MALFORMED'
        | 'ANCHOR_IDENTITY_MISMATCH'
        | 'ANCHOR_ROLLBACK_OR_STALE'
        | 'COMMIT_UNCERTAIN'
        | 'JOURNAL_ROLLBACK'
        | 'JOURNAL_GENERATION_MISMATCH';
    };

const SHA256 = /^[a-f0-9]{64}$/i;

/**
 * Returns fail-closed unless a committed anchor exactly matches the active
 * journal and is at least as new as an independently supplied trusted high-water.
 * The caller must not treat a local value as that independent witness.
 */
export function evaluateUncertaintyFence(
  anchor: UncertaintyAnchorRecord | null,
  journal: UncertaintyJournalObservation,
  trustedMinimumSequence: number | null,
  anchorAvailable = true
): UncertaintyFenceDecision {
  if (!anchorAvailable) return { write_allowed: false, reason: 'ANCHOR_UNAVAILABLE' };
  if (!anchor) return { write_allowed: false, reason: 'ANCHOR_MISSING' };

  if (!anchor.installation_id || !anchor.journal_id ||
      !Number.isSafeInteger(anchor.sequence) || anchor.sequence < 1 ||
      !Number.isSafeInteger(anchor.previous_generation) || anchor.previous_generation < 0 ||
      !Number.isSafeInteger(anchor.candidate_generation) ||
      anchor.candidate_generation !== anchor.previous_generation + 1 ||
      !SHA256.test(anchor.candidate_sha256) ||
      (anchor.state !== 'PREPARED' && anchor.state !== 'COMMITTED') ||
      !journal.installation_id || !journal.journal_id ||
      !Number.isSafeInteger(journal.generation) || journal.generation < 0 ||
      !(journal.snapshot_sha256 === null || SHA256.test(journal.snapshot_sha256))) {
    return { write_allowed: false, reason: 'ANCHOR_MALFORMED' };
  }

  if (anchor.installation_id !== journal.installation_id ||
      anchor.journal_id !== journal.journal_id) {
    return { write_allowed: false, reason: 'ANCHOR_IDENTITY_MISMATCH' };
  }

  if (!Number.isSafeInteger(trustedMinimumSequence) ||
      trustedMinimumSequence === null ||
      anchor.sequence < trustedMinimumSequence) {
    return { write_allowed: false, reason: 'ANCHOR_ROLLBACK_OR_STALE' };
  }

  if (anchor.state === 'PREPARED') {
    return { write_allowed: false, reason: 'COMMIT_UNCERTAIN' };
  }

  if (journal.generation < anchor.candidate_generation) {
    return { write_allowed: false, reason: 'JOURNAL_ROLLBACK' };
  }
  if (journal.generation !== anchor.candidate_generation ||
      journal.snapshot_sha256 !== anchor.candidate_sha256) {
    return { write_allowed: false, reason: 'JOURNAL_GENERATION_MISMATCH' };
  }

  return { write_allowed: true, reason: 'ANCHORED_GENERATION_MATCH' };
}
