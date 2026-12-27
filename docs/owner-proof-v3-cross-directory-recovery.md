# Owner-proof v3 operation targets and cross-directory recovery boundary

## Existing transaction capability

`NativeStoreTransactionCoordinator` journals, stages, CAS-checks, publishes and recovers targets inside one retained directory capability. It is not a multi-directory atomic coordinator.

The current v3 Owner-proof factory places its key registry, nonce ledger and effect receipt in the retained store directory. Backup archives/manifests live in the backup directory. Displaced checkpoint archives/manifests live in the displaced-checkpoint directory. Flattening these names into one store-root transaction would not make the external directory effects atomic or recoverable.

## Fail-closed operation plan

`ownerProofOperationTargetSetV3.ts` defines operation-specific target roles and rejects target sets whose entries do not belong to the exact same retained directory capability. It also requires the complete role set for each operation. This prevents a caller from claiming atomicity when its targets span store, backup and displaced directories.

This guard is not a cross-directory transaction implementation and does not activate routes.

## Required cross-directory recovery protocol

Before backup creation, import cancellation/confirmation, or checkpoint restore can use v3 protected effects, a future coordinator must provide:

1. A pinned, exact native identity for every participant directory and a fixed participant ordering.
2. A transaction-wide serialization boundary held across the entire multi-directory operation, with deadlock-free lock acquisition.
3. Durable staging of all participant payloads and one canonical global intent before any participant target changes.
4. Participant operations bound to directory identity, target name, predecessor digest/exact identity, result digest and bounded byte length.
5. Idempotent participant roll-forward with conflict rejection for unexpected generations.
6. Startup recovery of the global intent before readers/writers are enabled; missing or replaced participants must block recovery without deleting evidence.
7. A terminal receipt published only after every participant's target and removal receipts verify; global intent/stages may be retired only after that receipt is durable.
8. Fresh-process crash failpoints after global intent, each participant publication/sync, terminal receipt and cleanup.
9. Fail-closed uncertain outcomes, preservation of orphan stages/tombstones, and a tested recovery path for each failure boundary.

## Operation status

- `backup_create`: blocked because archive/manifest are in the backup directory while the v3 nonce ledger and effect receipt are in the store directory.
- `checkpoint_restore`: blocked because displaced archive/manifest participants are in a separate directory from state and v3 receipts.
- `checkpoint_create`: potentially same-directory, but the existing state mutation must first be refactored into a side-effect-free target preparation step and the complete state + receipt must commit together.
- `backup_verify` / `backup_export`: read/response operations need explicit semantics and must not be mislabeled as durable protected mutations.
- Restore-confirm remains HTTP 503 fail-closed.

No production secrets, routes, configuration, or protected data are changed by this guard.
