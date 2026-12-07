# Recursive Earth — Owner Policy Mutation and Verified Pre-Operation Backup Gate Audit

**Cycle:** 118  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only route/store/caller inventory. No policy, backup, user, sector, passkey, IP exception, connection, sync conflict or financial operation was performed.

## 1. Evidence inspected

- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3:
  - createPreOperationBackup calls createBackupBundle, records BACKUP_PRE_OP_CREATED and returns the manifest; it does not call verifyBackupRestorability or produce a read-back-verified receipt.
  - Existing call sites from RE-155 remain: claimOwnerPassword, updateUserGovernance, updatePolicies, updateSector, hydrateAndSyncSupabase, restoreEcosystemCheckpoint, updateRecoinPolicy, updateCreationLifecycle and confirmEncryptedBackupRestore. The first six listed non-restore callers ignore the nullable result; updateCreationLifecycle also ignores it. The two restore methods check only non-null manifest existence.
  - loadFromDisk startup backfill directly calls createBackupBundle and continues after failure, revalidating RE-120.
  - updateEcosystemConfig is Owner-guarded but has no pre-operation backup.
  - updateAntiRePolicy has neither a method-level Owner role check nor a pre-operation backup.
  - resolveHydrationConflict is Owner-guarded but has no pre-operation backup; accepted remote snapshots can replace descendant, sector or global policy records.
  - updateConnectionChannelStatus is Owner-guarded but has no pre-operation backup; it can approve/revoke a bridge, change read/write, persistence mode, expiry, quotas and allowed identities/sectors/descendants.
  - registerOwnerPasskeyMeta and removeOwnerPasskeyMeta are Owner-guarded but have no pre-operation backup.
  - grantIpException, revokeIpException and clearActorIsolation are Owner-guarded but have no pre-operation backup.
  - createLoveUser and createSector have no pre-operation backup and no method-level Owner check; their inspected API routes are Owner-protected.
  - updateUserGovernance, updatePolicies, updateSector, updateRecoinPolicy and updateAntiRePolicy lack method-level Owner checks; their inspected API routes are currently Owner-protected.
  - updateGameModuleGovernance, updateOsProfileStatus, declareLaunchStatus, updateSponsorshipStatus and moderateSocialMessage are Owner-protected routes; their current store methods were inspected as additional privileged mutation paths. They do not use createPreOperationBackup.
- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b:
  - the listed Owner API routes use requireAuth and requireOwner;
  - /api/owner/policies builds an explicit allowedPatch list;
  - /api/owner/sectors/:id passes req.body to updateSector, which applies Object.assign at runtime;
  - sync-conflict resolution, IP protection, connection gateway, ecosystem configuration, passkey metadata, launch/sponsorship governance and RECOIN policy all have Owner route middleware.
- Prior docs:
  - docs/PRE_OPERATION_BACKUP_CALLER_AUDIT.md (RE-155);
  - docs/BACKUP_OWNER_VISIBILITY_AND_PREOP_GATES.md (RE-092);
  - RE-169 pre-restore verification and RE-135 RECOIN policy backup gate.

## 2. RE-200 — Pre-operation helper returns an unverified manifest, not a recovery checkpoint

**Status:** Revalidated unresolved RE-155/RE-092.

### Root cause and evidence

createPreOperationBackup calls createBackupBundle and returns its manifest immediately. It does not independently read back the archive/manifest, verify the archive hash, decompress the archive, validate state structure or compare record counts. A manifest proves only that the creation helper returned; it does not prove the backup is recoverable.

### Impact

A caller that checks only for a non-null manifest can still proceed after a truncated/corrupt archive, manifest mismatch or unreadable backup. The two restore methods that check non-null therefore do not meet the required recovery guarantee.

### Solution

Replace the nullable manifest result with a typed VerifiedPreOperationBackupReceipt that can only be created after:
1. archive and manifest writes complete;
2. both files are read back;
3. archive hash and byte count match;
4. decompression succeeds under a strict output limit;
5. backup schema and all required record counts validate;
6. a restorable state candidate passes current invariants;
7. a durable verification report is written separately without mutating the source manifest.

No receipt means no protected mutation. Preserve every failed artifact for diagnosis; do not prune or overwrite existing backups.

### Alternative

For a narrowly scoped non-destructive operation, a durable transaction journal containing exact before-state bytes and a verified hash can be accepted only if Owner policy explicitly classifies it as an equivalent recovery point. It must not replace verified backups for identity, permissions, global policy, RECOIN or destructive restore.

### Dependencies/security/data implications

