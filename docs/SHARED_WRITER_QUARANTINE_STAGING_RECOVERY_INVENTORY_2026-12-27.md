# Shared writer and recovery-path inventory — 27 December 2026

## Purpose and scope

This is a source-backed continuation inventory on top of PR #379. It is deliberately an audit/design artifact, not a claim that the remaining persistence paths have been migrated. PRs #376–#379 are unchanged. No runtime behavior, data path, production configuration, or protected record is changed by this document.

Inspected source baseline: PR #379 HEAD `4ed106e9dbd552bdca3e54972f0dd2ea12c739a5`.

## Verified call-path findings

### 1. Corruption quarantine

- `server/store.ts`, `loadFromDisk()`: when the primary state is corrupt, calls `quarantineCorruptFile(...)` with retained source-store and quarantine directory capabilities.
- `server/backupManager.ts`, `quarantineCorruptFile()`: native mode calls `quarantineNativeBackupFile(sourceDirectory, sourceName, quarantineDirectory, filename, ...)`, then separately calls `publishNativeBackupFile()` for the `.meta.json` record.
- The function currently accepts the two directory capabilities but no shared `NativeStoreTransactionCoordinator`; therefore this cross-directory mutation is not visibly enclosed by the primary-root global writer fence in this call path.
- The payload move and metadata publication are distinct durable operations. A crash between them can leave a quarantined payload without its metadata record. The existing helper's exact guarantees need to be retained and extended, not replaced by pathname fallbacks.

### 2. Encrypted import staging and cleanup

- `server/store.ts`, `previewEncryptedBackupImport()`: creates the native staging root with `fs.mkdirSync(...)`, obtains a retained staging directory capability, then calls `decryptAndVerifyEncryptedBackupInIsolation()`.
- `server/backupManager.ts`, `decryptAndVerifyEncryptedBackupInIsolation()`: creates the per-import directory with `fs.mkdtempSync()`, writes decrypted state and metadata with pathname-based `atomicWriteFile()`, and hashes the staged file by pathname. Supplying `stagingDirectoryCapability` currently affects cleanup, but does not make the creation and writes descriptor-relative.
- `cancelStagedEncryptedImport()`, expiry pruning and restore-finally cleanup use `removeStagedImportDirectory()`; native cleanup is descriptor-relative through `removePinnedDirectoryTree()`. The cleanup entry points are not visibly wrapped in a shared primary-root writer scope.
- `cleanupAbandonedStagingDirs()` has a descriptor-capability branch, but its direct call sites and cross-process exclusion still require inventory.

### 3. Backup verification and recovery

- `verifyBackupRestorability()` updates `last_verified_at` and `last_verification` in the manifest. In native mode it uses `nativeTransactions.commit()` when supplied; it is a writer operation, not a read-only snapshot.
- `RecursiveEarthStore.verifyBackupById()` passes the backup transaction coordinator, but the verification's manifest/archive reads and isolated temporary reconstruction occur before the manifest commit. They need one writer-scoped operation so another backup writer cannot replace the generation between those phases.
- `readVerifiedBackupState()` calls the mutating verifier, then reopens the manifest and archive for consumption. It rechecks the archive digest, which is useful, but the whole recovery selection/consumption sequence is not one shared snapshot.
- `recoverStateFromBackups()` reads `.last-good`, enumerates manifests, then consumes candidate archives. Its current `listBackupManifests(backupDir)` call omits the optional native directory argument, even though the recovery function receives `nativeDirectory`. This is a concrete native-mode enumeration gap to resolve with tests before changing behavior.
- Startup invokes recovery from `RecursiveEarthStore.loadFromDisk()` after the initial per-domain recovery calls. Primary, backup and quarantine roots therefore need a coordinated recovery-read contract, not merely a wrapper around one directory.

### 4. Coordinator API limitation

