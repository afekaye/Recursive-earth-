# Descriptor-anchored journal transaction boundary

This contract is an implementation layer, not a claim that the native filesystem provider is complete.

## Required capability model

The journal transaction accepts a `PinnedJournalDirectory`, never a pathname. A production provider must:
- open the configured trusted root component-by-component and retain every directory descriptor used to reach the journal root;
- resolve every child with descriptor-relative APIs and beneath/no-symlink constraints;
- keep the lock file descriptor/inode open for the entire critical section and verify the directory entry still names that inode before publication and release;
- stage through exclusive regular-file creation relative to the pinned directory;
- write all bytes, fsync the temp descriptor, verify the staged digest, atomically rename relative to the same pinned directory, fsync the directory descriptor, and read back through that capability;
- reject symlinks, hardlink surprises, special files, path replacement, unsupported kernels/filesystems and platforms without a safe implementation. No pathname fallback is permitted.

## Transaction outcomes

- `committed`: rename, directory fsync, read-back digest, and lock identity validation all completed.
- `conflict`: expected revision did not match under the stable process-shared lock.
- `commit_uncertain`: rename may have committed but directory sync/read-back could not prove the durable outcome. Caller must resolve by idempotency key/read-back, not blindly retry.
- Pre-publication failures are ordinary errors only after temp cleanup and lock release are themselves accounted for.

## Failure-injection acceptance matrix

1. Replace journal directory pathname after root descriptor acquisition: operations remain in the pinned directory or fail closed; never write through the replacement.
2. Replace lock pathname while lock descriptor is held: identity validation fails; no publication occurs.
3. Two independent processes race: exactly one revision wins; the other receives conflict or waits then observes new revision.
4. Crash after temp create, partial write, temp fsync, rename, and directory fsync: recovery selects only a fully validated envelope and reports uncertain publication where required.
5. Inject write/fsync/rename/read-back/cleanup/lock-release failures independently and in pairs.
6. Verify no symlink, hardlink, special-file, ancestor replacement or temp-name collision can redirect reads/writes.
7. Test supported Node/runtime/OS/filesystem matrix. Linux openat2/renameat2 is not a cross-platform claim.

The existing pathname-based development journal is not a production implementation of this boundary. The native dirfd code under the older Agent 2 tests is a prototype and must be moved into a supported build/runtime path, compiled, fuzzed, and integrated before production use.