Requires RE-152 read-back verification, RE-153 durability reporting, RE-154 typed persistence outcome, RE-164 no-pruning, RE-169 restore gate and a shared backup receipt type.

### Verification

Inject failure at archive write, manifest write, read-back, hash comparison, decompression, schema validation, count validation, file/directory sync and disk-full conditions. Every protected operation must abort before mutation and leave primary state, last-good state, user data and existing backups byte-for-byte unchanged.

**Approval:** backup receipt and hard-gate contract require Owner review.  
**Exact next action:** design the typed verified receipt and make it the only accepted pre-operation gate.

## 3. RE-201 — Additional Owner-critical mutations have no pre-operation recovery gate

### Root cause and evidence

The prior RE-155 caller audit inventoried functions that already call createPreOperationBackup. This cycle extended the inventory to Owner-only routes and their store methods. The following high-impact operations do not call the pre-operation helper:

| Store mutation | Current guard | Recovery gate | Risk |
|---|---|---|---|
| updateEcosystemConfig | method-level Owner check | none | changes ecosystem status, CPU/memory/storage quotas, autonomous experiment and destructive-sandbox flags |
| updateAntiRePolicy | route Owner guard only; no method guard | none | changes source protection, extraction blocking, rate limiting and isolation policy |
| resolveHydrationConflict | method-level Owner check | none | can replace descendant, sector or global policy state with remote snapshot |
| updateConnectionChannelStatus | method-level Owner check | none | can approve a bridge, enable writes/persistent mode and change identity/sector/descendant allowlists |
| grantIpException / revokeIpException / clearActorIsolation | method-level Owner check | none | changes security exceptions and isolation state |
| registerOwnerPasskeyMeta / removeOwnerPasskeyMeta | method-level Owner check | none | changes Owner passkey metadata |
| createLoveUser / createSector | route Owner guard only; no method guard | none | creates identity/wallet or new access-control sector |
| updateGameModuleGovernance / updateOsProfileStatus / declareLaunchStatus / updateSponsorshipStatus / moderateSocialMessage | Owner route and method-specific checks | none | changes governed module, profile, launch, sponsorship or moderation state |

### Impact

Several high-impact policy, security, integration and data-reconciliation operations can proceed without any pre-operation backup. In particular, remote conflict acceptance can overwrite protected records, connection approval can enable persistent write access, and ecosystem configuration can change destructive-sandbox/autonomous-experiment policy without a recovery checkpoint.

### Solution

Create a risk-tiered Owner mutation registry:
- Tier 0: identity/permissions, global policies, sector access, ecosystem configuration, RECOIN policy, security policy/exceptions, external bridge approval/write enablement, passkey metadata, remote conflict acceptance, checkpoint/backup restore. These require a VerifiedPreOperationBackupReceipt before any mutation.
- Tier 1: reversible content/governance changes such as game module, OS profile, moderation, launch and sponsorship status. These require either a verified pre-operation backup or an Owner-approved durable before/after journal with an exact state hash and tested rollback.
- Read-only Owner routes require no backup.

Enforce the gate in the store/service layer, not only the HTTP route. Record the receipt ID in the same audit event as the mutation. Abort before mutation if receipt creation/verification fails.

### Alternative

Use a write-ahead mutation journal for Tier 1 only. It must be fsync-confirmed, append-only, replay-safe and independently verified; no low-assurance in-memory snapshot is acceptable.

### Dependencies/security/data implications

Requires a complete mutation inventory, typed gate, audit receipt reference, persistence outcome and UI error handling. Preserve all current state and backups; do not migrate or rewrite data until Owner approval.

### Verification

For every Tier 0/1 caller, inject pre-operation backup failure and assert the operation aborts before changing state. Verify the successful path records a verified receipt ID and survives process restart. For remote conflict acceptance, compare exact primary/last-good bytes on every pre-commit failure.

**Approval:** all gate rollout and Tier 1 classification require Owner review.  
**Exact next action:** build the complete mutation-to-gate registry and migrate Tier 0 callers first.

## 4. RE-202 — Store-layer Owner checks are missing on several privileged mutators

### Root cause and evidence

The following methods have no internal actor.role === 'owner' check despite receiving an actor parameter:
- updateUserGovernance;
- updatePolicies;
- updateSector;
- updateRecoinPolicy;
- updateAntiRePolicy;
- createLoveUser;
- createSector.

Their currently inspected HTTP routes are Owner-protected, so this audit did not find a direct external route bypass. The store methods themselves remain callable by any future internal caller that supplies a user-shaped object.

### Impact

A new route, internal worker or service could accidentally invoke these public store methods without the Owner middleware and mutate user governance, global policy, sector access, RECOIN policy, security policy, user provisioning or sector creation.

