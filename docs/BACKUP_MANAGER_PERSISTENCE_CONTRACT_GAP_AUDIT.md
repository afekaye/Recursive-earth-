# Recursive Earth — Backup Manager and Persistence Contract Gap Audit

**Cycle:** 108  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source inspection. No backup creation, pruning, verification, restore or persistence write executed.

## 1. Evidence inspected

- server/backupManager.ts blob (current main): MAX_MANUAL_BACKUPS=50, MAX_PREOP_BACKUPS=80.
- pruneBackups() around lines 274–300 deletes archive and manifest with fs.unlinkSync when thresholds are exceeded.
- createBackupBundle() writes archive and manifest, calls pruneBackups(), then returns manifest without reading back/verifying the newly written files.
- verifyBackupRestorability() exists, but createBackupBundle() and store.createPreOperationBackup() do not invoke it before returning success.
- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3:
  - createPreOperationBackup() around line 1900 returns manifest after createBackupBundle, without restore verification;
  - persistToDisk() around line 2570 returns void, writes primary then .last-good and stores lastPersistError;
  - loadFromDisk() startup migration backup behavior around lines 2417–2447;
  - manual backup around line 8590 and Owner verify route uses verifyBackupRestorability.
- server.ts backup routes expose list/create/verify/export/import; no direct DELETE backup route found. DELETE staged encrypted import removes temporary staging data only.

## 2. RE-151 — Automatic backup retention deletes existing backup archives

### Root cause and evidence
pruneBackups() retains at most 50 manual backups and 80 pre-operation backups. When counts exceed those thresholds, it deletes older archive and manifest files using fs.unlinkSync. createBackupBundle() calls pruneBackups() after writing each new archive/manifest. This runs automatically during manual and pre-operation backup creation, including startup migration backup creation.

The pruning function does not create a secondary archive, ask Owner approval, or record the exact deleted backup IDs in an audit event.

### Impact
Existing backups can be permanently deleted during ordinary operations. This directly conflicts with the Owner instruction to preserve every existing backup and never delete/discard backups. Because pruning runs immediately after a new backup write and before any read-back verification, an unverified new backup can trigger deletion of older recovery points.

### Solution
Disable all automatic backup deletion. Preserve every existing archive and manifest. Replace deletion-based retention with:
- non-destructive capacity monitoring and warnings;
- storage growth metrics and estimated remaining capacity;
- optional Owner-approved export/copy to additional immutable storage;
- explicit Owner-controlled archival/retention policy only if separately approved;
- no automated deletion or overwrite.

Do not modify or clean up existing backups as part of this correction.

### Alternative
When capacity approaches a configured threshold, stop creating nonessential backups and block operations requiring a pre-operation backup until the Owner provides additional storage. Never delete an existing backup automatically.

### Dependencies/security/data
Storage monitoring, external immutable archive capacity, backup status UI and explicit Owner policy.

### Verification
Create synthetic backup sets exceeding 50 manual and 80 pre-op entries in a temporary directory; all existing archive/manifest hashes must remain unchanged and present after additional backup creation. Confirm no unlink operation is invoked on backup archives/manifests.

**Approval:** removal of destructive automatic pruning is directly required by Owner's no-delete instruction; any new storage/archival service or retention policy requires separate approval. No code changed.  
**Exact next action:** prepare an isolated patch that removes automatic pruning and adds a non-destructive retention warning/test.

## 3. RE-152 — Backup creation is not read-back/restorability verified before it is treated as successful

### Root cause and evidence
createBackupBundle() computes state_sha256 and archive_sha256 from in-memory buffers, writes archive and manifest with atomicWriteFile(), then returns the manifest. It does not read the written archive/manifest back, recompute hashes or call verifyBackupRestorability(). createPreOperationBackup() treats a returned manifest as success and callers often proceed with the protected mutation.

### Impact
A write that returns without throwing is treated as a verified backup even though the actual on-disk bytes have not been independently checked. The existing Owner verify endpoint can verify later, but pre-operation callers do not require that verification before mutation.

