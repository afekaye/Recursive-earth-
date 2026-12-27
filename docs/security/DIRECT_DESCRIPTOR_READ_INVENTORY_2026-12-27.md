# Direct filesystem-read inventory — 2026-12-27

## Scope and method

Enumerated every tracked TypeScript source file under `server/` (37 files) at PR #393's branch HEAD and scanned all 37 for direct path-based read/open/stat/list operations and descriptor-backed read methods. The inventory below separates native descriptor-pinned reads from compatibility/legacy path fallbacks and unrelated path-based readers. Line numbers are source locations at the inventory commit and should be refreshed when files move.

This is an inventory and classification, not a claim that every path-based read has been eliminated. Native persistence must remain descriptor-pinned; legacy fallbacks are explicitly conditional and must not be reachable when native capabilities are configured.

## Native descriptor-pinned reads

| Module | Read path | Classification |
|---|---|---|
| `server/nativeStoreTransactionCoordinator.ts` | `directory.openRead(...)` at transaction/journal, staged target, tombstone and recovery readers | Native participant reads through retained directory capability. |
| `server/receiptArchive/nativeBackupOperations.ts` | `directory.openRead(...)`, `sourceDirectory.openRead(...)` | Native backup/quarantine file reads through retained directory capabilities. |
| `server/receiptArchive/nativeJournaledDeletion.ts` | `directory.openRead(...)` for original, tombstone and journal evidence | Descriptor-pinned journaled deletion/recovery reads. |
| `server/receiptArchive/nativeParticipantJournalStore.ts` | `directory.openRead(...)` | Descriptor-pinned participant journal read. |
| `server/completionAgentJournal.ts` | `directory.openRead(this.journalName)` | Descriptor-pinned journal read. The same module also has a path-based lock-record read listed below. |
| `server/backupManager.ts` | `readNativeBackupFile(nativeDirectory, ...)` and native `list()` branches | Descriptor-pinned backup, manifest, quarantine, audit-index and audit-chunk reads when the native capability is supplied. |
| `server/store.ts` | `readNativeStoreFile(...)` / retained directory `openRead(...)` | Descriptor-pinned primary, last-good and restore rollback snapshots when native persistence is active. |
| `server/receiptArchive/nativeAddonLoader.ts` | `lstatSync(absolutePath)` before `openTrusted` | Path-based bootstrap validation only; subsequent native operations are expected to use the retained capability. Keep this bootstrap boundary narrow. |

## Conditional legacy / non-native path fallbacks

These operations are compatibility paths. The native branch is selected when the corresponding native capability is present; audit must preserve that branch separation.

| Module / source locations | Direct operation | Classification / guard |
|---|---|---|
| `server/backupManager.ts:47-76` | `openSync(O_NOFOLLOW)` + `readSync/fstatSync` | Bounded, final-component no-follow archive reader used by non-native backup paths. Parent directory is still pathname-resolved, not retained. |
| `server/backupManager.ts:94-105` | `openSync(path)` + `readSync` | Legacy staging hash reader; does not request `O_NOFOLLOW`. Must remain outside native staging consumption. |
| `server/backupManager.ts:191` | `openSync(O_NOFOLLOW)` | Path-based atomic-write/reconciliation helper; final-component no-follow only. |
| `server/backupManager.ts:513,519` | `existsSync/readFileSync` | Corrupt-state quarantine fallback; native quarantine branch is handled separately before this path. |
| `server/backupManager.ts:554-563` | `existsSync/readdirSync/readFileSync` | Quarantine metadata listing; `nativeDirectory` branch uses capability listing and `readNativeBackupFile`. |
| `server/backupManager.ts:738-747` | `existsSync/readdirSync/readFileSync` | Backup manifest listing; `nativeDirectory` branch is descriptor-backed. |
| `server/backupManager.ts:840-843` | `existsSync/readFileSync` | Backup manifest verification; native branch uses retained directory listing and `readNativeBackupFile`. |
| `server/backupManager.ts:985` | `readFileSync(tmpTarget)` | Temporary-directory round-trip verification for the isolated non-native restore/staging path. Native stage readback is pinned. |
| `server/backupManager.ts:1090,1128` | `existsSync/readFileSync` | Manifest existence/read for non-native verification metadata. Native path uses directory listing and native publication/read. |
| `server/backupManager.ts:1177,1182` | `existsSync/readFileSync(lastGoodFile)` | Last-good recovery fallback; native store directory branch uses retained descriptor reads. |
| `server/backupManager.ts:1272-1302` | `existsSync/readdirSync/lstatSync` | Legacy abandoned-stage enumeration and cleanup. When `stagingDirectoryCapability` is supplied, the earlier branch uses pinned entries and `removePinnedDirectoryTree`. |
| `server/backupManager.ts:2509,2563,2671,2787,2794` | `existsSync/readRegularFileNoFollow/readFileSync` | Audit archive index/chunk fallbacks. Native archive branch reads index/chunks with `readNativeBackupFile`; pathname branch is retained for non-native mode. |
| `server/store.ts:2379,2387` | `existsSync/readFileSync` | Startup state snapshot fallback when no native store capability is configured. |
| `server/store.ts:2911` | `existsSync(lastGoodFile)` | Startup last-good existence fallback; native branch uses `readNativeStoreFile`. |
| `server/store.ts:3229-3246` | `lstatSync/readFileSync/existsSync/openSync` | Exact rollback helper's legacy pathname implementation; native rollback is routed through retained descriptors and the shared transaction coordinator. |
| `server/store.ts:10287-10294` | `existsSync/statSync` | Backup/status byte-size reporting fallback; native branch derives metadata from retained reads. |
| `server/store.ts:10724-10733` | `existsSync/readFileSync` | Encrypted-restore exact pre-operation snapshot fallback; native branch snapshots primary and last-good through `readNativeStoreFile`. |
| `server/store.ts:10801-10805` | `existsSync/readFileSync(stagedFilePath)` | Staged restore payload fallback only when `nativeStoreDirectory` is absent. Native mode requires stage name + entry identity and calls `readNativeEncryptedImportStagePayload`. |
| `server/store.ts:10859,10866` | `existsSync/readFileSync(dataFile)` | Post-restore primary readback fallback; native mode uses `readNativeStoreFile`. |
| `server/store.ts:11003-11020` | `readFileSync/existsSync` | Legacy rollback readback; native rollback verifies exact primary and last-good bytes/absence through retained descriptors. |

