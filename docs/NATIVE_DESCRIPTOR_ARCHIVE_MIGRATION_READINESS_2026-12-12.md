# Native descriptor archive migration readiness — 2026-12-12

## Status

Partial implementation checkpoint. PR #199 now contains a native-backed receipt archive slice for append/verify, but it is not yet wired into the legacy `SyntheticReceiptArchive` test model or production callers. No production archive callers are migrated.

## New native-backed append/verify slice (PR #199)

`tests/helpers/nativeReceiptArchive.cjs` adds `NativeReceiptArchive`, which accepts only the opaque Node-API directory capability and never accepts or exposes a filesystem path. It implements bounded manifest reads, streaming segment reads with SHA-256 verification, duplicate transaction-ID detection, lookup, append, backup export, restore, and compaction. Append uses descriptor-relative lock-directory creation and owner-token verification, exclusive staging, a complete-write loop that rejects zero progress, file sync/close, no-replace segment publication, directory sync, atomic manifest replacement, and a final directory sync. Backup and restore use independently supplied opaque source/destination capabilities, verify segment digests while copying, publish segments before the manifest, and preserve the manifest as the commit authority. Compaction streams verified records into bounded new segments, publishes a new manifest last, and deliberately retains old segments rather than performing unqualified garbage collection. Failure hooks now cover staged writes, file sync/close, publication and directory sync across append, backup, restore and compaction. Tests exercise append retry behavior at each segment/manifest boundary; backup write failure and published-orphan behavior; backup-manifest acknowledgement reconciliation; restore segment-sync interruption, retry from verified already-published segments, missing-manifest recovery and restore-manifest acknowledgement reconciliation; and compaction segment-publication, directory-sync and manifest-acknowledgement boundaries. The existing facade is tested with the native backend injected, not merely by calling a separate helper: verify, lookup, append, compact, capability-only backup and restore are exercised through `SyntheticReceiptArchive`. `tests/native/native_receipt_archive_test.cjs` additionally covers replay, identity conflict, manifest generations, concurrent append through two independent capabilities, reopen/persistence, backup export, restore, compaction, ambiguous publication retry, and digest-tamper rejection. The native workflow invokes both the CJS acceptance test and the TypeScript facade integration suite.

The native backend is injectable into the existing `SyntheticReceiptArchive` facade in `tests/durableReceiptArchive.test.ts`. With it supplied, verify, lookup, append and compaction delegate to opaque native capabilities, while new capability-accepting backup/restore entry points delegate to native export/restore. The native workflow runs the existing TypeScript archive test file with `NATIVE_DIRFD_ADDON` set, including a native-facade integration test. The legacy path backend and `.path`-based pinned wrappers remain present as a parity oracle; they are not used by the native-injected facade. This facade integration and the expanded native archive fault/recovery test matrix passed current-head CI. The current native slice bounds in-memory duplicate verification at 250,000 receipts and fails closed above that ceiling; this is intentionally temporary and is not parity with the legacy archive's bounded external-sort validation. Descriptor-backed external sort runs are required before large-archive acceptance. Restore retries cover verified published segments and manifest-ack ambiguity, but interrupted temporary staging files still fail closed pending a qualified recovery/cleanup procedure. The new hooks inject failures at archive-operation boundaries in the Node adapter; they do not replace the separate C syscall fault harness or prove every filesystem crash/power-loss scenario. Stale-lock recovery policy, safe orphan cleanup, full external-sort parity, and parity with all existing synthetic archive behaviors remain outstanding.

## Current synthetic archive boundary

The archive protocol is modeled in `tests/durableReceiptArchive.test.ts`, not imported by production code. The current capability-named backup entry points are not descriptor-backed end to end:

- `exportBackupPinned(destination)` checks capability identity, then calls `exportBackup(destination.path)`.
- `restoreBackupPinned(source)` checks capability identity, then calls `restoreBackup(source.path)`.
- `append`, `verify`, `lookup`, `compact`, `exportBackup`, and `restoreBackup` still compose path-based `open`, `rename`, `rm`, `readdir`, `lstat`, and `path.join` operations.

Therefore the pinned wrappers do not yet close the parent-directory substitution race for the archive protocol.

## Native descriptor API available in the isolated branch

The Linux C capability core now provides trusted-root traversal, child-directory open, mkdir, regular-file open/create, bounded read/write calls, file sync, atomic rename publication, unlink, directory removal, enumeration, directory sync, and explicit close/destroy lifecycle.

The Node-API layer now exposes asynchronous operations for:
- trusted-root open and child-directory open;
- mkdir, exclusive file create, regular-file open;
- file read/write/sync/close;
- publish, unlink, rmdir, list, directory sync/close.

Async requests retain a strong reference to their owning JS capability wrapper until completion. Worker tests cover successful asynchronous operations and forced Worker termination while multiple native async writes are queued/running. This verifies clean Worker teardown for the exercised scenario; broader environment teardown and stress qualification remain part of archive acceptance.

The adapter is Linux-only at present. It requires `openat2` and `renameat2`, maps blocked/unsupported primitives to fail-closed errors, and intentionally has no pathname fallback.

## Operation-by-operation migration contract

