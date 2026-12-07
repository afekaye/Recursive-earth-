# Cycle 213 — Backup No-Overwrite Publication and Platform Compatibility Audit

**Status:** Accepted read-only compatibility and durability audit; no backup operation or code change.
**Cycle:** 213
**Current-main baseline:** `b26e12c1ec15377759ac540bac60be9c15c77473`
**PR #37:** `safety/preserve-all-backups-no-auto-pruning`, head `30cf28527afc5c7db99e9dba1b5a0ad6fdf8c40e`; open, Draft, unmerged.
**Current-main backup manager:** blob `9d104e748da7a49322f725c874537427a22600b8`
**PR #37 backup manager:** blob `f901545fae710c4b3a761c655ea7de5a4392bdc9`
**PR #37 test file:** `tests/backupRetentionPreservation.test.ts`, blob `520649650120b5abeb462db264feec4114bd770b`
**PR #37 package manifest:** blob `c07aefc683ba9dc99f7723890f94b6177a13405e`
**CI evidence:** workflow run `47795891816`, job `typecheck-and-build`, completed successfully.
**Mode:** Static diff/source review and CI-result inspection only. No tests were run locally; no backup was created, restored, deleted or pruned.

## 1. Executive result

PR #37 addresses the primary preservation defect by removing automatic backup pruning and replacing overwrite-capable publication with exclusive same-directory hard-link publication. The implementation is directionally correct and fails closed if hard-link publication fails; it does not fall back to overwrite-capable rename.

However, **PR #37 is not ready to merge**. Three important gates remain:
1. `atomicCreateFile()` swallows every directory-fsync error, including genuine I/O and storage errors. This creates new finding **RE-356**.
2. Hard-link and directory-fsync behaviour has not been tested on Android/Termux, Windows, or network filesystems.
3. Non-destructive capacity monitoring/pause-new-backup is absent, and archive/manifest publication is not one atomic pair.

The PR remains Draft/open/unmerged. No code change or backup operation was made.

## 2. What PR #37 gets right

The reviewed `atomicCreateFile()` at `server/backupManager.ts:105–171`:
- creates a unique temporary file in the target directory with exclusive `wx` and mode `0600`;
- loops until all bytes are written;
- fsyncs and closes the temporary file before publication;
- calls `fs.linkSync(tmpPath, targetPath)`, which creates the final name only if absent; an existing path returns `EEXIST` and is not overwritten;
- does not use a rename fallback that could replace an existing target;
- cleans up only its own unpublished temporary file;
- uses 128-bit random suffixes for backup IDs;
- removes the automatic `pruneBackups()` call and the former 50-manual/80-pre-operation deletion thresholds.

The test file verifies 51 manual and 81 pre-operation backup pairs remain listed and byte-preserved, an existing path is not overwritten, and a successful publication leaves no temporary-file residue.

The workflow run inspected reports one completed `typecheck-and-build` job with conclusion `success`. This is CI evidence for that run, not cross-platform filesystem validation.

## 3. New finding RE-356 — directory-fsync errors are silently treated as success

- **Evidence:** `atomicCreateFile()` calls `fs.openSync(dir, 'r')` and `fs.fsyncSync(dirFd)` at `server/backupManager.ts:140–146`; its catch at lines 147–149 suppresses every error with the comment that directory fsync may be unsupported.
- **Root cause:** unsupported-operation errors are not distinguished from genuine `EIO`, `ENOSPC`, permission, descriptor or unknown I/O failures.
- **Impact:** the helper returns success even when the directory entry's durability has not been established. A sudden power loss or filesystem failure could lose the published name despite the file contents having been fsynced. This repeats the durability weakness already identified in the earlier strict durable-write protocol design.
- **Required remedy:** classify only explicitly verified unsupported-operation codes for a known platform/filesystem adapter. Propagate `EIO`, `ENOSPC`, permission and unknown errors. Return an explicit durability result such as `durable`, `platform_degraded` or `failed_uncertain`. Critical pre-operation backups must not be reported as fully durable when directory durability is unknown.
- **Safe alternative until fixed:** keep PR #37 Draft and do not merge. Treat the new helper as not yet proven durable on unsupported/unknown filesystems.
- **Acceptance criteria:** inject unsupported-operation, `EIO`, `ENOSPC`, permission and unknown directory-fsync errors; only documented platform exceptions may produce a degraded result; genuine I/O failures must not report success; existing targets remain byte-identical; restart checks verify the final name and content hash; critical backup-required operations fail closed on uncertain durability.
- **Approval:** any code modification or merge remains Owner-approval gated.

## 4. Platform compatibility matrix

