# Recursive Earth — Filesystem Durability and Atomic Commit Portability Audit

**Cycle:** 86  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source review. No filesystem fault injection or production writes performed.

## 1. Evidence
- `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`: shared exported `atomicWriteFile()` around line 48.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`: imports the same helper and uses it for primary state, .last-good and restore rollback.
- The writer creates a unique temp file in the target directory, opens it with 0600, writes all bytes, fsyncs the file, closes it, renames it over the target, then attempts to fsync the containing directory.

## 2. RE-101 — All directory-fsync errors are swallowed after rename

### Root cause and evidence
After rename, atomicWriteFile() opens the containing directory and calls fs.fsyncSync(dirFd). The entire directory-open/fsync block is wrapped in a catch that ignores every error, with a comment that directory fsync is unsupported on some platforms/containers.

The catch does not distinguish expected unsupported-operation errors from genuine I/O errors such as EIO or storage faults. The helper then returns success.

### Impact
The file contents were fsynced before rename, but durability of the directory entry update is not proven when directory fsync fails. On filesystems/platforms where directory-entry persistence requires a successful directory flush, a sudden power loss or kernel/storage failure could lose the rename despite the helper reporting success. This is the unresolved Cycle 2 durability finding and affects both state and backup writes.

### Solution
Introduce a platform-aware durability adapter with explicit outcomes:
- file_data_synced;
- rename_completed;
- directory_entry_synced;
- directory_fsync_unsupported_with_documented_platform_guarantee;
- durability_uncertain/error.

Only known unsupported errors on a validated platform may map to a documented fallback. Unexpected I/O errors must not be swallowed. Return a typed commit result so callers can distinguish committed, committed-but-durability-degraded and not-committed/uncertain. Do not claim full durability where the platform cannot prove it.

### Alternative
Use a transactional database/storage engine with documented crash-consistency guarantees for authoritative state, retaining atomic file snapshots only for export/backup. This is a larger migration and requires Owner approval.

### Dependencies/security/data
Node version and OS/filesystem support matrix, platform-specific tests, typed persistence result (RE-060/073), storage error classification and monitoring. Keep temp files in the same directory to preserve same-filesystem rename; do not weaken file fsync or 0600 mode.

### Verification
- Inject file fsync failure: commit must fail and preserve previous target.
- Inject rename failure: commit must fail and preserve previous target.
- Inject directory fsync EIO: report durability uncertain/degraded; never silently report full durability.
- Simulate documented unsupported directory fsync on each OS and verify only approved fallback is used.
- Power-loss/crash consistency tests on supported filesystems where feasible.
- Verify same-directory temp rename, no cross-device move, file hash/read-back and recovery.
- Test Linux, Windows and macOS filesystems independently.

**Approval:** persistence/backup source changes and platform support claims require Owner review. No change made.  
**Exact next action:** define the supported OS/filesystem durability matrix and error classification before changing atomicWriteFile.

## 3. Portability observations

- Same-directory temp file and rename avoid routine EXDEV cross-device behavior.
- Directory fsync support and error codes differ by OS/filesystem/container; a single blanket catch is not a portable durability contract.
- The helper is shared by the store and backup manager, which is positive for consistency; keep one implementation rather than duplicating per-layer writers.
- 0600 temp file mode is useful on POSIX but does not by itself establish Windows ACLs or directory permissions (RE-100).
- A three-layer architecture must not interpret a local rename as replicated commit; replication and fencing are separate stages.

## 4. Cycle acceptance and preservation

Read-only source review only. No filesystem writes, fault injection, restore, backup, process restart or OS-specific test performed. No code, data, backup, database, permissions, secrets, canonical roots or protected descendants changed.

RE-101 has root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. The prior Cycle 2 finding remains open, not fixed.

**Next cycle:** Cycle 87 — inspect primary/last-good two-file commit ordering and rollback under failures between the two renames; define a single-file envelope or journal protocol.
