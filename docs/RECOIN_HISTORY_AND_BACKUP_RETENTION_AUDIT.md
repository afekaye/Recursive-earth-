# Recursive Earth — RECOIN History and Backup Retention Inventory

**Cycle:** 59  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only inventory and remediation design. No backup, history or production state changed.

## 1. RE-062 confirmation — no RECOIN-specific archive path found

### Evidence
- Current-main server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3 has the authoritative recoin_ledger array and truncates it in reward/login paths to 300 entries (around lines 6334 and 6411).
- awarded_login_session_ids is truncated to 500 (around line 6413).
- Full source occurrence inventory shows RECOIN ledger read/write, initialization, migration, overview, reward, login and transfer paths; no RECOIN-specific append-only archive/index was found in the inspected store paths.
- server/store.ts does implement audit-log overflow archival through archiveOverflowAuditEntries, but that archive is for audit_logs, not recoin_ledger.
- server/backupManager.ts blob 9d104e748da7a49322f725c874537427a22600b8 creates compressed full-state snapshots and manifests. A snapshot only contains the current state at backup time; it cannot recover ledger entries already removed by the 300-entry truncation.

### Conclusion
RE-062 is confirmed at source level: the financial ledger and login-session dedupe list are bounded, and the inspected archive mechanism covers audit logs rather than the RECOIN journal. Do not claim complete immutable RECOIN history until a separate append-only archive/index exists and is verified.

### Remediation
Retain all current financial records and backups. Introduce a distinct append-only RECOIN journal and durable idempotency index; use paginated recent views rather than truncating authoritative history. Archive segments with sequence ranges, hash chain/manifests and verified restore. Keep login session idempotency keys for the required security retention period, independently of UI ledger projection limits. Any historical reconstruction must use verified existing backups/records and be labelled incomplete where gaps cannot be proven.

## 2. RE-067 — automatic backup retention deletes existing backup archives

### Root cause and evidence
- server/backupManager.ts blob 9d104e748da7a49322f725c874537427a22600b8 defines MAX_MANUAL_BACKUPS = 50 and MAX_PREOP_BACKUPS = 80 (around lines 26–27).
- pruneBackups() around lines 274–300 sorts manifests into manual and pre-operation groups and calls fs.unlinkSync on both archive and manifest files for entries beyond those limits.
- createBackupBundle() around line 344 calls pruneBackups(backupDir) after writing each new archive and manifest.
- This is an automatic destructive retention policy. It conflicts with the explicit project preservation requirement: never delete, overwrite or discard existing backups.

### Impact
Once a configured count is exceeded, older backup archives and their manifests are automatically removed. This reduces recovery history and may eliminate the only recoverable copy of an earlier state. This is a code-path finding; this audit did not inspect or delete any live backup files.

### Proposed solution
Disable automatic deletion of backup archives and manifests. Replace it with non-destructive storage governance:
1. preserve every existing archive and manifest by default;
2. monitor disk usage and forecast capacity;
3. warn Owner at configurable thresholds;
4. offer verified export/copy to an Owner-approved additional storage target;
5. permit deletion only through a separately authenticated, explicit Owner-directed retention action after independent verification of replacement copies and a recorded approval/audit trail.

No automatic rotation may delete the only copy or any existing backup under the current preservation rule.

### Alternative
If local disk capacity is constrained, stop creating additional noncritical pre-operation backups at a safe threshold and alert the Owner, while retaining all existing backups; or add Owner-approved encrypted external archival. Never silently delete old backups to make space.

### Dependencies/resources
Storage capacity metrics, backup inventory, archive/manifest integrity verification, Owner notification, optional approved secondary storage and a documented retention/restore policy.

### Security/data implications
Preserve confidentiality, encryption and access controls. Do not expose backup paths or contents. Verify secondary copies before any future Owner-directed deletion. This proposal does not authorize external sharing or cloud backup activation.

### Implementation steps
1. Inventory all current backup directories and manifests read-only.
2. Design non-destructive capacity alerts and export workflow.
3. Propose a minimal change removing automatic prune invocation/deletion logic.
4. Add tests proving backup creation never removes prior archives/manifests, including >50 manual and >80 pre-operation fixtures.
5. Obtain explicit Owner approval before modifying production source or retention behavior.
6. Deploy only after separate release approval and verify backup counts/hashes before and after.

### Verification criteria
In isolated temp directories, create more than each prior threshold and prove every earlier archive and manifest remains present and hash-valid. Inject write failures and low-disk conditions; ensure existing backups remain untouched and new backup failure is reported. Independently compare pre/post inventory and hashes.

### Approval and exact next action
**Approval:** the preservation requirement is clear, but source-code modification and release still require Owner review under the existing change-control boundary. No code or backups changed.
**Exact next action:** prepare a minimal diff proposal for backupManager.ts that disables destructive pruning and adds non-destructive capacity warnings; do not apply to main until approved.

## 3. Additional audit observations
- The audit-log archive exists and is distinct from financial history; do not assume it protects RECOIN ledger entries.
- Backup snapshots are useful for point-in-time recovery but are not a substitute for an append-only transaction journal.
- Backup retention limits and RECOIN ledger limits are separate defects and need separate acceptance tests.
- No test suite was run in this read-only cycle.

## 4. Preservation and cycle acceptance

No files on main were modified. No live backups were listed, opened, deleted, overwritten or moved. No RECOIN state, wallet, financial transaction, database, SQL/Supabase, permissions, secrets, canonical roots or protected descendants were changed.

RE-062 is confirmed with source inventory; RE-067 is a newly identified destructive code-path risk. Both have full remediation paths and exact next actions. Neither is marked fixed.

**Next cycle:** Cycle 60 — prepare a minimal review-only diff for non-destructive backup retention and an isolated test plan; continue read-only audits of backup verification/restore and persistence error propagation.
