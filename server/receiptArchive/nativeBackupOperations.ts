import crypto from 'node:crypto';
import type {
  NativeReceiptDirectoryCapability,
  NativeReceiptFileCapability,
} from './nativeCapability.ts';

export class NativeBackupCommitUncertainError extends Error {
  readonly code = 'NATIVE_BACKUP_COMMIT_UNCERTAIN';

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'NativeBackupCommitUncertainError';
  }
}

function readBounded(file: NativeReceiptFileCapability, maxBytes: number): Buffer {
  const chunks: Buffer[] = [];
  let total = 0;
  const nativeReadCeiling = 16 * 1024 * 1024;
  for (;;) {
    const remainingPlusSentinel = Math.max(1, maxBytes - total + 1);
    const capacity = Math.min(nativeReadCeiling, remainingPlusSentinel);
    const chunk = file.read(capacity);
    if (chunk.length === 0) break;
    total += chunk.length;
    if (total > maxBytes) throw new Error('native_backup_read_exceeds_configured_limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

function writeAll(file: NativeReceiptFileCapability, bytes: Buffer): void {
  let offset = 0;
  while (offset < bytes.length) {
    const written = file.write(bytes.subarray(offset));
    if (!Number.isSafeInteger(written) || written <= 0 || written > bytes.length - offset) {
      throw new Error('native_backup_write_no_progress_or_invalid_length');
    }
    offset += written;
  }
}

/** Create and durably publish one bounded backup artifact using only a retained directory capability. */
export function publishNativeBackupFile(
  directory: NativeReceiptDirectoryCapability,
  destinationName: string,
  bytes: Buffer,
  mode = 0o600,
  noReplace = true,
): void {
  if (!Buffer.isBuffer(bytes) || bytes.length > 128 * 1024 * 1024) {
    throw new Error('native_backup_payload_invalid_or_oversized');
  }
  const stagedName = `.re-backup-stage-${process.pid}-${Date.now()}-${crypto.randomBytes(8).toString('hex')}`;
  let file: NativeReceiptFileCapability | undefined;
  let published = false;
  try {
    file = directory.createExclusive(stagedName, mode);
    writeAll(file, bytes);
    file.sync();
    file.close();
    file = undefined;
    directory.publish(stagedName, destinationName, noReplace);
    published = true;
    directory.sync();
  } catch (error) {
    if (file) {
      try { file.close(); } catch { /* preserve primary failure */ }
    }
    if (!published) {
      // The directory API only offers mutable-name unlink. A same-UID actor
      // could replace stagedName between any identity check and unlink, causing
      // cleanup to delete an unrelated occupant. Preserve the artifact for
      // bounded restart reconciliation until identity-bound cleanup exists.
      throw error;
    }
    throw new NativeBackupCommitUncertainError(
      `Backup artifact ${destinationName} was published but directory durability is uncertain.`,
      { cause: error },
    );
  }
}

/** Read a regular backup artifact from its pinned inode and verify its directory entry remained bound. */
export function readNativeBackupFile(
  directory: NativeReceiptDirectoryCapability,
  name: string,
  maxBytes: number,
): Buffer {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > 128 * 1024 * 1024) {
    throw new Error('native_backup_read_limit_invalid');
  }
  const pinned = directory.openRead(name);
  try {
    const bytes = readBounded(pinned, maxBytes);
    directory.assertEntryIdentity(name, pinned);
    pinned.assertUnchanged();
    return bytes;
  } finally {
    pinned.close();
  }
}

/**
 * Move a pinned corrupt artifact to a separate retained quarantine directory.
 * A successful rename is followed by fsync of both directory capabilities.
 * If either barrier fails, report uncertainty; never copy/unlink as a fallback.
 */
export function quarantineNativeBackupFile(
  sourceDirectory: NativeReceiptDirectoryCapability,
  sourceName: string,
  quarantineDirectory: NativeReceiptDirectoryCapability,
  quarantineName: string,
  maxBytes = 128 * 1024 * 1024,
): Buffer {
  const pinned = sourceDirectory.openRead(sourceName);
  let moved = false;
  let bytes: Buffer;
  try {
    bytes = readBounded(pinned, maxBytes);
    sourceDirectory.assertEntryIdentity(sourceName, pinned);
    pinned.assertUnchanged();
    sourceDirectory.publishFileBetween(sourceName, pinned, quarantineDirectory, quarantineName, true);
    moved = true;
    sourceDirectory.sync();
    quarantineDirectory.sync();
    return bytes;
  } catch (error) {
    if (!moved) {
      // The native rename may have succeeded before a post-rename identity
      // check reported an error. Reconcile by comparing the target entry to
      // the still-pinned inode; never infer success from pathname existence.
      try {
        quarantineDirectory.assertEntryIdentity(quarantineName, pinned);
        moved = true;
      } catch {
        // The destination does not identify the pinned source inode.
      }
    }
    if (moved) {
      throw new NativeBackupCommitUncertainError(
        `Quarantine move ${sourceName} -> ${quarantineName} occurred but directory durability is uncertain.`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    pinned.close();
  }
}
