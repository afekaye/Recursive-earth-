# RE-LOCK-002 — actual mutation-writer call graph (2026-12-23)

Status: source inventory in progress; the graph is not yet globally serialized. This document records observed code paths, not an acceptance claim.

## A. Core state generation

1. Mutating RecursiveEarthStore methods update the in-memory state and call persistToDisk(...).
2. In native mode, persistToDisk routes to persistToDiskWithNative.
3. persistToDiskWithNative serializes the target state and calls NativeStoreTransactionCoordinator.commit(entries).
4. NativeStoreTransactionCoordinator.commit acquires the retained store-directory flock, performs journal recovery under that lock, stages each target, publishes a durable journal, publishes target generations, syncs the directory, unlinks the journal, then syncs the parent directory. The phase after_journal_unlinked_before_sync explicitly represents the unlink/fsync ambiguity.
5. Startup calls coordinator recovery before loadFromDisk, but additional startup restore paths still use direct publication helpers.

### Bypass / exception paths identified

- ~~loadFromDisk can call publishNativeStoreFile to promote a recovered .last-good generation outside NativeStoreTransactionCoordinator.commit.~~ **Addressed on PR #303 branch:** native startup promotion now calls the shared coordinator with a one-entry `.last-good` generation; a fresh-store regression test deletes the shadow and verifies startup recreates it with no journal/stage residue. This removes this one startup bypass only; restore promotion/rollback remain open.
- ~~confirmEncryptedBackupRestore commits the primary through persistToDisk(skipLastGood) but promotes .last-good with atomicWriteFile directly.~~ **Addressed on PR #303 branch:** after independent primary read-back validation, native `.last-good` promotion now commits through `NativeStoreTransactionCoordinator`; non-native mode retains atomicWriteFile. The two restore phases are serialized through the same authority but are not yet one multi-target transaction. Restore rollback still uses direct pathname writes/removals and remains a bypass.
- Its rollback path restores/removes primary and .last-good directly with atomicWriteFile / fs.rmSync; it does not use the shared journal.
- publishNativeStoreFile and removeNativeStoreFile are descriptor-relative but are not themselves a multi-target transaction coordinator.
- Remote Supabase synchronization is dispatched after local commits in many mutation methods; it is not part of the local filesystem transaction and its completion is not the local commit receipt.

## B. Backup namespace

- createPreOperationBackup calls createBackupBundle with the retained nativeBackupDirectory.
- Native backup export stages and publishes the archive and manifest as separate descriptor-relative files and syncs the backup directory. The later verification update republishes the manifest separately.
- pruneBackups deliberately returns without deleting anything in native mode because the available old unlink primitive was name-based. That is preservation-first, not a retention implementation.
- publishNativeBackupFile does not acquire the shared store transaction lock and does not journal the archive+manifest pair as one multi-target generation.
- verifyBackupRestorability reads native artifacts through pinned read capabilities; its manifest metadata update is a separate publication.

## C. Quarantine namespace

- Native corruption quarantine opens the source artifact, verifies its pinned file, moves it through publishFileBetween, then syncs source and quarantine directories.
- This is a cross-namespace move with two directory durability barriers, but it is not journaled together with a store generation. The existing publishFileBetween precheck-to-rename race remains a separate Q5 item; do not treat it as solved by the new pinned deletion methods.

## D. Staged import namespace

- Expiry, cancellation and restore-finally cleanup in RecursiveEarthStore now use the retained staging-root capability, parent/child flocks, explicit post-order traversal, openReadArchive / openChildArchive, unlinkPinned / rmdirPinned, and directory syncs.
- Unknown entry types, symlinks, non-private directories, stale identities and ambiguous failures are preserved; the in-memory stage record is retained when cleanup is uncertain.
- The staging root is created private (0700) before use.
- decryptAndVerifyEncryptedBackupInIsolation now accepts the retained staging-root capability and uses the shared descriptor-relative post-order cleanup on its failure/invalid-structure branches when invoked by RecursiveEarthStore. cleanupAbandonedStagingDirs also has a native-capability branch using pinned traversal; its pathname fallback remains only for callers that do not supply a capability. No production caller of cleanupAbandonedStagingDirs was found in this source snapshot, so its invocation policy still needs an explicit decision.

## E. Audit and displaced-checkpoint archives

- archiveOverflowAuditEntries is called from enforceAuditRetentionWithArchival and still uses pathname mkdirSync / atomicWriteFile for chunk and index files. It has no retained native capability, shared flock or transaction journal.
- archiveDisplacedCheckpointRecords is called by checkpoint conflict handling and still uses pathname mkdirSync / atomicWriteFile for archive and manifest. It is not part of the store transaction coordinator.
- These are independent durable writers and must be moved behind retained capabilities and a shared transaction authority before claiming RE-LOCK-002 completion.

## F. Receipt archive and outbox

- nativeReceiptArchive.cjs has its own writer-lock directory, recovery-lock directory and reader-lease protocol. It serializes writers within the archive namespace, not with the RecursiveEarthStore state namespace.
- NativeReceiptOutboxDrainer is an orchestration class with an injected persistence port. It requires atomic durable acknowledgement from that port, but it does not open the store, instantiate a production adapter or itself prove that acknowledgement shares the store transaction journal.
- The store's authoritative receipt/outbox state is persisted through normal state commits; the archive append/readback and outbox acknowledgement remain a cross-namespace protocol with an integration/receipt gap.

## G. Candidate lock order — not yet accepted as proven

1. Lifecycle admission / shutdown gate: stop admitting new mutations before draining active handlers.
2. Shared store transaction authority: primary + .last-good + any same-generation store metadata.
3. Namespace capabilities in a single canonical lexical order: audit archive, backup, displaced checkpoint, quarantine, staging (the exact order must be validated against call sites before implementation).
4. Per-entry pinned file/directory capabilities; recursive deletion is post-order and holds parent namespace authority before child authority.
5. Receipt outbox acknowledgement / archive receipt coordination, with no callback that re-enters an earlier-ranked lock.

No path may acquire a higher-ranked lock and then call back into a lower-ranked lock. Cross-namespace operations that claim atomicity must publish one journal containing every target and pinned identity, or explicitly report a staged/non-atomic protocol with durable reconciliation receipts. Current code has multiple bypasses listed above, so this order is a proposal, not a proof.

## H. Acceptance blockers

- Move startup recovery and restore rollback/promotion through the same coordinator or provide a separately proven exclusive recovery transaction.
- Give backup, quarantine, audit archive, displaced checkpoint and staging operations explicit namespace authority and lock-order annotations.
- Implement one cross-namespace intent/receipt protocol for operations that span state + backup/quarantine/archive.
- Wire the outbox persistence adapter to the same store authority and prove concurrent multi-process acknowledgement.
- Add lock-order assertions and process-level deadlock/race tests across every writer, not only the store journal.
- Obtain independent Agent 2 review on the exact PR head.

No production state, migration, deployment, merge or existing PR head was changed by this inventory.