### Solution
After writing archive and manifest:
1. read both files from disk;
2. verify exact archive and manifest bytes, sizes and SHA-256;
3. decompress archive, verify state hash and JSON parse;
4. validate backup structure and record counts;
5. run isolated temp-directory reconstruction;
6. only return a verified backup receipt if all checks pass;
7. retain failed/corrupt artifacts for diagnosis and never prune older backups.

Pre-operation operations must abort if verification fails.

### Alternative
Use a two-stage backup state: created_unverified then verified; only verified manifests may satisfy pre-operation backup requirements.

### Dependencies/security/data
verifyBackupRestorability, temp storage, hash verification, storage capacity, RE-120 backup gate and typed persistence outcomes.

### Verification
Inject truncated archive, manifest write failure, archive corruption, wrong hash, gzip failure, JSON failure and tempdir reconstruction failure. Every case returns failure and blocks the dependent mutation; old backups remain untouched.

**Approval:** backup verification code changes require Owner review.  
**Exact next action:** add read-back verification to the isolated backup patch and test all failure points.

## 4. RE-153 — Directory fsync errors are swallowed by atomicWriteFile

### Root cause and evidence
backupManager.atomicWriteFile() writes and fsyncs the temporary file, closes it, renames it over the target, then attempts to fsync the parent directory. Every directory open/fsync error is caught and ignored with a comment that directory fsync is unsupported on some platforms/containers.

### Impact
Real I/O errors (including storage/device failures) are indistinguishable from platforms where directory fsync is unsupported. The function can report success even when rename durability is not guaranteed. This affects backups and primary/last-good state files.

### Solution
Use a platform-aware durability adapter:
- distinguish known unsupported errors from actual I/O failures;
- propagate EIO/ENOSPC and other real durability errors;
- on supported platforms, require directory fsync after rename;
- on platforms without directory fsync, use the documented native write-through/flush mechanism and report a lower but explicit durability grade;
- return a typed outcome rather than void.

### Alternative
Use a transactional local database with documented cross-platform durability guarantees for state, plus verified file backups.

### Dependencies/security/data
OS-specific filesystem adapter, Windows/Linux/macOS CI, storage error taxonomy, RE-060/073/102.

### Verification
Inject EIO, ENOSPC, permission errors and unsupported-directory-fsync errors on each supported OS. Only known unsupported cases may return a degraded durability status; real errors must fail closed.

**Approval:** filesystem durability implementation changes require Owner review.  
**Exact next action:** define OS-specific directory durability contract and error classification.

## 5. RE-154 — persistToDisk remains void and cannot report committed-degraded vs not-committed

### Root cause and evidence
persistToDisk() writes primary then .last-good, catches all errors, sets lastPersistError and returns void. If primary is written but .last-good fails, the primary may already contain the candidate while callers cannot distinguish that from a pre-commit failure. Many callers return success without checking lastPersistError.

### Impact
Callers can report success despite failed redundancy or persistence, and in-memory/disk rollback decisions cannot be made reliably. This is the known RE-102/111 issue.

### Solution
Implement the typed persistence outcome contract from docs/STARTUP_MIGRATION_PERSISTENCE_CONTRACT.md: not_committed, committed_verified, committed_degraded, rolled_back_verified and rollback_failed_blocked. Update high-risk callers to check outcomes before returning success.

### Alternative
A durable transaction journal with explicit phase and restart recovery.

### Dependencies/security/data
RE-060/073/101/102/111 and typed startup planner.

### Verification
Inject failures before primary commit, after primary rename, during last-good promotion, directory fsync and rollback. Assert memory and disk match the returned outcome.

**Approval:** persistence source changes require explicit Owner approval.  
**Exact next action:** map all persistToDisk callers and prioritize financial, identity, backup and startup paths.

## 6. Cycle acceptance and preservation

Read-only source inspection only. No backup files were listed, created, verified, pruned, restored or deleted. No primary/last-good state, database, permission, secret, canonical root or protected descendant changed.

RE-151–RE-154 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Automatic pruning is a critical conflict with Owner preservation requirements.

**Next cycle:** Cycle 109 — map every pre-operation backup caller and classify whether it checks the backup result; produce a priority remediation table and no-change patch plan. No backup operations.
