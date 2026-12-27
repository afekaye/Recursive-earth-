# Mount identity ABI v4, cross-directory journal integration and root-gate migration

**Status:** isolated prototype extension and source-call-site classification; not production integration, not power-loss qualification, and not cycle acceptance.  
**Parent:** PR #344 exact head `91e66ae8adc4ab6b0e2b9df3194da617f5284e90`.  
**Branch:** `agent1/cross-dir-mount-identity-v4-20261227`.

## 1. What changed in this continuation

The cross-directory prototype now uses a mount-bound journal/receipt schema:

- Journal/receipt `format_version: 2`.
- A mandatory caller-supplied `mount_epoch` UUID and the root journal authority's `root_mount_id_unique` are covered by the canonical journal and receipt digests.
- Each participant record uses `identity_version: 4` and persists `mnt_id_unique` as a decimal string alongside device, inode and mode.
- Participant identity is read from the already-open child directory capability through `requireNativeMountIdentityV4()`; unsupported or invalid `STATX_MNT_ID_UNIQUE` fails closed.
- Recovery requires the journal epoch to equal the trusted epoch supplied to the coordinator, compares the retained root authority's current unique mount ID, and reopens each participant to compare its current unique mount ID with the persisted value.
- Stage and target participants must match both device ID and unique mount ID. Same-device bind mounts are not treated as rename-compatible.
- Completion receipts inherit the exact v2 journal participant identities and epoch, so historical receipt validation uses the same mount checks.

No v3 fallback is permitted for this cross-directory path.

## 2. Restart and epoch policy — explicit limits

The coordinator requires a caller-supplied trusted epoch. The intended contract is:

1. The epoch is stable across service-process restarts within one OS boot and mount namespace.
2. It changes on reboot or when the service's trusted mount-namespace epoch changes.
3. A mismatch blocks recovery before participant publication, retains the root journal and all participant evidence, and reports an uncertain outcome.
4. The unique mount ID is compared only within that epoch. It is not represented as a globally persistent or reboot-stable identifier.

The repository does **not** yet provide a production boot-identity provider or prove that a launcher supplies a trustworthy boot epoch. The current tests use an explicit fixed test epoch across separate child processes and a different epoch to prove fail-closed behavior. This qualifies the coordinator's epoch contract, not the production source of that epoch.

Format-v1 cross-directory journals/receipts are not silently upgraded. They fail schema validation under the v2-only coordinator. Because this branch is a prototype and no production path is wired to it, no live data is migrated. Before any production adoption, inventory existing v1 artifacts and define a separately authorized, evidence-preserving migration/reconciliation plan. Do not delete, rewrite or reinterpret old receipts automatically.

## 3. Bind-mount qualification

A capability-gated test now accepts `RE_BIND_MOUNT_IDENTITY_ROOT`, containing pre-provisioned `source/` and `bind/` directories that are two bind-mounted views of the same filesystem. It asserts equal device IDs and different valid ABI-v4 unique mount IDs.

The native Linux descriptor workflow provisions a temporary same-filesystem bind mount with `sudo mount --bind` and passes its fixture path to the test. The workflow step fails if mount setup or the v4 distinction assertion fails; it does not convert a privileged setup failure into a pass. The test remains locally skippable when no fixture is provided, so only the exact-head CI job with the fixture provisioned counts as bind-mount qualification. Exact-head PR #345 commit `65d8d6fecc71bbf2391f4faa7901349d35c8331e` passed the qualification: 13 tests, 13 passed, 0 failed, 0 skipped. The same job also passed systemd isolation.

## 4. Cross-directory coordinator call-site status

Source snapshots and observed responsibilities:

