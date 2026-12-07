# Recursive Earth — Pre-Operation Backup Caller Audit and Remediation Priority

**Cycle:** 109  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only call-site audit. No backup or protected operation executed.

## 1. Caller inventory

Current-main server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3 contains eight operation call sites using createPreOperationBackup(), plus the helper definition. Two callers explicitly check the returned manifest; six ignore it. loadFromDisk() separately calls createBackupBundle() directly and continues after failure.

| Operation | Approx. line | Checks backup result? | Priority |
|---|---:|---|---|
| claimOwnerPassword | 2671 | No | P0 identity |
| updateUserGovernance (role/permissions/password) | 2967 | No | P0 authorization |
| updatePolicies (global platform policy) | 3005 | No | P0 security |
| updateSector (status/access policy) | 3093 | No | P0 authorization |
| hydrateAndSyncSupabase | 4874 | No | P0 data preservation |
| restoreEcosystemCheckpoint | 5905 | Yes, non-null manifest | P0 destructive restore |
| updateRecoinPolicy | 6096 | No | P0 financial policy |
| updateCreationLifecycle | 7321 | No | P1 lifecycle |
| confirmEncryptedBackupRestore | 8921 | Yes, non-null manifest | P0 destructive restore |
| loadFromDisk startup backfill | 2417 | Catch logs failure but still persists | P0 startup/data integrity |

**Important qualification:** the two checked methods verify only that createPreOperationBackup returned a manifest. That helper returns a manifest after createBackupBundle writes files; it does not call verifyBackupRestorability. Thus no caller currently requires a fully read-back-verified backup before mutation.

## 2. RE-155 — Six high-impact pre-operation backup callers ignore backup failure

### Root cause/evidence
claimOwnerPassword, updateUserGovernance, updatePolicies, updateSector, hydrateAndSyncSupabase and updateRecoinPolicy invoke createPreOperationBackup() without assigning/checking its nullable result. updateCreationLifecycle also ignores the result. These methods continue to mutate and call persistToDisk even when backup creation returns null.

### Impact
Owner identity, user permissions/roles, global policies, sector access, cloud hydration and RECOIN financial policy may change without a usable pre-operation backup. A failed backup is audited but does not prevent the protected operation.

### Solution
Create a shared requireVerifiedPreOperationBackup() gate that:
- creates a unique pre-operation backup;
- verifies archive/manifest read-back, hash, decompression, schema and record counts;
- returns a typed verified receipt;
- aborts the operation if backup creation or verification fails;
- preserves the failed artifact for diagnosis without pruning older backups.

Use the gate before every listed high-impact mutation. For remote hydration, do not replace local state until the verified backup and candidate merge are ready.

### Alternative
For non-destructive, low-risk changes, use a durable transaction journal with exact before-state hash; for identity/permissions/financial changes, retain a verified external backup requirement.

### Dependencies/security/data
RE-151–154, typed backup/persistence contract, Owner audit and storage monitoring.

### Verification
Inject archive, manifest, read-back, hash, decompression, structure, disk-full and fsync failures at each caller. Every caller must return a failure and leave the protected state byte-for-byte unchanged. Successful path must reference a verified backup manifest ID in the audit record.

**Approval:** backup gate and source behavior changes require Owner review.  
**Exact next action:** implement shared verified-backup gate in an isolated branch, then migrate P0 callers first.

## 3. Caller-specific remediation

### P0 identity and authorization
- claimOwnerPassword: do not set password_hash/owner_claimed until verified pre-claim backup and typed persistence receipt.
- updateUserGovernance: do not change role, permissions or password if backup fails; invalidate/revoke affected sessions only after durable commit.
- updatePolicies: do not change global security/quantum/sharing policies without verified backup.

### P0 data and access
- updateSector: do not alter access_policy/allowed_user_ids/status without verified backup.
- hydrateAndSyncSupabase: preserve exact local state before merge; backup failure must abort remote hydration and all persistence.

### P0 RECOIN
- updateRecoinPolicy: backup verification before any reward/cap/billing/valuation change; combine with step-up confirmation and complete policy audit.

### P0 destructive restore
- restoreEcosystemCheckpoint and confirmEncryptedBackupRestore already check non-null backup result, but must require read-back verification and typed commit outcome; do not treat manifest existence as restorability.

### P1 lifecycle
- updateCreationLifecycle: require verified backup before pause/retire/restore/quarantine state change.

### Startup
- loadFromDisk: direct createBackupBundle path must require verified backup; on failure, do not persist any migration (RE-120).

## 4. Minimal isolated patch boundaries

1. server/backupManager.ts:
   - disable destructive pruneBackups (RE-151);
   - add read-back verification to createBackupBundle (RE-152);
   - make atomicWriteFile report platform durability outcome (RE-153).
2. server/store.ts:
   - add requireVerifiedPreOperationBackup helper;
   - migrate P0 callers first;
   - return typed persistence outcomes from persistToDisk (RE-154);
   - gate startup migration (RE-120).
3. tests:
   - create caller matrix test proving each operation aborts on backup failure;
   - add exact-byte before/after assertions;
   - add no-pruning tests beyond 50/80;
   - add read-back corruption and directory fsync failure tests.

Do not merge into main, deploy, create backups against live data, or modify database until Owner review and CI verification.

## 5. Cycle acceptance and preservation

Read-only search and source inspection. No backup creation/verification/pruning/restore, state mutation, database, permission, secret, canonical root or protected descendant touched. No tests executed.

RE-155 has root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. The full caller matrix provides a concrete implementation order.

**Next cycle:** Cycle 110 — inspect backup import/export and recovery integrity, especially encrypted backup restore validation, archive verification, backup manifest trust and whether imported state can bypass current RECOIN/startup invariants. No export/import/restore operations.