- `server/nativeStoreTransactionCoordinator.ts` exposes `commit()`, `recover()` and `runWithConsistentReadSnapshot()`.
- Its global-first helper `withGlobalWriterFence()` is private. There is no public arbitrary-operation writer scope for descriptor-relative mutations such as quarantine moves or staging-directory lifecycle operations.
- A public writer-scope API must define global-root-before-domain-lock ordering, same-process re-entrancy, nested coordinator calls, read-snapshot exclusion, poison/retention on uncertain post-mutation failures, unlock failure handling, and how callbacks avoid recursively calling `commit()` while holding a non-reentrant local lock. Do not expose a naive callback wrapper until those semantics and both lock orderings are tested.

### 5. Other persistence domains requiring explicit migration inventory

The PR #379 tree contains separate implementations for:
- Owner proof/key registry/target-set: `server/receiptArchive/ownerProofKeyRegistry.ts`, `ownerProofTargetSetV3Ledger.ts`, and related lifecycle/administration modules. The v3 ledger receives a coordinator and commits lifecycle records through it, but its descriptor reads occur outside a demonstrated cross-domain snapshot.
- Receipt archive/outbox and drainer: `server/receiptArchive/nativeReceiptArchive.cjs`, `receiptOutbox.ts`, and `nativeReceiptOutboxDrainer.ts`.
- Participant journals and resolver: `nativeParticipantJournalStore.ts` and `nativeParticipantResolver.ts`.
- Lease history: `server/innovationEngine/canonicalLeaseHistory.ts`.
- Emergency-stop outbox: `server/innovationEngine/canonicalEmergencyStopOutbox.ts`.
- Global transaction coordination and journaled deletion: `nativeGlobalTransactionCoordinator.ts` and `nativeJournaledDeletion.ts`.

The presence of these modules is not evidence that every read and write path participates in the primary store fence. Their constructors, coordinator identities, read call sites, mutation call sites, and crash-recovery ordering must be mapped individually.

## Proposed safe implementation sequence

1. Add a narrowly defined shared writer-scope primitive to the existing coordinator, after specifying non-reentrant callback semantics and proving primary/non-primary and nested coordinator lock ordering. Do not instantiate a second global coordinator.
2. Migrate native quarantine as a recoverable cross-directory operation. Preserve the source until destination payload identity/digest and a durable quarantine receipt/metadata record are proven. Recovery must reconcile payload-only, receipt-only and ambiguous states without deleting evidence.
3. Replace native staging pathname creation/write/hash with descriptor-relative create-new operations under the shared writer scope. Bind the stage directory, payload, metadata, digest and stage ID; retain uncertain stages for Owner reconciliation.
4. Move expiry/cancel/abandoned-stage cleanup behind the same fence and exact descriptor identity checks. Cleanup must be idempotent and must never prune recovery-held stages.
5. Make backup verification a writer-scoped generation operation. Read and verify the exact manifest/archive generation, construct the verification report, and publish the updated manifest with an expected-predecessor CAS under one scope. Preserve archive bytes and fail closed on uncertain publication.
6. Route recovery manifest enumeration and candidate consumption through one coordinated read snapshot. Correct the omitted native directory argument only with tests for native and legacy modes.
7. Inventory and migrate every Owner-proof/key-registry/target-set, receipt archive/outbox, participant journal, lease-history, emergency-stop and other cross-domain reader/writer. Add mixed-generation, both-order lock, successor-progress, SIGKILL/fresh-process recovery, poison-retention and unlock-failure tests at exact PR head.

## Explicit non-claims and gates

- This document does not implement the sequence above and does not establish production-wide writer or reader consistency.
- No CI run or test result is claimed for this documentation-only change.
- PRs #376–#379 remain OPEN / DRAFT / UNMERGED; do not rebase, merge, force-push or rewrite their histories.
- Genuine independent Agent 2 collaborator review and Owner acceptance remain outstanding.
- Supabase production remains read-only. No production writes, migrations, deployments, secrets/permissions changes, protected-data changes, backup deletion or RECOIN transactions.
- Accepted-cycle progress is not changed by an audit document; whole-platform development/completion remains unmeasured.