| Source | Blob | Current role | Mount/root-gate status |
|---|---|---|---|
| `server/nativeCrossDirectoryTransactionCoordinator.ts` | Parent prototype blob `ddde709fcd28451b9850be6d6e693cd9286f1f00` | Root journal, participant locks, cross-directory publish/recovery and consistent-read callback | This branch adds v2 mount-bound prototype schema; still not wired into RecursiveEarthStore production lifecycle |
| `server/receiptArchive/nativeCapability.ts` | `1c2338875032626bf4761c3019ab9952134c3c86` | Descriptor capability and optional ABI-v4 mount identity method | Strict helper exists; legacy v3 directory capability shape remains possible generally; cross-directory coordinator explicitly requires v4 |
| `server/nativeStoreTransactionCoordinator.ts` | `f08dcab07e5e885fe2d00039a0cba885a126b724` | Per-directory transaction journal and recovery | Still directory-local; no shared root transaction context or mount-v4 participant journal |
| `server/store.ts` | `916fbb48c1c2620d4683f6880b342c0a96873e5d` | Canonical store construction, load, persistence, backup, audit, restore and public mutations | Constructs separate per-directory coordinators; does not construct the cross-directory coordinator; direct path fallback remains |
| `server/backupManager.ts` | `f40706a3c5bece5a1fa2f69c2bb07a64070c1a95` | Backup, restore, quarantine, staging, archive, cleanup and audit archive | Mixed path/native operations; optional single-directory coordinator does not prove root participation |
| `server/receiptArchive/ownerProofLifecycle.ts` | `2b933ce5fbce7e4bc9ddebb42bff32fe3f0ecc33` | Owner proof reserve/consume/effect receipt and recovery | Optional `NativeStoreTransactionCoordinator` is directory-local; no root transaction context |
| `server/receiptArchive/nativeReceiptOutboxDrainer.ts` | `c87de91ac8c7abfdfe20a5f37c77dd9683adfd22` | Remote archive append/readback and acknowledgement persistence port | Remote I/O is correctly a separate phase, but the supplied acknowledgement persistence adapter is not proven to share the root gate |
| `server/receiptArchive/nativeJournaledDeletion.ts` | `4efff38d6572dc36141725aa2d2f295fe4b0a53f` | Per-directory delete intent, tombstone and receipt | Directory-local lock and v3 entry identity; no root transaction context or mount-v4 binding |
| `server/supabaseSync.ts` | `1bf604911f37536ef8a26e29f62cb3457dc7edce` | Remote Supabase hydration/projections | Network work must remain outside local filesystem locks; durable local intent/result integration remains to be classified |

## 5. Root-gate classification by subsystem

### A. RecursiveEarthStore

Observed in `server/store.ts`:

- Constructor (around lines 1988–2055) opens store, backup, quarantine, audit and displaced-checkpoint directories separately; creates separate `NativeStoreTransactionCoordinator` instances for store, backup, audit and displaced checkpoints; and invokes separate recovery before `loadFromDisk()`.
- `loadFromDisk()` (around line 2200) selects primary and fallback state through a mixture of native helper and direct path reads.
- `readNativeStoreFile`, `publishNativeStoreFile`, `removeNativeStoreFile`, `restoreNativeStoreFile`, `persistToDiskWithNative` and `persistToDisk` (around lines 2904–3075) are persistence seams. The non-native path still uses direct `fs.readFileSync`, `fs.unlinkSync` and directory fsync.
- `createPreOperationBackup` (around line 2152) and many mutation methods invoke it before persistence. The state mutation and backup publication are not proven to share one root transaction.
- `enforceAuditRetentionWithArchival`, `archiveOverflowAuditEntries`, `archiveDisplacedCheckpointRecords`, and restore/checkpoint methods need one root transaction context spanning the primary state and all affected archive participants.
- Public read methods are not all automatically root-gated merely because the store has per-directory coordinators. The public symbol index remains a classification aid; each method body/call graph must be classified as coherent disk read, persistent mutation, in-memory-only operation, lifecycle, or external operation.

**Migration requirement:** constructor startup recovery, state selection, state persistence, `.last-good`, pre-operation backups, restore/rollback, audit archive, displaced checkpoint archive and all governed public readers/writers must use one predeclared root context. No path movement is authorized or required.

### B. Backup and restore

Observed in `server/backupManager.ts`:

