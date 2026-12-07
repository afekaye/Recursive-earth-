# Recursive Earth — Atomic Persistence, Last-Good Recovery and Rollback Audit

**Cycle:** 108  
**Main baseline:** `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Status:** Read-only audit of current main and unmerged candidate branches. No state file, backup, quarantine, database or production recovery operation was executed.

## 1. Current-main controls verified

- `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`:
  - `atomicWriteFile` writes a unique temp file with mode 0600, loops until all bytes are written, fsyncs the file, closes it, atomically renames it, and best-effort fsyncs the containing directory.
  - Quarantine records the raw file SHA-256 and uses rename, with copy-then-unlink fallback.
  - `recoverStateFromBackups` checks structurally valid `.last-good` first, then verified backup archives in newest-first order.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`:
  - Startup prefers a valid primary state. An invalid primary is quarantined before recovery is attempted.
  - If no valid recovery source exists, persistence is blocked and an in-memory emergency fallback is returned without writing it over the damaged file.
  - Current-main encrypted restore writes only the validated candidate to primary with `skipLastGood: true, allowRestoreCommit: true`, independently checks hash, structure and record counts, then promotes verified bytes to `.last-good`.
  - Current-main restore rollback does **not** call `persistToDisk`. It restores the exact pre-restore primary and `.last-good` bytes independently, reads them back and verifies their SHA-256 values. If either rollback fails, it fails closed by enabling corruption write protection.
