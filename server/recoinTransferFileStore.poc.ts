import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWriteFile, fsyncDirectoryEntry } from './backupManager.ts';
import {
  verifyRecoinTransferSnapshot,
  type RecoinTransferCommitResult,
  type RecoinTransferSnapshot,
} from './recoinTransferProtocol.poc';

/**
 * Isolated file-backed CAS adapter for the RECOIN transfer POC.
 *
 * This is not wired into RecursiveEarthStore. It requires a private local
 * directory on a filesystem that supports file fsync, atomic same-directory
 * rename, and directory fsync. A leftover lock after process death is not
 * automatically removed: callers must fail closed until an operator verifies
 * that the lock owner is gone and performs explicit recovery.
 *
 * The lock serializes cooperating processes. The persisted revision is the
 * compare-and-swap guard. atomicWriteFile provides the existing file+directory
 * durability behavior; read-back validates exact bytes and the snapshot.
 */
export function createRecoinTransferFileCommitAdapter(
  statePath: string
): (
  candidate: RecoinTransferSnapshot,
  expectedRevision: number
) => Promise<RecoinTransferCommitResult> {
  const resolvedStatePath = path.resolve(statePath);
  const directory = path.dirname(resolvedStatePath);
  const lockPath = `${resolvedStatePath}.lock`;

  return async (candidate, expectedRevision) => {
    let lockFd: number | null = null;
    let ownsLock = false;
    let commitStarted = false;
    let outcome: RecoinTransferCommitResult = 'failed';
    let cleanupFailed = false;

    try {
      const directoryStat = fs.lstatSync(directory);
      if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
        throw new Error('CAS state directory must be a real directory.');
      }
      const targetStat = fs.lstatSync(resolvedStatePath);
      if (!targetStat.isFile() || targetStat.isSymbolicLink()) {
        throw new Error('CAS state target must be a regular non-symlink file.');
      }

      // wx is an atomic create-if-absent lock across cooperating processes.
      lockFd = fs.openSync(lockPath, 'wx', 0o600);
      ownsLock = true;
      fs.writeFileSync(lockFd, JSON.stringify({ pid: process.pid, token: randomUUID() }), 'utf8');
      fs.fsyncSync(lockFd);
      fs.closeSync(lockFd);
      lockFd = null;
      fsyncDirectoryEntry(directory);

      const currentRaw = fs.readFileSync(resolvedStatePath, 'utf8');
      const current = JSON.parse(currentRaw) as RecoinTransferSnapshot;
      const currentValidation = verifyRecoinTransferSnapshot(current);
      const candidateValidation = verifyRecoinTransferSnapshot(candidate);

      if (!currentValidation.ok || !candidateValidation.ok) {
        outcome = 'failed';
      } else if (
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 0 ||
        current.revision !== expectedRevision ||
        candidate.revision !== expectedRevision + 1
      ) {
        outcome = 'conflict';
      } else {
        const serializedCandidate = JSON.stringify(candidate, null, 2);
        commitStarted = true;
        atomicWriteFile(resolvedStatePath, serializedCandidate);

        // Do not acknowledge a commit until exact-byte read-back and the
        // complete snapshot validator both confirm the newly published file.
        const readBack = fs.readFileSync(resolvedStatePath, 'utf8');
        if (readBack !== serializedCandidate) {
          outcome = 'ambiguous';
        } else {
          const verified = JSON.parse(readBack) as RecoinTransferSnapshot;
          const readBackValidation = verifyRecoinTransferSnapshot(verified);
          outcome =
            readBackValidation.ok && verified.revision === candidate.revision
              ? 'committed'
              : 'ambiguous';
        }
      }
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error
          ? String((error as NodeJS.ErrnoException).code)
          : '';
      outcome = !ownsLock && code === 'EEXIST' ? 'conflict' : commitStarted ? 'ambiguous' : 'failed';
    } finally {
      if (lockFd !== null) {
        try {
          fs.closeSync(lockFd);
        } catch {
          cleanupFailed = true;
        }
      }
      if (ownsLock) {
        try {
          fs.unlinkSync(lockPath);
          fsyncDirectoryEntry(directory);
        } catch {
          cleanupFailed = true;
        }
      }
    }

    // A failed lock cleanup can leave a stale lock visible after restart.
    // Fence the caller until it reloads and verifies durable state.
    return cleanupFailed ? 'ambiguous' : outcome;
  };
}