- `atomicWriteFile`, `reconcileAtomicWrite`, `quarantineCorruptFile`, `createBackupBundle`, `listBackupManifests`, `verifyBackupRestorability`, `readVerifiedBackupState`, `recoverStateFromBackups`, `cleanupAbandonedStagingDirs`, encrypted restore staging and both audit/displaced archive operations contain direct path-based reads, writes, renames, unlink, mkdir or recursive cleanup.
- Optional `NativeReceiptDirectoryCapability` and `NativeStoreTransactionCoordinator` arguments are not a substitute for the global root context.
- Restore and cleanup paths must not delete or discard a stage/archive after an uncertain publication or recovery outcome.

**Migration requirement:** pass a branded root context into every helper that touches governed participants; use descriptor-relative operations only; preserve all current paths; keep external decryption isolated and outside the filesystem lock while committing verified results under a durable intent/root transaction.

### C. Audit and archive

- Audit retention currently calls the backup manager's archive helper using its own audit participant/coordinator.
- Archive index/chunk reads and writes, displaced archive + manifest publication, and primary state generation changes are not yet one cross-directory transaction.
- Readers of audit summaries, archived entries, archive indexes and chunks must acquire the same root gate before choosing a generation.

**Migration requirement:** root transaction for archive chunks + index + primary audit state; root-gated read path; bounded archive validation; no cleanup of displaced artifacts until separately authorized.

### D. Owner proof

- `NativeOwnerProofLedger` uses its own directory capability and optional directory-local transaction coordinator.
- `reserveAndIssue`, `consume`, effect receipt and recovery are durable at that directory boundary, but the proof reservation/consumption, protected local effect, and durable receipt are not yet proven to share the cross-directory root authority.
- The encrypted staged-import restore route is not evidence that every privileged/destructive route is gated.
- `pending_unknown` remains the required state for an ambiguous effect/receipt boundary; timeout is not proof of non-application and must not enable replay.

**Migration requirement:** route proof reservation/consumption + local protected effect + receipt through one root transaction where they share a local durability domain. For remote effects, persist an operation intent, perform network I/O outside the root lock, and reconcile idempotently with `pending_unknown` preserved.

### E. Receipt outbox

- `NativeReceiptOutboxDrainer` calls a remote archive append, performs exact readback, then invokes an abstract `commitAcknowledgement` persistence port.
- The drainer must not hold the root lock during remote append/readback.
- The concrete persistence port must acquire the root gate, compare the durable outbox entry against the exact acknowledgement, and commit outbox removal + acknowledgement evidence atomically. The current source inventory does not prove this adapter wiring.

### F. Journaled deletion

- `NativeJournaledDeletion` has its own directory lock, intent, tombstone and receipt. It currently validates v3 entry identity.
- Deletion affecting a governed root participant must be nested in the already-held root context; it must not acquire root after participant lock or independently reacquire the root.
- Mount-sensitive deletion participants must be v4-bound. Ambiguous tombstones and receipts remain evidence; no cleanup is authorized.

### G. Supabase and other external operations

- Supabase hydration/projection and remote archive calls must not occur while holding a local root/participant lock.
- Persist a bounded local intent before external dispatch where required; after remote response, reacquire the root context and compare against the exact intent before recording the result.
- Unknown outcomes remain unknown. No database/Supabase operation is part of this PR.

## 6. Required root transaction API before broad migration

The current prototype's `commit()` and exclusive `withConsistentRead()` are not enough to retrofit every helper safely. Required API shape:

- `withRootTransaction(participants, callback)` acquires the root lock first, opens and validates all named participants, and locks them in canonical bytewise order.
- Callback receives a branded, non-forgeable context bound to this coordinator and this exact participant set.
- Nested helpers must accept and validate the existing context. They may not reacquire the root lock or dynamically extend the participant set.
- Read callbacks use the same exclusive gate initially; shared-read optimization is deferred.
- Context cannot escape callback, be retained for later use, or cross an asynchronous/network boundary.
- Participant locks release in reverse order, root lock last. Any uncertain durability/close/unlock state poisons the coordinator until fresh-process reconciliation.
- A static source check must enumerate direct path-based readers and mutators in governed storage modules and fail when new bypasses are introduced.

