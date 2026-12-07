# State Commit, Pre-Operation Backup Gate and Recovery Ordering Audit

**Cycle:** 183  
**Scope:** pre-operation backup failure handling, state mutation ordering, primary/last-good persistence outcomes, and audit archive compaction interactions.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `createPreOperationBackup()`, all call sites, `persistToDisk()`, startup primary/last-good selection, audit archival order and restore flows. No backup or persistence operation was invoked; no state, archive, database or production file was read or changed.

## Positive controls confirmed

- `createPreOperationBackup()` returns a manifest on success and `null` on failure, recording a critical `BACKUP_CREATE_FAILED` audit event.
- Checkpoint restore and encrypted-backup restore explicitly abort if the mandatory pre-restore backup returns null.
- `persistToDisk()` uses atomic file writes for the primary state and last-good snapshot, and records `lastPersistError` on failure.
- Audit overflow is archived before active audit entries are trimmed; if archive writing reports failure, the active audit entries remain in state.
- These controls are not applied consistently across every mutation caller.

## Finding RE-283 — multiple safety-critical mutations proceed when their pre-operation backup fails

**Root cause:** `createPreOperationBackup()` can return null, but several mutation callers ignore the return value and continue changing state. Inspected examples include Owner claim, Owner user governance/password/permission updates, global policy updates, sector governance updates, Supabase hydration/merge, RECOIN policy updates and Creation Registry lifecycle changes. By contrast, checkpoint restore and encrypted backup restore check the result and abort.

**Impact/evidence:** if the backup directory is unavailable, full, unwritable, or backup creation fails for another reason, these operations can still mutate live in-memory state and attempt persistence without the pre-operation recovery point that the operation's safety contract implies. This is especially serious for Owner credentials/permissions, global policy, RECOIN policy and whole-state Supabase merge. No backup failure was induced and no mutation was performed.

**Preferred solution:** classify mutation operations by risk and make the pre-operation backup result an explicit precondition for all high-impact operations. If backup returns null, abort before the first state mutation and return a clear non-success result. For operations that are intentionally allowed without a backup, require an explicit Owner-approved policy with a documented risk/rollback alternative; do not silently continue. Preserve the two existing restore gates and apply the same contract to other high-risk mutations.

**Alternative:** introduce a centralized `withPreOperationBackup()` transaction wrapper that creates/verifies the backup, stages the mutation, commits only after backup verification, and returns typed backup/mutation/persistence outcomes. This reduces the chance that future call sites forget to check the backup result.

**Dependencies/resources:** Owner-approved risk classification; backup status/manifest verification; durable persistence result contract from RE-160; no-delete backup policy from RE-261; isolated fault-injection harness.

**Security/data implications:** never delete or prune prior backups to make room. If backup capacity is exhausted, pause the protected mutation and alert the Owner. Do not change Owner credentials, permissions, economic policy or data lineage when the required recovery point cannot be confirmed.

**Verification criteria:**
1. Inject backup creation failures for every high-risk caller; confirm no state mutation occurs and response is non-success.
2. Confirm successful pre-op backup manifest/hash/read-back precedes mutation.
3. Confirm no backup operation deletes or overwrites any existing backup (RE-261).
4. Test primary/last-good persistence failures after a successful backup; operation reports exact durability state and recovery remains possible.
5. Exercise Owner claim, user governance, global policy, sector update, RECOIN policy, Creation Registry lifecycle and Supabase merge in isolated fixtures.
6. Verify checkpoint/encrypted restore gates remain intact.
7. Independent review confirms every `createPreOperationBackup()` call checks the result or is explicitly classified as non-mutating/noncritical.

**Approval/status:** mutation gating and transaction wrapper require Owner approval before source changes. Inspected; inconsistent backup precondition confirmed statically; preferred/alternative solutions designed; no backup, state or source changes; no runtime tests; not independently verified.

## Revalidation — state commit and last-good durability (existing RE-160)

- `persistToDisk()` returns void and can fail after a mutation; callers can still return success without checking `lastPersistError`.
- Primary state is written before last-good. If primary succeeds but last-good fails, the primary may be current while last-good remains stale. Startup repairs a missing last-good file, but the inspected valid-primary path does not compare/refresh an existing stale last-good snapshot.
- This is a context-specific revalidation of RE-160, not a new issue ID. The existing remedy remains a typed durable commit result, explicit primary/last-good generation metadata, restart recovery tests and no false success.
- No write failure was induced and no file bytes were read.

## Revalidation — audit archive compaction ordering

- Audit overflow chunk/index is written before the active state snapshot is persisted. If archive succeeds but state persistence fails, the prior on-disk active log can still contain entries also present in the archive. This creates duplicate evidence, not immediate loss; the next archive attempt relies on deduplication, which must first be corrected under RE-281.
- If archive fails, active overflow remains, which is a positive preservation behavior. The archive transaction/recovery gaps remain RE-281/RE-282.
- No archive operation occurred.

## Remediation register and cycle acceptance

- RE-283: inspected; backup failure is ignored by multiple high-impact mutation callers; backup-as-precondition and centralized transaction alternatives designed; Owner approval required.
- RE-160: revalidated; void persistence result and primary/last-good generation mismatch remain open; no duplicate ID.
- RE-261: revalidated; no-delete policy conflicts with automatic pruning; no pruning invoked.
- RE-281/282: revalidated for audit archive compaction; no duplicate IDs.
- No source, state, backup, archive, database/Supabase, permission or production changes; no runtime tests.
- **Exact next action:** Cycle 184 — audit startup migration/backfill backup gating and state recovery when pre-migration backup creation fails; verify whether startup continues schema mutations despite a failed safety backup. Read-only; do not restart or mutate the app.
- **Meaningful cycles completed:** 124
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** a distinct pre-operation backup safety-gate weakness has root cause, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Existing persistence/archive findings are revalidated, not double-counted.