- `tests/ws1_ws2_hardening.test.ts` in PR #34 adds a regression test that injects failure after the explicitly permitted candidate write while corruption writes are blocked.
- GitHub Actions run **47655917745** (run #554) on PR #34 head `a7dd09dfeca1713c085ea87e15ad017cd032687f` completed successfully:
  - Persistence and authorization tests — `bun run test`: success.
  - Production build — `bun run build`: success.
  - Canonical application/server TypeScript validation — `bun run lint`: success.
  - Server/test TypeScript validation — `bun run typecheck:server`: success.
  - This is a CI result on the test branch, not a local run. PR #34 remains open and unmerged.

## 2. RE-161 — Failed quarantine can fall through to a write that replaces the unquarantined corrupt primary

**Status:** Identified in current-main source; investigated; remediation designed; not fixed.

### Root cause and evidence

In `loadFromDisk`, when the primary exists but fails parsing/structural validation, `quarantineCorruptFile` is attempted. If that call throws, the catch only sets `lastPersistError`; it does not set `persistenceBlockedOnCorruption` or stop recovery. The code then tries `.last-good`/backup recovery. If a valid recovery source is found, it calls `persistToDisk(recState)`.

`persistToDisk` blocks writes only when `persistenceBlockedOnCorruption` is true. Because the quarantine-failure branch does not set that flag, a successful recovery write can overwrite the original corrupt primary even though its raw bytes were never safely quarantined.

### Impact

The corrupt primary may be lost as forensic/recovery evidence when quarantine fails for a transient or permission-related reason. This conflicts with the code's own preservation rule that corrupt primary data must be quarantined before replacement. It is conditional on quarantine failure plus a valid recovery source; no live file was accessed or overwritten.

### Solution

Track quarantine success explicitly. If a primary exists and quarantine fails:
1. Set `persistenceBlockedOnCorruption = true` before any recovery write.
2. Preserve the original primary bytes and SHA-256; do not call `persistToDisk` on the recovered candidate.
3. If a valid `.last-good`/backup is available, expose it only as read-only in-memory recovery pending Owner review, or fail closed if read-only service cannot be guaranteed.
4. Resume writes only after the original corrupt file has been copied to a quarantine destination, read back, hash-verified, and its metadata safely written.
5. Preserve the `.last-good` and all backup archives unchanged.

### Alternative

If quarantine cannot be completed, stop startup with an explicit recovery-blocked state and require a manual Owner-controlled offline recovery procedure. Do not attempt automatic overwrite.

### Dependencies/security/data implications

Requires an explicit startup recovery state machine, verified quarantine copy, durable metadata and read-only mode behavior. No data may be deleted or pruned. Do not substitute an empty initial state or write a recovered candidate over the unquarantined primary.

### Verification

Inject rename failure, fallback-copy failure, metadata-write failure, permission denial and disk-full conditions while providing a valid `.last-good`. Assert original primary bytes and SHA remain unchanged, `.last-good` and backups remain unchanged, persistence is blocked, and no candidate is committed. Then verify successful quarantine-copy/read-back permits a separately authorized recovery commit.

**Approval:** persistence/startup recovery code changes require Owner approval.  
**Exact next action:** prepare a minimal fail-closed patch proposal and isolated filesystem failure-injection tests.

## 3. RE-162 — Failed restore audit events are not guaranteed durable locally after exact-byte rollback

**Status:** Identified; investigated; remediation designed; not fixed.

### Root cause and evidence

`confirmEncryptedBackupRestore` captures exact primary and `.last-good` bytes before recording `BACKUP_RESTORE_APPROVED`. On failure, it restores those original bytes, places `BACKUP_RESTORE_FAILED` into the in-memory `previousState`, and invokes `syncAuditLogToSupabase(failAudit)` asynchronously. It does not persist the failure event to a separate local append-only journal after restoring the exact state bytes. `syncAuditLogToSupabase` returns false when no Supabase client/schema is ready and the call is not awaited.

Consequently, after a failed restore, the in-memory audit log may contain approval/failure events that are absent from the restored local primary and `.last-good`. If the process restarts before a later normal persistence, those events can disappear. The Supabase call is not a guaranteed local audit substitute.

### Impact

A failed high-impact restore attempt may not remain in the local durable audit trail, especially when persistence is blocked or cloud schema is unavailable. This is an audit-evidence durability gap; it does not invalidate the exact-byte rollback itself.

### Solution

Write restore-attempt, approval, failure and rollback-verification events to a separate append-only local recovery journal that is not overwritten by restoring the application state file. Include event ID, actor, backup ID, stage ID, previous/candidate hashes, outcome, rollback verification results and timestamps. Fsync each journal record and verify its chain/checksum. Merge the journal into the main audit history only after normal state persistence is safe; retain the original journal.

### Alternative

Write a dedicated restore-operation manifest in the backup/recovery directory before changing primary state, then append a verified outcome after rollback/commit. It must remain independent of the application-state writer and be preserved on all failure paths.

### Dependencies/security/data implications

Requires a separate journal format, access restrictions, append-only semantics, retention policy and recovery reconciliation. Do not rely on Supabase availability for local audit durability. Do not modify existing audit history or backup files.

### Verification

Run restore failure scenarios with Supabase unavailable, schema not ready, primary write failure, last-good promotion failure and rollback failure. Restart immediately after each failure and assert the approval/failure event and exact byte hashes remain available locally and are linked to the correct operation.

**Approval:** audit-journal and restore workflow changes require Owner review.  
**Exact next action:** design a minimal append-only restore-attempt journal and crash-recovery reconciliation rules.

## 4. RE-163 — Unmerged recovery branches contain an unsafe legacy rollback pattern

**Status:** Confirmed in unmerged branch snapshots; current main does not contain this rollback pattern.

### Root cause and evidence

The following unmerged branch snapshots contain:
`this.persistToDisk(previousState, { skipLastGood: true })`
inside the restore catch when `primaryFileMutated` is true:
- `repair/offline-storage-failure-semantics-2026-12-05`, `server/store.ts` blob `6ed4f395abcc73e201f010d187a188dffc012b87`;
- `repair/canonical-typescript-project-scope-2026-12-05`, same blob;
- `repair/offline-storage-failure-semantics-v2-2026-12-05`, blob `b212f59acecdf705ec346ec4090e00b868d00c89`;
- `repair/atomic-lifecycle-monotonicity`, blob `ac715c8aba7aca43cae218a810207258c179095d`.

When `persistenceBlockedOnCorruption` is true, `persistToDisk` returns early unless `allowRestoreCommit` is explicitly set. These branch snapshots do not set it for rollback, do not restore exact original bytes and do not verify the restored primary hash. The candidate primary can therefore remain on disk while in-memory state is reset. Since startup prefers a structurally valid primary, an unverified but structurally valid candidate could be loaded on restart.

### Branch/PR distinction

- PR #8 is open and targets the intermediate `repair/canonical-typescript-project-scope-2026-12-05` branch, whose source snapshot has the unsafe rollback. PR #8's own diff does not modify `server/store.ts`, but its base chain must be rebased/checked before eventual integration.
- PR #2 is open against `main`; its visible patch changes lifecycle sequencing, not the rollback block. The stale branch snapshot is not itself proof that its three-way merge reintroduces the main fix; inspect the actual merge result before integration.
- PR #34 is an open test-only PR against current `main`. Its blocked-corruption rollback regression test passed the CI run above.

### Solution

Do not integrate an intermediate branch whose resulting tree contains the legacy rollback. Rebase/merge the current-main raw-byte rollback implementation into the relevant candidate branch, or port the exact-byte restoration logic. Retain the PR #34 regression test and run it against the final merge result. Require an explicit post-merge tree comparison of `confirmEncryptedBackupRestore` and `persistToDisk`.

### Alternative

Keep the legacy candidate branch isolated and abandon it in favor of a new branch based directly on current main, carrying only its independently reviewed changes and tests. Preserve the old branch as historical evidence; do not delete it.

### Dependencies/security/data implications

Requires Owner review of branch integration, exact merge base and full resulting tree. Do not merge, close, force-push or rewrite any branch without explicit authorization. Never merge the unsafe rollback into main.

### Verification

Compare the final candidate's rollback path with current main; assert no `persistToDisk(previousState, { skipLastGood: true })` rollback remains. Run the PR #34 blocked-corruption test plus all persistence tests, build and typechecks. Verify exact primary and `.last-good` bytes after injected failure and restart.

**Approval:** branch integration/merge requires Owner approval.  
**Exact next action:** block integration of the unsafe intermediate base until a current-main rebase or exact-byte rollback port is reviewed.

## 5. Cycle acceptance and preservation

Current main's encrypted restore rollback uses exact-byte restoration and SHA-256 read-back checks. The PR #34 test branch has successful CI evidence (run 47655917745), but remains open/unmerged. A separate current-main quarantine-failure path (RE-161) and local failed-restore audit durability gap (RE-162) remain unresolved. Unmerged candidate snapshots with legacy rollback are tracked under RE-163.

No source code, database, Supabase, state file, backup, quarantine file, permission, canonical root, protected descendant or deployment was changed. No restore, rollback, quarantine, startup recovery or live file operation was executed. No local tests were run; the cited CI result is the actual GitHub Actions result on PR #34.

**Next cycle:** Cycle 109 — inspect recovery quarantine and backup-manifest verification, including copy fallback read-back, archive retention and backup candidate ordering; identify any remaining paths that can overwrite or discard unverified evidence. No live backup or recovery operation.