## 7. Migration order and acceptance gates

1. Supply and independently validate the production boot-epoch provider; do not use a process-random epoch.
2. Run bind-mount identity qualification on a privileged Linux runner; skipped is not passed.
3. Add v4 participant identity to all cross-directory journals and receipts and test mismatch preservation.
4. Define an explicit v1 artifact migration/reconciliation plan before any production adoption; no silent fallback or automatic rewrite.
5. Add the branded root transaction context and nested participant rules.
6. Migrate store constructor/recovery/load/persist, `.last-good`, backup/restore, audit archive and displaced checkpoint paths without moving data.
7. Migrate Owner proof, receipt outbox acknowledgement persistence and journaled deletion; keep remote I/O outside the lock.
8. Complete line-level call graph classification for every public store method and direct filesystem operation.
9. Add static bypass tests, deterministic multi-process races, crash/fresh-process recovery at every publication/receipt/unlink/fsync boundary, mount mismatch tests and lock-order stress.
10. Obtain an actual independent review from a distinct authenticated collaborator on the exact final head.

## 8. Remediation and project progress

No new remediation IDs are created and no existing ID is closed by this prototype. Last recorded states remain:

- RE-092 — open: ignored pre-operation backup failures.
- RE-255 — open: Owner-claim backup/durable persistence handling.
- RE-256 — open: public bootstrap metadata disclosure.
- RE-257 — open: ephemeral session-signing-key fallback.
- RE-258 — open: historical ID ambiguity/collision; preserve existing IDs, no reassignment/reuse.
- RE-354 — partial containment only; not closed.
- RE-004 — branch protection status unverified; no setting changed.

These items were not revalidated or remediated in this code-only continuation. Their status is carried forward, not represented as new evidence.

Accepted cycles remain **162/500 (32.4%)**, through last accepted numbered Cycle **219**. No ledger append or acceptance occurred. Whole-platform completion remains **NOT MEASURED**. Audit/documentation and prototype code are not counted as accepted cycles or as whole-platform completion.

## 9. Safety and non-claims

No merge, rebase, force-push, production path migration, production deployment, database/Supabase operation, backup deletion, protected-data/permission/secret change, RECOIN transaction, ledger append or automation change occurred. PR #320–#325 and all other existing histories remain untouched.

This branch does not claim kernel-atomic predecessor CAS, production boot-epoch provenance, bind-mount qualification pass, power-loss qualification, universal root-gate adoption, or genuine Agent 2 review.


## 10. Direct path call-site classification snapshot

The following line references were re-read from the source blobs recorded above. They are concrete migration targets, not a claim that every helper should hold a root lock for its entire lifetime.

### `server/store.ts` — 28 observed direct filesystem calls

| Lines | Method / path | Classification and required action |
|---:|---|---|
| 2206, 2214, 2738 | `loadFromDisk` | Primary and `.last-good` existence/read selection; root-gated coherent reader required before state selection |
| 3049, 3053, 3064–3066 | `persistToDisk` fallback helpers | Path stat/read/unlink/dir-fsync; replace with descriptor-relative root-context operations or keep only as an explicitly disabled legacy adapter |
| 10044–10050 | `getBackupStatusSnapshot` | Disk existence/size observations; must read one root-gated generation or return explicitly advisory metadata |
| 10184 | `removeStagedImportDirectory` | Recursive cleanup; require exact staged-import ownership/identity and a root context; preserve on uncertain restore |
| 10290 | `previewEncryptedBackupImport` | Creates staging directory; classify as a participant-creation operation under root authority |
| 10436–10562 | `confirmEncryptedBackupRestore` | Reads prior state, staged payload and post-commit readback; root-gate snapshot and publication/receipt contract required |
| 10698–10715 | `confirmEncryptedBackupRestore` rollback | Reads restored state and recursively removes primary/`.last-good` on rollback; must use pinned identities and durable rollback/reconciliation, never path-only deletion |

