/**
 * Descriptor-capability transaction protocol for the completion-agent journal.
 *
 * This module deliberately accepts no filesystem paths and contains no Node pathname
 * operations. A production adapter must supply capabilities backed by pinned directory
 * descriptors and a stable, cross-process lock inode. Until such an adapter is qualified,
 * this protocol is not a production persistence provider.
 */
export type JournalCommitOutcome =
  | { status: 'committed'; revision: number; sha256: string }
  | { status: 'conflict'; actualRevision: number }
  | { status: 'commit_uncertain'; revision: number; sha256: string; cause: unknown };

export interface PinnedJournalDirectory {
  /** True only for a retained capability to the validated journal directory. */
  readonly descriptorAnchored: true;
  /** Acquire a process-shared exclusive lock and retain the lock-file descriptor/inode. */
  acquireStableLock(): Promise<PinnedJournalLock>;
  /** Read only a regular file opened relative to the pinned directory capability. */
  readRegular(name: 'journal.snapshot'): Promise<Uint8Array | null>;
  /** Create a unique, exclusive regular temp file relative to the pinned directory. */
  createExclusiveTemp(): Promise<PinnedJournalTemp>;
  /** Atomic same-directory rename relative to the pinned directory; never path-resolve. */
  publishReplace(temp: PinnedJournalTemp, target: 'journal.snapshot'): Promise<void>;
  /** fsync the pinned directory descriptor. */
  syncDirectory(): Promise<void>;
  /** Read-back after publication through the same pinned directory capability. */
  readBack(name: 'journal.snapshot'): Promise<Uint8Array | null>;
  /** Remove only this transaction's still-unpublished temp entry relative to the directory. */
  unlinkTemp(temp: PinnedJournalTemp): Promise<void>;
}
export interface PinnedJournalLock {
  /** Validate the lock pathname still names the inode held by this descriptor. */
  assertCurrentIdentity(): Promise<void>;
  release(): Promise<void>;
}
export interface PinnedJournalTemp {
  writeAll(bytes: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  readBack(): Promise<Uint8Array>;
  close(): Promise<void>;
}
export interface JournalEnvelopeCodec {
  decode(bytes: Uint8Array): { revision: number; sha256: string };
  validate(bytes: Uint8Array): void;
  sha256(bytes: Uint8Array): string;
}
export class JournalTransactionError extends Error {
  constructor(
    message: string,
    readonly code: 'UNSUPPORTED_CAPABILITY' | 'CORRUPT' | 'LOCK_RELEASE_FAILED' |
      'TRANSACTION_AND_LOCK_RELEASE_FAILED' | 'TEMP_CLEANUP_FAILED',
    readonly details?: { primaryError: unknown; secondaryError: unknown },
  ) { super(message); this.name = 'JournalTransactionError'; }
}

/**
 * Commit one already-encoded immutable journal envelope. The adapter contract requires
 * openat2/openat-style resolution beneath the pinned directory, O_NOFOLLOW semantics,
 * descriptor identity checks, cross-process locking, same-directory atomic rename and
 * directory fsync. A pathname-only adapter is intentionally not assignable here.
 */
export async function commitJournalEnvelope(
  directory: PinnedJournalDirectory,
  codec: JournalEnvelopeCodec,
  expectedRevision: number,
  nextBytes: Uint8Array,
): Promise<JournalCommitOutcome> {
  if (!directory || directory.descriptorAnchored !== true ||
      typeof directory.acquireStableLock !== 'function') {
    throw new JournalTransactionError('Descriptor-anchored journal capability is required', 'UNSUPPORTED_CAPABILITY');
  }
  codec.validate(nextBytes);
  const next = codec.decode(nextBytes);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || next.revision !== expectedRevision + 1) {
    throw new Error('Journal revision must advance exactly once from the expected revision');
  }

