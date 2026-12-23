import type { NativeReceiptDirectoryCapability, NativeReceiptEntryMetadata } from './nativeCapability.ts';

export type NativePinnedTreeRemovalOutcome = 'removed' | 'absent';

function removeDirectoryContentsPostOrder(directory: NativeReceiptDirectoryCapability): void {
  directory.assertPrivate();
  directory.lockExclusive();
  try {
    for (const entry of directory.listEntries()) {
      if (entry.type === 'file') {
        const pinned = directory.openReadArchive(entry.name, entry);
        try {
          const outcome = directory.unlinkPinned(entry.name, pinned);
          if (outcome !== 'removed' && outcome !== 'absent') {
            throw new Error(`Pinned file cleanup ${outcome}: ${entry.name}`);
          }
        } finally {
          pinned.close();
        }
      } else if (entry.type === 'directory') {
        const child = directory.openChildArchive(entry.name, entry);
        try {
          removeDirectoryContentsPostOrder(child);
          const outcome = directory.rmdirPinned(entry.name, child);
          if (outcome !== 'removed' && outcome !== 'absent') {
            throw new Error(`Pinned directory cleanup ${outcome}: ${entry.name}`);
          }
        } finally {
          child.close();
        }
      } else {
        throw new Error(`Refusing recursive cleanup of unexpected ${entry.type} entry: ${entry.name}`);
      }
    }
    directory.sync();
  } finally {
    directory.unlock();
  }
}

/**
 * Descriptor-relative, post-order removal of one child directory.
 * The caller supplies a private retained parent capability. No pathname
 * recursion or symlink following is used. Same-UID hostile namespace mutation
 * remains outside the protection of cooperative flock; the namespace must be
 * service-private and its writers must honor the lock.
 *
 * A stale or uncertain native outcome is never converted to success merely
 * because the original basename is absent: the native tombstone may still
 * contain the displaced object. Throwing preserves the caller's durable stage
 * record for later reconciliation.
 */
export function removePinnedDirectoryTree(
  parent: NativeReceiptDirectoryCapability,
  name: string,
  expected?: NativeReceiptEntryMetadata,
): NativePinnedTreeRemovalOutcome {
  parent.assertPrivate();
  parent.lockExclusive();
  let child: NativeReceiptDirectoryCapability | undefined;
  try {
    const metadata = expected ?? parent.listEntries().find((entry) => entry.name === name);
    if (!metadata) {
      parent.sync();
      return 'absent';
    }
    if (metadata.name !== name || metadata.type !== 'directory') {
      throw new Error('Pinned tree cleanup target metadata mismatch.');
    }
    child = parent.openChildArchive(name, metadata);
    removeDirectoryContentsPostOrder(child);
    const outcome = parent.rmdirPinned(name, child);
    if (outcome === 'removed') {
      parent.sync();
      return 'removed';
    }
    if (outcome === 'absent') return 'absent';
    throw new Error(`Pinned root directory cleanup ${outcome}: ${name}`);
  } finally {
    try { child?.close(); } finally { parent.unlock(); }
  }
}