### Solution

Add method-level Owner identity validation to every Owner-reserved mutator. Prefer an unforgeable internal OwnerAuthority capability issued by the authorization service after resolving the current canonical Owner identity. Keep route middleware as a second layer. For first-run Owner claim, use its dedicated claim-secret state machine rather than an ordinary user actor.

### Alternative

Make Owner-only store methods private and route all mutations through one internal Owner governance service.

### Dependencies/security/data implications

Requires an Owner mutator inventory and direct store unit tests. Do not promote/demote users, change the canonical Owner or change permissions during remediation.

### Verification

Invoke each method directly with Love, Steward, restricted, suspended and forged Owner-shaped test objects. Assert rejection occurs before backup, mutation, audit write or external sync. Confirm valid Owner service calls still work.

**Approval:** store authorization refactor requires Owner review.  
**Exact next action:** create the Owner mutator inventory and shared method-level guard proposal.

## 5. Revalidated caller matrix

- claimOwnerPassword: backup called; result ignored.
- updateUserGovernance: backup called; result ignored.
- updatePolicies: backup called; result ignored.
- updateSector: backup called; result ignored.
- hydrateAndSyncSupabase: backup called; result ignored.
- updateRecoinPolicy: backup called; result ignored.
- updateCreationLifecycle: backup called; result ignored.
- restoreEcosystemCheckpoint: checks only non-null manifest, not verified restorability.
- confirmEncryptedBackupRestore: checks only non-null manifest, not verified restorability.
- loadFromDisk startup backfill: direct backup attempt can fail and migration persistence continues.

These revalidate RE-155/RE-092/RE-120/RE-135/RE-169; they are not newly counted as distinct defects. The new Cycle 118 work is the expanded inventory of privileged mutations with no backup gate and the current source-level confirmation of missing store guards.

## 6. Cycle acceptance and preservation

Read-only source/caller inventory. No backup creation/verification/pruning/restore, policy update, user governance, sector update, ecosystem configuration, IP exception, passkey metadata, connection bridge, sync conflict, RECOIN operation, database, canonical root or protected descendant was changed. No tests run.

RE-200–202 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Existing RE-155 and related findings remain unresolved and are not marked fixed.

**Next cycle:** Cycle 119 — inspect persistence commit/rollback semantics for every critical mutator; determine whether persistToDisk failure leaves in-memory changes, disk state and API success responses inconsistent, and design a typed durable commit outcome. No live state mutation or fault injection against production data.


## 7. RE-203 — Backup creation automatically deletes older backups (revalidation of RE-164)

**Status:** Confirmed current-main behavior; unresolved and prohibited by the Owner's explicit preservation instruction.

### Root cause and evidence

server/backupManager.ts blob 9d104e748da7a49322f725c874537427a22600b8:
- createBackupBundle calls pruneBackups(backupDir) immediately after writing the new archive and manifest;
- pruneBackups sorts manifests newest-first, then removes archive and manifest files for older manual backups beyond MAX_MANUAL_BACKUPS and older pre-operation backups beyond MAX_PREOP_BACKUPS;
- removeManifest uses fs.unlinkSync on both archive and manifest.

### Impact

Creating a new backup can automatically delete previously existing backup artifacts once retention thresholds are exceeded. This directly conflicts with the Owner's explicit rule never to delete, overwrite or discard existing backups. No backup creation or pruning was run during this audit.

### Solution

Disable automatic deletion. Preserve all existing backup archives and manifests. If storage capacity becomes constrained, stop creating new backups and raise an Owner-visible capacity warning; do not prune. Any future archival tier must copy and independently verify all artifacts before Owner-approved migration, and must preserve the originals until the Owner explicitly authorizes disposal.

### Alternative

Use additive storage expansion or an Owner-approved offline archive copy. If neither is available, fail closed before creating a new backup and explain the storage constraint.

### Dependencies/security/data implications

Requires a code change to remove pruneBackups from the automatic backup path and a repository-wide search for every deletion/retention cleanup call. No existing backup should be modified or removed during remediation.

### Verification

Use a temporary isolated backup directory with synthetic manifests above both thresholds. Run createBackupBundle and assert every prior archive and manifest remains byte-for-byte present, while the new archive is added. Static test must fail if automatic backup code calls fs.unlinkSync, rmSync or prune logic against existing backup artifacts.

**Approval:** disabling the pruning behavior is a safety correction consistent with the explicit Owner preservation rule, but implementation still requires the normal Owner-approved code-change workflow.  
**Exact next action:** remove automatic pruning from backup creation in a reviewed change, then run isolated preservation tests.