| Archive operation | Required descriptor sequence | Acceptance evidence still required |
|---|---|---|
| Open archive root | `openTrustedAsync` once; retain opaque capability | Ancestor substitution, symlink, ownership/mode and unsupported-syscall tests |
| Read manifest | `openReadAsync` → repeated `readAsync` → `closeAsync`; parse only bytes from that handle | EIO/ENOSPC, short reads, close failure, bounded manifest size |
| Read/verify segments | Open each basename relative to pinned root; stream to EOF while hashing; close | Digest mismatch, truncation, replacement races, allocation failure |
| Append segment | `createExclusiveAsync` temp → write-all loop over `writeAsync` → `syncAsync` → `closeAsync` → `publishAsync` → parent `syncAsync` | Every interruption boundary, zero progress, ambiguous publication and directory-fsync failure |
| Publish manifest | Same staged-file sequence; manifest publication last | Lost acknowledgement after rename; reread/reconcile via the same pinned capability |
| Backup export | Independently pin source and destination roots; stream verified source segments to exclusive destination temps; hash, sync, close, no-replace publish, sync destination; publish manifest last | Source generation consistency, destination collision, partial copy, post-rename ambiguity and cleanup |
| Backup restore | Independently pin source and target; verify source manifest and segments through source capability; copy into target temps; sync/close/publish/sync segments; publish target manifest last | Retry after every interruption, stale generation, collision, missing-manifest recovery and digest reconciliation |
| Compaction | Read committed segments through one pinned root; stream into exclusive compact temps; sync/close/publish outputs; sync directory; publish manifest; sync again | Partial output cleanup, second-segment failure, manifest publication ambiguity, concurrent writers |
| Delete/cleanup | Verify authoritative manifest first; unlink only unreferenced regular files; rmdir only known empty staging/lock directories; sync parent | ENOENT/EIO/ENOSPC, non-empty directory, symlink, concurrent mutation and retry behavior |
| Writer fence | `mkdirAsync` lock directory relative to pinned root; write/sync owner token inside; release only after ownership verification via `rmdirAsync` | Cross-process serialization, stale/abandoned lock policy, token mismatch and crash recovery |
| Reconciliation | Enumerate through `listAsync`; reopen candidate names through the same capability; verify identity/digest/manifest authority | Ambiguous rename/fsync/close outcomes must never be reported as committed without verified authoritative state |

## Important semantic constraints

1. A short native write is not a complete write. Archive writers must loop on the returned byte count and fail on zero progress.
2. A successful rename followed by failed directory sync is an uncertain durability outcome. Do not blindly republish or delete; reconcile by reading the authoritative manifest and referenced files through the pinned capability.
3. Backup source and destination must be separately pinned. A source capability does not authorize destination paths, and vice versa.
4. Manifest publication is the commit point for segment sets. Orphan segments are not authoritative and may be reclaimed only after verifying they are not referenced by the current manifest.
5. Enumeration is not a snapshot transaction. Writer serialization and post-enumeration identity/digest checks are still required.
6. `mkdir` can create a directory before a later validation/open step reports an error. Callers must reconcile the directory's existence and owner state rather than assume an error means no side effect.
7. The current API exposes basename-only operations. No caller may concatenate a capability's display path and pass it to filesystem APIs as a substitute for descriptor-relative operations.
8. `rmdir` is non-recursive and must fail on non-empty directories. Cleanup must enumerate and validate contents before removal.

## Gates before archive migration

- [x] Deterministic syscall fault suite for read/write/fsync/rename/unlink/enumeration and partial capability initialization, including file and directory fsync EINTR retry plus EIO/ENOSPC propagation.
- [x] Concurrent enumeration/mutation stress and close-vs-active-operation lifecycle test.
- [x] Async Node binding for all archive-facing file and directory operations.
- [x] Node Worker success lifecycle tests.
- [x] Worker termination while native async work is queued/running; the Node test terminates a Worker with multiple writes queued and verifies clean process exit.
- [x] Native descriptor writer-lock primitive serializes two independent OS processes, verifies token ownership, and removes the lock directory through descriptor-relative operations.
- [x] Add native descriptor writer-lock integration to the new native append slice; concurrent append through two independent capabilities is covered by the new native archive test.
- [x] Wire the native helper into the existing `SyntheticReceiptArchive` facade as an injectable opaque backend; run the existing archive suite plus native-facade integration test in native CI.
- [ ] Remove the legacy `.path`-delegating pinned wrappers after parity tests and migration gates establish a safe replacement.
- [x] Explicit mkdir-after-side-effect failure reconciliation: mkdirat ENOSPC, post-mkdir openat2 EIO/ENOSYS, and rollback of the empty directory are fault-injected.
- [ ] Replace the temporary 250,000-receipt in-memory duplicate check with bounded descriptor-backed external sort runs.
- [ ] Full end-to-end migration of the existing synthetic archive to native capabilities; remove `.path` delegation and path-based filesystem operations from migrated archive methods.
- [x] Adapter-level failure injection across append, backup, restore and compaction staging/publication/sync boundaries, with retry/reconciliation assertions.
- [ ] Extend syscall-level native fault injection through the complete archive operation schedule and qualify crash/power-loss recovery at each commit boundary.
- [ ] Recovery/cleanup of interrupted temporary staging files, stale-lock recovery policy, and safe orphan cleanup.
- [ ] Independent review of recovery rules and ambiguous commit outcomes.

The new append/verify slice is a draft migration step. Backup/restore, compaction, cleanup, recovery and full parity gates remain before considering the synthetic archive migration complete. Production integration remains a later, separately reviewed decision.

## Safety boundary

No production store, backup manager, Supabase/SQL/Auth, canonical roots, historical backups, or `re_descendants` changes. No merge or deployment.
