import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  verifyRecoinTransferSnapshot,
  type RecoinTransferCommitResult,
  type RecoinTransferSnapshot,
} from './recoinTransferProtocol.poc';

function fsyncDirectoryEntryStrict(directory: string): void {
  const directoryFd = fs.openSync(directory, 'r');
  try {
    // Unsupported directory fsync is a hard failure for this POC; never
    // silently downgrade the commit durability contract.
    fs.fsyncSync(directoryFd);
  } finally {
    fs.closeSync(directoryFd);
  }
}

function atomicWriteFileStrict(targetPath: string, content: string, syncDirectory: (directory: string) => void): void {
  const directory = path.dirname(targetPath);
  const temporaryPath = path.join(directory, `.${path.basename(targetPath)}.tmp.${process.pid}.${randomUUID()}`);
  let fileFd: number | null = null;
  let renamed = false;
  try {
    fileFd = fs.openSync(temporaryPath, 'wx', 0o600);
    const buffer = Buffer.from(content, 'utf8');
    let offset = 0;
    while (offset < buffer.length) {
      offset += fs.writeSync(fileFd, buffer, offset, buffer.length - offset);
    }
    fs.fsyncSync(fileFd);
    fs.closeSync(fileFd);
    fileFd = null;

    fs.renameSync(temporaryPath, targetPath);
    renamed = true;
    syncDirectory(directory);
  } catch (error) {
    if (fileFd !== null) {
      try {
        fs.closeSync(fileFd);
      } catch {
        // Preserve the original write error.
      }
    }
    // Once rename succeeds, preserve the published target even if directory
    // fsync fails; the caller must treat that outcome as ambiguous.
    if (!renamed) {
      try {
        if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
      } catch {
        // Preserve the original write error.
      }
    }
    throw error;
  }
}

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
 * compare-and-swap guard. The local strict writer fsyncs file and directory entries;
 * read-back validates exact bytes and the snapshot.
 */
export interface RecoinTransferFileCommitAdapterOptions {
  /** Test seam for deterministic filesystem-failure injection. */
  syncDirectory?: (directory: string) => void;
}

export function createRecoinTransferFileCommitAdapter(
  statePath: string,
  options: RecoinTransferFileCommitAdapterOptions = {}
): (
  candidate: RecoinTransferSnapshot,
  expectedRevision: number
) => Promise<RecoinTransferCommitResult> {
  const resolvedStatePath = path.resolve(statePath);
  const directory = path.dirname(resolvedStatePath);
  const lockPath = `${resolvedStatePath}.lock`;
  const syncDirectory = options.syncDirectory ?? fsyncDirectoryEntryStrict;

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
      syncDirectory(directory);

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
        atomicWriteFileStrict(resolvedStatePath, serializedCandidate, syncDirectory);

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
          fsyncDirectoryEntryStrict(directory);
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
