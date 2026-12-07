# Recursive Earth — Backup Owner UI, Pre-Operation Gate and Verification Semantics Review

**Cycle:** 79  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source/UI review. No backup was created, verified, pruned or restored.

## 1. Evidence
- `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`: retention constants/pruning around lines 26–27 and 274–300; verification manifest write around lines 620–640; backup creation calls prune around line 344.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`: createPreOperationBackup around line 1880; getBackupStatusSnapshot around line 8540; critical callers claimOwnerPassword/updateUserGovernance and other Tier 0 methods.
- `src/components/OwnerAuthorityView.tsx`, blob `88d6491a4dd8f226865158bf1ccafe2f67a1511c`: backup panel around lines 732–900 displays file counts, persistence warning, recovery event, verification report and archive count.

## 2. RE-091 — Owner backup panel does not expose automatic-pruning policy or deletion events

### Root cause and evidence
getBackupStatusSnapshot() returns the current backup manifest list and quarantine status, but not retention thresholds, prune decisions, deleted backup IDs or a retention warning. OwnerAuthorityView displays only the number of current local archives and individual backup metadata. The automatic prune logic (RE-067) silently removes older archive/manifest pairs once the thresholds are exceeded.

### Impact
The Owner can see the current archive count but cannot see that a new backup may automatically delete older archives, which backups were removed, or whether the configured thresholds are about to be crossed. This compounds RE-067 and conflicts with transparent Owner governance.

### Solution
First disable automatic deletion (RE-067). Then expose non-destructive backup health:
- retention mode (preserve-all);
- total archive count, bytes and growth rate;
- available disk space and capacity warning;
- backup creation failures and pre-operation backup failures;
- immutable inventory/hash status;
- export/secondary-copy verification status;
- no deleted-backup counter because automatic deletion must be disabled; if a future Owner-directed deletion exists, show exact IDs and approval/audit record.

### Alternative
If a separate backup page is preferable, link it from the Owner panel and show the same warnings.

### Dependencies/security/data
Non-destructive retention implementation, storage metrics, verified inventory and UI localization/accessibility. Do not expose filesystem paths or backup contents.

### Verification
Simulate >50 manual and >80 pre-op fixture backups after pruning is disabled; UI shows all remain. Simulate low disk and backup creation failure; UI shows warning without deleting existing archives. Confirm all file hashes unchanged.

**Approval:** Owner UI/source changes require explicit approval. No change made.  
**Exact next action:** add retention/capacity and backup failure fields to the approved backup status contract after RE-067 is accepted.

## 3. RE-092 — Pre-operation backup failure is recorded but not a hard gate for critical mutations

### Root cause and evidence
createPreOperationBackup() catches errors, records BACKUP_PRE_OP_FAILED and returns null. Critical callers such as claimOwnerPassword() and updateUserGovernance() do not inspect the return value; they proceed to mutate credentials/permissions and call persistToDisk. This is the RE-082 finding, now confirmed as a cross-call pattern.

### Impact
Owner credential and permission changes can proceed without the expected recovery point. The audit event may be visible later, but the operation itself is not blocked and the API can still return success.

### Solution
Change the helper contract to return a typed verified backup result. Tier 0 operations must abort before mutation if backup creation or verification fails. The Owner UI should surface the failed operation and the exact backup error. No silent continuation.

### Alternative
A transaction journal containing exact prior credential/permission state can serve as a recovery artifact only if independently verified and separately approved.

### Dependencies/security/data
RE-067 preservation, RE-068 immutable verification, RE-060/073 durable persistence, Tier 0 caller migration and fault-injection tests.

### Verification
Inject backup creation, manifest write, verification and low-disk failures before Owner claim/governance; assert no credential/permission mutation and no success response. Successful path requires verified backup before durable commit and restart verification.

**Approval:** production auth/governance/backup code changes require explicit Owner approval. No change made.  
**Exact next action:** add a typed pre-operation backup gate to the Tier 0 patch proposal.

## 4. RE-068 refinement — verification metadata mutation is visible in Owner workflow

The Owner UI calls POST /api/owner/backups/:id/verify and then reloads backup status. The verifier writes last_verification metadata into the original manifest. This confirms RE-068 affects the normal Owner verification workflow, not only an internal helper. Make verification read-only and store reports separately before adding further UI features.

## 5. Cycle acceptance and preservation

Read-only source/UI inspection only. No backup operation, archive creation, verification, prune, restore, file listing or live data change occurred. No tests run. No source, database, permissions, secrets, canonical roots or protected descendants changed.

RE-091 and RE-092 have full remediation paths; RE-067/068/082 are cross-referenced and remain open. No issue is marked fixed.

**Next cycle:** Cycle 80 — review backup restore confirmation and rollback paths for exact-byte preservation, especially failure after primary restore commit but before last-good/backup bookkeeping completes.


## 6. Non-counted revalidation — RE-092 caller inventory expansion (Cycle 167 preparation)

A current full-file inventory of `server/store.ts` confirms the original RE-092 pattern remains present and is broader than the two callers named in this Cycle 79 document. Current blob: `030aee399229c5a0a5975eac80343fec101173f3`.

### Call-site classification

**Pre-operation backup result is checked and failure aborts:**
- `restoreEcosystemCheckpoint()`, approximately line 5905: stores `preRestoreBackup` and returns 409 if null.
- `confirmEncryptedBackupRestore()`, approximately line 8921: stores `preRestoreBackup` and aborts if null.

**Pre-operation backup result is ignored and mutation/merge continues:**
- `claimOwnerPassword()`, line 2671: Owner credential hash and claimed state mutate after unchecked backup call.
- `updateUserGovernance()`, line 2967: role/clearance/permission/password governance changes proceed after unchecked backup call.
- `updatePolicies()`, line 3005: global platform policy and derived quantum hardware profile statuses mutate after unchecked backup call.
- `updateSector()`, line 3093: sector governance fields mutate after unchecked backup call.
- `hydrateAndSyncSupabase()`, line 4874: remote snapshot merge proceeds after unchecked pre-sync backup call.
- `updateRecoinPolicy()`, line 6096: RECOIN issuance/reward policy changes proceed after unchecked backup call.
- `updateCreationLifecycle()`, line 7321: creation registry lifecycle state changes proceed after unchecked backup call.

### Revalidation result

RE-092 remains unresolved and is a cross-cutting backup gate defect. The two previously known callers are confirmed, and five additional unguarded callers have been identified. The two restore paths demonstrate the correct existing fail-closed pattern and can be used as the implementation reference. This expands the same root cause; it is not a separate finding and is not counted as a new meaningful cycle.

### Required resolution

Introduce one typed helper contract for mandatory pre-operation backup creation and verification. Every Tier 0 caller must abort before mutating in-memory state or beginning a merge if the helper returns failure. The Supabase hydration path must preserve the local state and report a sync/backup error without applying the remote merge. The helper must distinguish backup creation, manifest write, hash/restore verification and audit-record failure; do not report success when the required recovery point is missing.

**Approval/status:** Owner approval remains required for changes to credential, governance, policy, RECOIN and sync commit behavior. No source, database, backup or live state was changed during this revalidation. No tests were run.  
**Exact next action:** prepare one additive typed pre-operation backup gate proposal, migrate all seven unguarded callers, preserve the two already guarded restore paths, and add fault-injection tests for every caller before implementation approval.