  const lock = await directory.acquireStableLock();
  let temp: PinnedJournalTemp | null = null;
  let published = false;
  let outcome: JournalCommitOutcome | null = null;
  let primaryError: unknown;
  let cleanupError: unknown;
  let releaseError: unknown;
  try {
    await lock.assertCurrentIdentity();
    const currentBytes = await directory.readRegular('journal.snapshot');
    const currentRevision = currentBytes ? codec.decode(currentBytes).revision : 0;
    if (currentRevision !== expectedRevision) {
      outcome = { status: 'conflict', actualRevision: currentRevision };
    } else {
      temp = await directory.createExclusiveTemp();
      await temp.writeAll(nextBytes);
      await temp.sync();
      const staged = await temp.readBack();
      if (codec.sha256(staged) !== next.sha256) throw new Error('Staged journal read-back digest mismatch');
      await temp.close();
      await lock.assertCurrentIdentity();
      const previousDigest = currentBytes ? codec.sha256(currentBytes) : null;
      try {
        await directory.publishReplace(temp, 'journal.snapshot');
        published = true;
      } catch (publishError) {
        // A capability may complete rename and then lose its acknowledgement. Reconcile
        // the target while the same stable lock is still held before deciding whether the
        // staged name is safe to clean up or the commit outcome is uncertain.
        let observed: Uint8Array | null;
        try {
          observed = await directory.readBack('journal.snapshot');
        } catch (reconcileError) {
          published = true; // retain possible staged/published artifacts for recovery
          outcome = {
            status: 'commit_uncertain', revision: next.revision, sha256: next.sha256,
            cause: { publishError, reconcileError },
          };
          observed = null;
        }
        if (!outcome) {
          const observedDigest = observed ? codec.sha256(observed) : null;
          if (observedDigest === next.sha256) {
            published = true;
          } else if (observedDigest === previousDigest) {
            // The old target is still authoritative; ordinary temp cleanup is safe.
            throw publishError;
          } else {
            // The target changed to an unrecognized state. Do not unlink or retry.
            published = true;
            outcome = {
              status: 'commit_uncertain', revision: next.revision, sha256: next.sha256,
              cause: { publishError, observedDigest, previousDigest },
            };
          }
        }
      }

      if (published && !outcome) {
        try {
          await directory.syncDirectory();
          const readBack = await directory.readBack('journal.snapshot');
          if (!readBack || codec.sha256(readBack) !== next.sha256) {
            throw new Error('Published journal read-back does not match committed digest');
          }
          await lock.assertCurrentIdentity();
          outcome = { status: 'committed', revision: next.revision, sha256: next.sha256 };
        } catch (error) {
          outcome = { status: 'commit_uncertain', revision: next.revision, sha256: next.sha256, cause: error };
        }
      }
    }
  } catch (error) {
    primaryError = error;
  } finally {
    if (temp && !published) {
      try { await temp.close(); } catch (error) { cleanupError = error; }
      try { await directory.unlinkTemp(temp); } catch (error) { cleanupError ??= error; }
    }
    try { await lock.release(); } catch (error) { releaseError = error; }
  }

  if (cleanupError) {
    throw new JournalTransactionError('Journal temp cleanup failed', 'TEMP_CLEANUP_FAILED', {
      primaryError: primaryError ?? null, secondaryError: cleanupError,
    });
  }
  if (releaseError) {
    if (published) {
      return {
        status: 'commit_uncertain', revision: next.revision, sha256: next.sha256,
        cause: { publicationOutcome: outcome, lockReleaseError: releaseError },
      };
    }
    throw new JournalTransactionError(
      primaryError ? 'Journal transaction and lock release both failed' : 'Journal lock release failed',
      primaryError ? 'TRANSACTION_AND_LOCK_RELEASE_FAILED' : 'LOCK_RELEASE_FAILED',
      { primaryError: primaryError ?? null, secondaryError: releaseError },
    );
  }
  if (primaryError) throw primaryError;
  if (!outcome) throw new Error('Journal transaction completed without an outcome');
  return outcome;
}
