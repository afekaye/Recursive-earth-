# Broker namespace race qualification and root-gate call-site inventory

**Status:** isolated implementation/test continuation; not production integration or cycle acceptance.  
**Parent:** PR #338 exact head 7dbdf69a91d02dbf3364dc53646b0b89a1267c5c.  
**Branch:** agent1/broker-namespace-race-root-gate-inventory-20261227.

## 1. What this change implements

Adds a deterministic two-process test for the documented **exclusive broker-owned namespace** threat model:

- The archive service runs under a dedicated system UID.
- The application/plugin actor runs under a different UID.
- The service opens the participant through the descriptor-relative native capability, asserts the service-private directory, acquires the participant lock, pins the expected predecessor, and validates the name-to-inode mapping.
- The service signals a FIFO barrier after the final userspace identity check and before the pinned move.
- A second OS process running as the application/plugin UID attempts to rename its own replacement file over the target at that exact barrier.
- The attempt must fail because the target directory is not writable/readable by the application UID; the source replacement must remain intact.
- The service is released, moves the pinned original to a retained tombstone, syncs the participant, and verifies the tombstone bytes.

No sleeps or probabilistic scheduling are used. The test explicitly proves the service-UID separation assumption rather than claiming the participant flock itself blocks hostile namespace writes.

### Exact artifacts

- tests/native/native_dirfd_broker_namespace_race_test.c
- tests/native/qualify_broker_namespace_race.sh
- .github/workflows/native-dirfd-capability.yml — invokes the new qualification.

### Security limits of this proof

This is **not** a kernel-atomic inode CAS proof. It proves only that a process running as a distinct, unprivileged application/plugin UID cannot mutate the service-owned participant at the critical barrier.

It does not protect against:
- another process running as the service UID;
- a process with root/CAP_DAC_OVERRIDE/CAP_FOWNER or equivalent privileges;
- an inherited writable directory descriptor passed outside the broker;
- another writer path that bypasses the service/broker boundary.

Production adoption therefore requires exclusive service-UID ownership, no descriptor leakage, no privileged bypass actor in the threat model, and all storage mutations routed through the broker. If these conditions cannot be enforced, strict predecessor-CAS operations remain unsupported. The flock lock is cooperative coordination, not a DAC/security boundary.

## 2. Current root-gate integration status — source inventory

The source inventory below was taken from the PR #338 parent branch, not from production main. Blob SHAs are recorded so this snapshot can be reproduced.

| Source | Blob SHA | Observed responsibility | Root-gate status |
|---|---|---|---|
| server/store.ts | 916fbb48c1c2620d4683f6880b342c0a96873e5d | Store construction, recovery, state load, persistence, backups, audit, Owner proof, imports and public state methods | Not globally gated |
| server/nativeStoreTransactionCoordinator.ts | f08dcab07e5e885fe2d00039a0cba885a126b724 | Single-directory transaction journal, lock, commit/recovery, deletion receipts | Per-directory lock only |
| server/nativeCrossDirectoryTransactionCoordinator.ts | ddde709fcd28451b9850be6d6e693cd9286f1f00 | Root journal, root lock, participant locks, cross-directory publish and consistent-read API | Prototype; not wired into store |
| server/backupManager.ts | f40706a3c5bece5a1fa2f69c2bb07a64070c1a95 | Backup, restore, quarantine, archive, import staging, cleanup, audit archive | Mixed path/native; not globally gated |
| server/receiptArchive/nativeCapability.ts | bfa5d89fdd28752277722e1e24b1abcebc53cb99 | Descriptor-relative capabilities and per-directory lock surface | No root transaction context in interface |
| server/receiptArchive/nativeJournaledDeletion.ts | 4efff38d6572dc36141725aa2d2f295fe4b0a53f | Journaled delete, tombstone and receipt | Per-directory lock only |
| server/receiptArchive/ownerProofLifecycle.ts | 2b933ce5fbce7e4bc9ddebb42bff32fe3f0ecc33 | Owner proof reserve/consume/effect receipt/recovery | Optional single-directory transaction coordinator |
| server/receiptArchive/nativeReceiptOutboxDrainer.ts | c87de91ac8c7abfdfe20a5f37c77dd9683adfd22 | Receipt archive append/lookup and local acknowledgement | Abstract persistence port; root-gate participation not proven |
| server/receiptArchive/nativeBackupOperations.ts | bfa04e8ab8e0fcb67a4e39e3300dcb357026a238 | Native backup file publish/read/quarantine | Capability-local; root-gate participation not proven |
| server/supabaseSync.ts | 1bf604911f37536ef8a26e29f62cb3457dc7edce | Remote Supabase projections and hydration | Must run outside any local root lock |