The other public store methods that call `persistToDisk()` are mutation entry points, not independent transaction implementations. They must either pass an existing root context through to persistence and pre-operation backup helpers or be explicitly classified as memory-only. A boolean return from `persistToDisk()` is not proof that a preceding backup and the state generation committed together.

### `server/backupManager.ts` — 46 observed direct filesystem calls

| Lines | Function / path | Classification and required action |
|---:|---|---|
| 43–105 | `readRegularFileNoFollow`, `hashFileSha256Sync` | Path-based file open/read/hash helpers; descriptor-pinned no-follow reads are safer than ordinary paths but still need a retained participant capability and root-generation context for governed files |
| 185–239 | `reconcileAtomicWrite` | Path-based target reconciliation; result is advisory and cannot authorize retry without root transaction intent |
| 267–328 | `atomicWriteFile` | mkdir/temp write/rename/directory fsync; replace for governed files with root-context stage and publish |
| 513–553 | `quarantineCorruptFile`, quarantine listing | Quarantine directory creation, source read/rename/unlink and metadata reads; quarantine publication and source-state update must be one root transaction |
| 585–616 | stale backup artifact cleanup | Deletes archive/manifest paths; no deletion until exact ownership, generation and durable intent are established under root gate |
| 624–719 | `createBackupBundle` | Backup archive/manifest publication; must commit with the state generation it represents |
| 720–790 | manifest listing and restorability verification | Reader must observe archive + manifest from one root-gated generation |
| 928–951 | temporary verification directory | Ephemeral verification staging; outside persistent root participants only if isolated under a private temp root and cleanup is ownership-bound |
| 1062–1114 | `readVerifiedBackupState`, `recoverStateFromBackups` | Manifest/archive and `.last-good` selection; root-gated coherent read required; no automatic fallback on uncertainty |
| 1167–1231 | `cleanupAbandonedStagingDirs` | Enumerates and recursively removes staging paths; destructive cleanup must be a separate evidence-backed protocol and must preserve unknown/unowned entries |
| 1403–1787 | `decryptAndVerifyEncryptedBackupInIsolation` | Private temporary plaintext staging and cleanup; cryptographic work stays outside root lock, but staged import publication/consumption must re-enter the root transaction |
| 2029–2175 | `archiveOverflowAuditEntries` | Audit chunk/index publication and readback; must share the root transaction with primary audit state |
| 2259–2266 | archived audit chunk reads | Reader must acquire the same root gate before selecting index/chunk generation |
| 2285–2304+ | `archiveDisplacedCheckpointRecords` | Displaced archive/manifest creation; must be atomic with the primary checkpoint metadata it represents |

### Other governed native modules

| Module | Current boundary | Required migration |
|---|---|---|
| `ownerProofLifecycle.ts` | Native descriptor-backed records; optional single-directory `NativeStoreTransactionCoordinator` for local effect + receipt | Accept a branded root context; reserve/consume/effect/receipt in one transaction or a durable idempotent external-effect reconciliation protocol |
| `nativeReceiptOutboxDrainer.ts` | Remote archive append + exact readback + abstract acknowledgement persistence callback | Keep network outside lock; require persistence adapter to atomically compare exact pending entry and commit acknowledgement/outbox state under root context |
| `nativeJournaledDeletion.ts` | Per-directory journal/tombstone/receipt with v3 entry identity | Require pre-held root context for governed deletion; version participant identity to v4; no nested root reacquisition; preserve uncertain tombstones |
| `nativeStoreTransactionCoordinator.ts` | Single-directory journal and participant lock | Retain for isolated/non-governed paths only or adapt to an existing root context; it cannot be an independent authority for a shared generation |

These inventories are source-based and bounded to the cited blobs. They are not a full transitive call graph: callers, wrappers, asynchronous route handlers and all public method bodies still need line-by-line classification and bypass tests before any claim of universal root-gate coverage.
