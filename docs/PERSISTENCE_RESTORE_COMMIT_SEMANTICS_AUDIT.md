# Recursive Earth — Persistence Commit Semantics and Restore Rollback Audit

**Cycle:** 119  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source and prior-audit revalidation. No state writes, restore operations, fault injection, backup creation or production data access occurred.

## 1. Evidence inspected

- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3:
  - persistToDisk(targetState, options) returns void.
  - If persistenceBlockedOnCorruption is true and allowRestoreCommit is not true, it sets lastPersistError and returns without writing.
  - Otherwise it writes the primary file, then .last-good, then clears lastPersistError. A catch stores raw error, appends a PERSISTENCE_WRITE_FAILED event in memory, logs and returns normally.
  - It does not restore this.state to a previous candidate when a write fails.
  - Current source has 65 zero-argument this.persistToDisk() call lines; prior complete inventory found 70 call occurrences across approximately 60 methods. The count difference reflects the simple scan excluding calls with arguments and other contexts.
  - restoreEcosystemCheckpoint mutates this.state descendants/UCRE/wallets/revisions, calls createPreOperationBackup and checks only non-null, then calls persistToDisk() and returns ok:true without checking lastPersistError or rolling back memory.
  - confirmEncryptedBackupRestore is a stronger two-phase path: it snapshots exact primary and last-good bytes, writes primary only, checks primary SHA/structure/counts, promotes the primary bytes to .last-good, then swaps in-memory state. Its catch restores both original files independently and verifies each original SHA; it does not call persistToDisk during rollback.
  - The encrypted restore success path does not read back .last-good or compare its SHA after atomicWriteFile(this.lastGoodFile, diskRaw), although it reports verified_post_restore: true.
- server/backupManager.ts blob 9d104e748da7a49322f725c874537427a22600b8:
  - atomicWriteFile writes a temporary file, fsyncs file contents, renames and attempts directory fsync; directory open/fsync errors are swallowed.
  - createBackupBundle writes archive and manifest, invokes pruneBackups and returns without read-back verification.
- Prior audit docs:
  - GLOBAL_PERSISTENCE_CALLER_AUDIT.md — RE-073;
  - RECOIN_PERSISTENCE_IDEMPOTENCY_LEDGER_AUDIT.md — RE-060;
  - BACKUP_MANAGER_PERSISTENCE_CONTRACT_GAP_AUDIT.md — RE-151–154;
  - FILESYSTEM_DURABILITY_ATOMIC_COMMIT_AUDIT.md — RE-101;
  - PRIMARY_LASTGOOD_COMMIT_FAILURE_AUDIT.md — RE-102/103;
  - OFFLINE_REPLAY_ATOMIC_COMMIT_AUDIT.md — RE-159/160;
  - OWNER_POLICY_PREOP_VERIFIED_BACKUP_GATE_AUDIT.md — RE-200–203.

## 2. RE-204 — Ecosystem checkpoint restore can return success while persistence is blocked or failed

**Status:** Specific critical-path revalidation/extension of RE-073 and RE-154.

### Root cause and evidence

restoreEcosystemCheckpoint:
1. checks Owner role and checkpoint conflict/force confirmation;
2. calls createPreOperationBackup and checks only that a manifest object is returned;
3. mutates this.state descendants, UCRE, wallets, seals and sync revision;
4. calls void persistToDisk();
5. returns ok:true without checking lastPersistError, verifying primary/.last-good or restoring the prior in-memory state on failure.

persistToDisk can return early without writing when persistenceBlockedOnCorruption is true. It can also catch primary or last-good write errors and return normally. The checkpoint restore caller does not distinguish these cases.

### Impact

The Owner can receive an HTTP success-shaped checkpoint restore response while the disk still contains the previous state, only the primary file contains the candidate, or .last-good remains stale. The in-memory state remains the candidate even when persistence failed. A process restart can then load a different state from the one the API reported as restored.

### Solution

Treat checkpoint restore as a transaction:
- build a candidate state without mutating this.state;
- verify a pre-operation backup receipt;
- validate candidate invariants and monotonic lineage;
- persist candidate through a typed commit protocol;
- read back and verify primary and recovery checkpoint;
- swap in-memory state only after durable commit;
- if any phase fails, restore exact original primary and .last-good bytes and verify both hashes;
- return success only after the commit receipt confirms the configured durability policy.

### Alternative