| Environment / filesystem | Hard-link and directory-sync expectation | Current evidence |
|---|---|---|
| Linux local ext4 in a normal app-owned directory | Hard links are commonly supported; directory fsync is generally available, but must be tested on the actual mount | Not tested by PR #37 CI |
| Android/Termux private app storage | Depends on the app-private backing filesystem and mount; do not infer from Android version alone | Not tested |
| Android shared/emulated storage (for example shared user-visible storage) | FUSE/emulation layers may reject or alter hard-link semantics | Not tested; must fail closed if unsupported |
| Windows local NTFS | Hard links are generally available on NTFS; directory-handle fsync semantics and Node runtime behaviour still need direct verification | Not tested |
| FAT/exFAT/removable media | Hard-link support may be absent; expected to fail closed | Not tested |
| NFS/SMB/network filesystem | Server, mount options, cache and metadata durability semantics vary; atomicity cannot be assumed | Not tested |
| Container/overlay filesystem | Hard-link and directory-fsync support depends on overlay/storage driver | Not tested |

The implementation's fail-closed hard-link behaviour is preferable to an unsafe overwrite fallback. But a failed hard link means backup creation may be unavailable on that storage. The product must surface the exact platform error and must not claim backup success.

**Required platform test plan:** execute the isolated no-overwrite, collision, fsync and restart tests on each explicitly supported OS/filesystem and on the actual intended production storage path. Unsupported filesystems must be listed as unsupported or use a separately approved, independently verified publication adapter.

## 5. Remaining backup-pair and recovery gaps

### 5.1 Archive and manifest are published separately

`createBackupBundle()` writes the archive first with `atomicCreateFile()`, then publishes the manifest with a second call. If the archive succeeds and manifest publication fails, the archive remains as an orphan. This is non-destructive, but `listBackupManifests()` only discovers manifest-backed entries, so the archive may be invisible to normal Owner listing and restore selection.

**Remedy:** a non-destructive integrity/recovery coordinator must inventory archives, manifests, temporary links and interrupted pair publication. It must classify orphan archives and malformed manifests; it must never delete or overwrite them automatically. Revalidates RE-329/331.

### 5.2 Temporary-link cleanup

After the final hard link is created, failure to unlink the temporary name is swallowed and the target remains. This preserves data, but leaves an extra hard link that consumes space and must be visible to reconciliation. The successful-path test does not exercise cleanup failure.

**Remedy:** expose cleanup-degraded status and inventory the temporary alias. Never remove an ambiguous artifact unless its relationship to the committed target is proven and cleanup is explicitly authorized.

### 5.3 Capacity management

PR #37 removes deletion but does not implement storage monitoring, growth forecasting or pause-new-backup. Without a non-destructive capacity guard, backup storage can fill the filesystem and prevent future pre-operation backups or ordinary state writes. This is already within RE-261's documented remedy and is revalidated, not assigned a duplicate issue ID.

**Remedy:** Owner-configurable capacity thresholds; current usage and growth forecast; warning before the critical reserve; pause new non-critical backup creation before exhaustion; fail closed when a required pre-operation backup cannot be safely created; offer Owner-approved storage expansion. Never prune, overwrite, compress-over existing, or delete historical backup files.

## 6. Required merge gates for PR #37

1. Owner review and approval of the exact PR diff.
2. Resolve RE-356 by distinguishing unsupported directory fsync from real I/O failure and returning explicit durability status.
3. Test hard-link publication and directory durability on Android/Termux private storage and intended shared-storage path, Windows NTFS, and any supported network/container filesystems.
4. Add failure-injection tests for file fsync, link creation, directory fsync, temporary unlink, archive-success/manifest-failure, ENOSPC and restart after publication.
5. Add non-destructive capacity monitor and pause-new-backup design/implementation, or explicitly approve a staged plan that blocks backup creation before storage exhaustion.
6. Add orphan archive/manifest/temp inventory to the backup integrity coordinator; no automatic deletion.
7. Re-run full CI and inspect the exact PR head after all changes.

**Do not merge PR #37 as-is.** Its no-pruning and no-overwrite direction is valuable, but the above gates are unresolved.

## 7. Resolution register and next action

| ID | Status | Next action |
|---|---|---|
| RE-261 | Open; current-main pruning remains active; PR #37 is Draft | Owner review plus platform/capacity gates; no backup operation |
| RE-329/331 | Revalidated; orphan archives and manifest visibility remain unresolved | Non-destructive archive/manifest/temp inventory and Owner visibility |
| RE-160 / earlier strict durable-write protocol | Revalidated by the swallowed directory-fsync error | Explicit durability result and failure-injection verification |
| RE-356 | New; open | Fix directory-fsync error classification before PR #37 can merge |
| Platform compatibility | Unverified | Test exact intended filesystems; fail closed where support is not proven |
| Capacity guard | Open under RE-261 | Design non-destructive usage forecast and pause-new-backup behaviour |

**Cycle acceptance:** the PR diff, atomic-create algorithm, backup-pair publication sequence, tests, CI evidence and platform limitations have been reviewed. RE-356 has root cause, evidence, impact, remedy, safe alternative, approval blocker and measurable acceptance criteria. The no-pruning patch remains unmerged and no backup was created or deleted.

**Next task — Cycle 214:** read-only design of a non-destructive backup-capacity monitor and archive/manifest/temp reconciler, including exact pause thresholds, required-backup fail-closed behaviour and Owner-visible status. Do not implement, create, delete or restore backups.
