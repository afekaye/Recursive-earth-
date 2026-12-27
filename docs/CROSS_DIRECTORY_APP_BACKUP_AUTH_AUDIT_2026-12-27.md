# Recursive Earth integration audit slice — 27 December 2026

**Scope:** exact source snapshot used for the PR #334 cross-directory coordinator line and PR #336 native race qualification. This is a bounded integration audit, not the complete inception-to-current audit.

## Source anchors

- PR #334 current head at audit time: \`3241cb18c9f95e5430a20f7f965baf96ff2acfca\`.
- \`server/store.ts\`: blob \`916fbb48c1c2620d4683f6880b342c0a96873e5d\`.
- \`server/backupManager.ts\`: blob \`f40706a3c5bece5a1fa2f69c2bb07a64070c1a95\`.
- \`server.ts\`: blob \`da4f8ea1cbc0946789cbc5e06790ac77304527b6\`.
- \`server/receiptArchive/ownerProofLifecycle.ts\`: blob \`2b933ce5fbce7e4bc9ddebb42bff32fe3f0ecc33\`.
- \`server/receiptArchive/nativeReceiptOutboxDrainer.ts\`: blob \`c87de91ac8c7abfdfe20a5f37c77dd9683adfd22\`.

## Confirmed application and backup integration

1. The store opens retained native capabilities for the store, backup, quarantine, audit and displaced-checkpoint directories.
2. It constructs separate \`NativeStoreTransactionCoordinator\` instances for the store, backup, audit and displaced-checkpoint roots and calls their recovery paths during startup.
3. The primary state and \`.last-good\` shadow are committed together through the store-root coordinator in native mode. A failed/uncertain native commit blocks subsequent writes in that store process pending fresh-process reconciliation.
4. Backup creation in native mode commits the compressed archive and manifest as a pair through the backup-root coordinator, performs read-back restorability verification, republishes the verified manifest, verifies again, and only then runs retention.
5. Native backup retention uses pinned operations and keeps ambiguous recovery evidence rather than falling back to pathname cleanup.

These are real same-root application/backup integrations. They do **not** make the store root and backup root one atomic cross-directory transaction.

## Cross-directory integration gap

The native cross-directory coordinator in \`server/nativeCrossDirectoryTransactionCoordinator.ts\` exposes a root lock, journal, durable receipt, participant identity checks, recovery and \`withConsistentRead\`. In the audited \`server/store.ts\` and \`server/backupManager.ts\` snapshots, the store and backup still construct and use separate same-root coordinators. The cross-directory coordinator is not imported or wired into those application paths. Therefore a store mutation and its pre-operation backup are not yet proven to share one root-generation commit or one universal reader gate.

Before production integration, the layout decision must be explicit: the cross-directory coordinator currently expects participant directories beneath one retained root capability. The existing store and backup roots are opened separately. No path migration, directory move, or production data rewrite is authorized by this audit.

## Owner proof and receipt outbox

- \`NativeOwnerProofLedger\` implements an append-only local lifecycle for nonce reservation, authorization reservation, signed issue, consumption and effect receipt. It correctly models a consumed proof without a durable effect receipt as \`pending_unknown\`, not approval.
- In the audited entrypoints \`server.ts\`, \`server/store.ts\` and \`ownerSessionAdapter.ts\`, no \`NativeOwnerProofLedger\` construction or route wiring was found. The lifecycle class and its tests therefore do not yet prove production Owner proof reservation/consumption.
- \`NativeReceiptOutboxDrainer\` orchestrates archive append, independent readback and an injected atomic acknowledgement persistence port. Its own contract explicitly leaves loading the addon, opening paths, starting the service and mutating RecursiveEarthStore to a separate adapter. No such adapter or lifecycle wiring was found in the audited store/server entrypoints.
- The offline receipt outbox is not emergency-stop replication. No durable emergency-stop peer outbox, authenticated remote acknowledgement/quorum transport, retry lifecycle or startup replay was found in the audited production entrypoints.

## Lease-history and emergency-stop integration

The audited \`server.ts\` and \`server/store.ts\` do not contain the Cycle 224 lease-history validator or a canonical lease-history append/restore hook. Likewise, they do not contain an emergency-stop replication runtime. Existing Cycle 220–227 remediation prototypes remain separate from these production entrypoints until explicit integration and exact-head tests prove otherwise.

## Acceptance and safety

- This audit slice does not claim the complete inception-to-current source audit.
- No independent Agent 2 review or Owner acceptance is claimed.
- No production database/Supabase write, migration, deployment, protected-record mutation, secret/permission change, backup deletion, or RECOIN transaction was performed.
- PR #334 and PR #336 remain draft/unmerged. The native race regression is not a kernel-atomic inode CAS; if NOREPLACE restoration cannot be proven, the implementation preserves evidence and reports uncertainty.