Use an immutable generation snapshot and atomic commit pointer. Keep previous generation as recovery point; switch active generation only after the new generation and its verification metadata are durable.

### Dependencies/security/data implications

Requires RE-154 typed persistence outcome, RE-102 generation/primary-lastgood design, RE-152 verified backup receipt, RE-169 restore gate and explicit rollback verification. Do not modify checkpoint data or current state before Owner approval.

### Verification

In an isolated temporary store, inject failure at corruption block, primary temp write, primary fsync, primary rename, directory fsync, last-good write, last-good fsync, last-good rename and post-write readback. Assert:
- no success response without verified commit;
- on failed commit, in-memory state and exact original disk bytes are restored;
- no descendant/UCRE/wallet/revision is lost or downgraded;
- a restart loads the same state the API reported;
- all failed rollback states are fail-closed and reported as indeterminate.

**Approval:** checkpoint restore transaction refactor requires Owner review.  
**Exact next action:** add checkpoint restore to the Tier 0 typed-commit migration plan and prepare isolated fault-injection tests.

## 3. RE-205 — Encrypted restore marks post-restore verified without independently verifying .last-good

### Root cause and evidence

confirmEncryptedBackupRestore writes the candidate primary file, reads it back, verifies SHA-256, schema and record counts, then calls atomicWriteFile(this.lastGoodFile, diskRaw). It does not read .last-good back or compare its SHA after the promotion. The method then returns verified_post_restore: true.

The rollback path is stronger: if an exception is thrown, it restores original primary and .last-good bytes separately and verifies both original hashes. The gap is on the successful promotion path.

### Impact

The primary state may be verified while the recovery copy has not been independently confirmed. A directory fsync error can also be swallowed by atomicWriteFile. The success result overstates the verified recovery state.

### Solution

After writing .last-good:
- read it back;
- compare exact SHA-256 and byte count to the verified primary;
- parse and validate structure and record counts;
- confirm the containing directory entry durability according to the selected filesystem durability profile;
- only then return verified_post_restore true.

If primary is committed but .last-good verification fails, return an explicit committed-degraded/needs-recovery outcome with a stable restore ID; do not invite blind retries that could replay restore side effects.

### Alternative

Use immutable generation files plus an atomic active-generation pointer so primary and last-good are represented by one commit metadata switch.

### Dependencies/security/data implications

Requires a typed commit outcome and directory-fsync result from atomicWriteFile. Do not rewrite existing backups or rollback evidence. Retain exact-byte rollback behavior.

### Verification

In an isolated temporary directory, inject .last-good readback mismatch, missing file, hash mismatch and directory-fsync failure after primary verification. Assert the method never claims full verified restore; it either restores exact original bytes or reports committed-degraded/indeterminate with a correlation ID. Verify both primary and .last-good after successful restore.

**Approval:** restore verification change requires Owner review.  
**Exact next action:** add last-good readback and directory durability to the encrypted restore verification specification.

## 4. Revalidated persistence contract issues (not counted as new)

- RE-060/073/154: persistence failures can be swallowed while mutation methods report success; typed result absent.
- RE-101: directory fsync errors are swallowed after rename.
- RE-102: primary and .last-good are sequential writes, not one atomic commit.
- RE-103: persistence-failure audit evidence may be appended only in memory.
- RE-151/RE-203: backup creation invokes automatic deletion beyond retention thresholds, contrary to Owner preservation instruction.
- RE-152/RE-200: backup creation/pre-operation helper does not read back and verify restorability.
- RE-159: nested RECOIN reward persistence can escape offline replay transaction boundary.
- RE-160: normal descendant create/evolve can report success after persistence failure.

## 5. Positive restore control

confirmEncryptedBackupRestore now uses exact-byte rollback rather than reserializing a failed candidate or promoting it to .last-good. It independently restores and SHA-checks both original primary and .last-good files, and fails closed if either rollback cannot be verified. This is a meaningful safeguard; it must be preserved during any refactor.

## 6. Cycle acceptance and preservation

Read-only source and prior-audit review. No live state, backup, restore, fault injection, filesystem write, database, permission, canonical root or protected descendant was changed. No tests run.

RE-204–205 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Existing persistence findings remain open and are not marked fixed.

**Next cycle:** Cycle 120 — inspect offline replay and nested mutation transaction boundaries, including RECOIN reward side effects, rollback failure handling and idempotency records; determine whether every replayed mutation commits atomically or can partially persist. No offline mutations or financial operations submitted.