### Store construction and startup recovery

At RecursiveEarthStore.constructor (parent source lines 1988–2055):

- Native capabilities are opened separately for store, backup, quarantine, audit archive and displaced checkpoint directories.
- Separate NativeStoreTransactionCoordinator instances are constructed for store, backup, audit and displaced checkpoint directories.
- Startup invokes each coordinator's recover() separately and then loadFromDisk().
- There is no single root coordinator that holds one root lock while recovering every participant as one coherent generation.
- loadFromDisk() selects state after the separate recoveries; this is not equivalent to one root-gated cross-participant snapshot.

### Store persistence and path fallback

At persistToDiskWithNative and persistToDisk (parent source lines 2986–3075):

- Native store writes call the store-directory coordinator's commit(entries).
- The primary state file and .last-good file are one single-directory transaction, not one root transaction with backup/audit/displaced participants.
- The non-native fallback captures and restores paths using direct fs.lstatSync, fs.readFileSync, fs.unlinkSync, fs.openSync and directory fsync.
- readNativeStoreFile, publishNativeStoreFile, removeNativeStoreFile and restoreNativeStoreFile are internal mutation/read seams that need an explicit root transaction context.

### Backup/restore and audit archive

server/backupManager.ts contains path-based fallbacks and optional native capability arguments. Relevant exported operations include:

- atomicWriteFile, reconcileAtomicWrite, quarantineCorruptFile;
- createBackupBundle, listBackupManifests, verifyBackupRestorability, readVerifiedBackupState, recoverStateFromBackups;
- cleanupAbandonedStagingDirs;
- decryptAndVerifyEncryptedBackupInIsolation;
- archiveOverflowAuditEntries, readAuditArchiveSummary, readArchivedAuditEntries;
- archiveDisplacedCheckpointRecords.

Direct filesystem operations remain in these paths, including directory creation, archive/manifest reads and writes, rename, unlink, staging directory creation and cleanup. Supplying a NativeReceiptDirectoryCapability or NativeStoreTransactionCoordinator does not by itself prove participation in the cross-directory root gate.

### Owner proof, archive outbox and deletion

- NativeOwnerProofLedger uses a directory capability and an optional NativeStoreTransactionCoordinator; reserve, consume, effect receipt, local effect commit, status and recovery all require classification under a shared root context.
- NativeReceiptOutboxDrainer calls an abstract commitAcknowledgement persistence port. The actual port implementation must be found and gated; the drainer must not hold a root lock across the remote archive call.
- NativeJournaledDeletion acquires its own directory lock. Its journal, tombstone and receipt must be nested under the root gate if its participant shares the same governed state generation.
- Native backup operations and directory cleanup likewise need to receive a transaction context, not independently reacquire the root gate.

### Public store read/write method inventory

The store has a large public API surface. Key read groups include identity/user lookups, policy and sector/descendant reads, quantum/session reads, connection/governance snapshots, audit/archive reads, telemetry, actor isolation, IP protection, ecosystem snapshots, RECOIN and wallet reads, and encrypted backup/import previews.

Key mutation groups include owner claim/auth/session revocation; user, policy, sector and descendant updates; reverse-engineering and experiment records; connection channel registration/status; audit/security events; hydration conflict resolution; Supabase hydration commit; anti-RE policy; IP exception and ecosystem configuration; checkpoint and balance records; RECOIN/wallet/ledger methods; staged import and restore commits; backup retention and archive maintenance.

This inventory is a classification starting point, not a claim that every one of the 10,762 store lines has been exhaustively enumerated. Each concrete public method and each direct filesystem call still needs a line-level inventory and tests proving that it either:
1. receives an already-held root transaction context;
2. is strictly in-memory and cannot read or mutate governed on-disk participants; or
3. is an external/network operation executed outside the root gate after durable local intent/receipt rules.

## 2A. Exhaustive store symbol index

The public RecursiveEarthStore method-symbol index and path-based filesystem call-site list are recorded in [ROOT_GATE_STORE_METHOD_INDEX.md](ROOT_GATE_STORE_METHOD_INDEX.md). It is tied to the exact store.ts blob SHA above and includes all public class method declarations found by the source scan. The symbol index does not by itself classify every method's runtime behavior; each method must still be verified against its body and call graph before migration.