## Other server path-based readers (outside the backup/store capability boundary)

| Module / source location | Direct operation | Assessment |
|---|---|---|
| `server/projectArchive.ts:57` | `openSync(O_NOFOLLOW)` | Final-component no-follow file open; parent directory is not retained. Treat as a separate project-archive hardening item, not a native backup reader. |
| `server/completionAgentJournal.ts:650` | `this.io.readFileSync(this.lockPath)` | Path-based lock-token read coexists with a descriptor-pinned journal reader. Review lock-file identity/race semantics separately. |
| `server/ipProtection.ts:390-412` | `existsSync/readFileSync` for manifest and assets | Path-based static-manifest and asset integrity reads. This is not the native backup/audit/quarantine store; it remains a separate no-follow/descriptor-pinning review item. |

## Modules scanned with no matching direct path-read primitive

`server/globalTransactionProtocol.ts`, `server/receiptArchive/nativeCapability.ts`, `server/receiptArchive/nativeDirectoryCleanup.ts`, `server/receiptArchive/nativeGlobalTransactionCoordinator.ts`, `server/receiptArchive/nativeParticipantResolver.ts`, `server/receiptArchive/nativeReceiptOutboxDrainer.ts`, `server/receiptArchive/ownerProofKeyAdministration.ts`, `server/receiptArchive/ownerProofKeyRegistry.ts`, `server/receiptArchive/ownerProofLifecycle.ts`, `server/receiptArchive/ownerProofOperationTargetSetV3.ts`, `server/receiptArchive/ownerProofTargetSet.ts`, `server/receiptArchive/ownerProofTargetSetV3.ts`, `server/receiptArchive/ownerProofTargetSetV3Ledger.ts`, `server/receiptArchive/ownerSessionAdapter.ts`, `server/receiptArchive/receiptOutbox.ts`, `server/receiptArchive/secretBackedOwnerProofSigner.ts`, `server/completionAgent.ts`, `server/gemini.ts`, `server/gracefulShutdown.ts`, `server/innovationEngine/canonicalEmergencyStopOutbox.ts`, `server/innovationEngine/canonicalJournal.ts`, `server/innovationEngine/canonicalLeaseHistory.ts`, `server/innovationEngine/productionPorts.ts`, `server/quantumEngine.ts`, `server/security.ts`, `server/supabaseBridge.ts`, `server/supabaseSync.ts`.

## Required follow-up / acceptance criteria

1. Keep all native-mode backup, quarantine, audit archive, import-stage and store recovery reads on retained directory/file capabilities. Add explicit tests that native dependencies are present and fail closed if a native branch would fall through to path I/O.
2. Decide whether legacy pathname fallbacks remain supported. If so, isolate them behind explicit non-native construction and document their weaker parent-directory race model; otherwise remove them only in a separately reviewed change.
3. Review `completionAgentJournal.ts:650`, `ipProtection.ts:390-412` and `projectArchive.ts:57` as separate path-read surfaces; do not silently treat them as native backup operations.
4. Extend crash failpoints for encrypted stage payload/metadata publication, expiry/cancellation cleanup and restore cleanup. Uncertain cleanup must preserve discoverable evidence and never report success.
5. Re-run this inventory after every relevant filesystem refactor. This inventory records source classification only; it does not claim a runtime race proof or independent Agent 2 acceptance.