## 3. Required root-gate API and lock protocol

The current NativeCrossDirectoryTransactionCoordinator.withConsistentRead() and commit() APIs are not a complete integration by themselves. The next implementation seam should be an explicit transaction context:

- withRootTransaction(participants, callback) acquires root lock first, then all participant locks in canonical sorted order, and passes a branded, non-forgeable context.
- withConsistentRead(participants, callback) initially uses the same exclusive root lock; shared-read optimization is deferred.
- Nested helpers accept the context and assert that their participant is in the predeclared set. They must not reacquire locks or dynamically extend the lock set.
- Native destructive/publish methods that participate in a root transaction require an opaque transaction capability bound to the coordinator and locked participants.
- The root context must not escape the callback, cross an async/network boundary, or be stored for later use.
- On uncertain durability or close/unlock failure, keep the coordinator poisoned until fresh-process reconciliation; do not release evidence by cleanup.

Lock order is invariant: root first, participants sorted; unlock participants in reverse order, root last. No code path may acquire root while holding a participant lock.

## 4. Migration plan with concrete gates

1. **Phase A — broker boundary:** land the deterministic distinct-UID barrier test and ensure the archive service's runtime credentials and IPC enforce that only the broker UID owns the participant namespace. Verify no writable descriptor is handed to app/plugin processes.
2. **Phase B — ABI v4:** add STATX_MNT_ID_UNIQUE to C identity structs, statx mask validation, Node-API BigInt serialization, TypeScript metadata, journal/receipt schemas and golden tests. No v3-to-v4 silent downgrade. The mount ID is a live kernel/mount-namespace identity, not a reboot-stable identifier.
3. **Phase C — root context:** add a branded root transaction context to the cross-directory coordinator and require it at all participant mutation/read seams.
4. **Phase D — store:** migrate constructor recovery, loadFromDisk, persistToDisk, pre-operation backups, state import/restore, audit archive and displaced checkpoint paths.
5. **Phase E — archive/Owner:** migrate receipt append/ack, archive compaction/pruning, Owner proof reserve/consume/effect receipts, journaled deletion, backup quarantine and cleanup.
6. **Phase F — direct-path elimination:** use static checks to reject direct fs.rename/unlink/rm/mkdir/writeFile mutations in governed storage modules except explicit test adapters. Inventory all readers that can observe a multi-file generation.
7. **Phase G — crash and race proof:** deterministic two-process UID-boundary test; adversarial same-UID/root writer negative threat-model tests; syscall fault injection; fresh-process recovery at each journal/receipt/fsync boundary; mount identity/bind-mount tests; production addon compiled without test hooks.
8. **Phase H — independent review:** a distinct human reviewer must inspect the exact final head, tests, threat model and root-gate bypass inventory. A review authored by repository owner afekaye is not independent Agent 2 evidence.

## 5. Mount identity ABI v4 remains a separate implementation gate

The current native metadata ABI is v3 and serializes device/inode/size/timestamps. This branch does not yet change that ABI. The next ABI commit must use statx(AT_EMPTY_PATH, STATX_MNT_ID_UNIQUE) on pinned descriptors, require the corresponding returned mask bit, expose mntIdUnique as JavaScript BigInt and carry explicit validity/ABI version flags.

Bind-mounted views of the same device must be distinguished where the kernel supports unique mount IDs. If STATX_MNT_ID_UNIQUE is unavailable, operations that require mount uniqueness must return unsupported, not fall back to st_dev. The ID is not reboot-stable; recovery must re-open and validate the current mount epoch according to a defined journal policy.

## 6. Acceptance and safety boundaries

- This branch adds a test of the broker-owned namespace threat model and a source inventory; it does not claim arbitrary same-UID adversarial protection.
- It does not implement a kernel syscall or generic kernel-atomic predecessor CAS.
- It does not yet implement ABI v4 or wire the root coordinator into production store/backup/Owner call sites.
- Existing PR heads/history are preserved. No merge, deployment, production database/Supabase operation, backup deletion, protected-data/permission/secret change or RECOIN transaction.
- No ledger append, cycle acceptance, new remediation ID or remediation closure.
- All ambiguous journals, receipts, tombstones and backups remain preservation-first.
