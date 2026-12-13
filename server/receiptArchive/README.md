# Production receipt archive engine

This directory is the production-code extraction of the native receipt archive engine and its two direct dependencies from the previously qualified test prototype.

## Runtime boundary

- `nativeReceiptArchive.cjs` accepts a native descriptor addon through `NativeReceiptArchive.open(nativeAddon, absoluteTrustedRoot)`.
- The addon must expose `openTrustedAsync`; the returned root must expose the descriptor-relative methods and `assertPrivate()` capability required by the archive.
- The archive fails closed when the required native capability is absent. There is no mutable-path or ordinary filesystem fallback.
- The external-sort and orphan-inventory modules are internal dependencies of the archive engine.

## Deliberate non-integration

This extraction does not start a service, load a native addon from an environment path, change `RecursiveEarthStore`, or create/acknowledge outbox records. The archive is not yet a production caller and must not be treated as one.

The next gate is a separately reviewed native runtime lifecycle/adapter, followed by an atomic durable outbox contract in the same state commit as the existing mutation and `offline_tx_receipts` entry. The existing receipt map remains authoritative until backfill, reconciliation, backup/restore qualification, and separate Owner approval.


## Typed native capability contract

`nativeCapability.ts` defines the TypeScript surface for the Node-API descriptor addon, directory capability, and file capability. The archive engine now checks the complete required directory-method surface at construction/open time and closes an incomplete root before failing. The interface is capability-based: production callers must obtain the root through `openTrustedAsync`; they must not substitute ordinary path-based file operations.

The interface does not itself provide process supervision, native-addon loading, systemd socket activation, Owner-session authentication, key custody, or a production service lifecycle. Those remain separate qualification gates.

## Isolated outbox replay/readback/acknowledgement adapter

`nativeReceiptOutboxDrainer.ts` adds an injected-port orchestration layer for the next qualification gate:

1. Read a consistent snapshot and reconcile every pending outbox identity against authoritative `offline_tx_receipts`.
2. Re-read each candidate before append, then call the native archive's idempotent `append`.
3. Always perform an independent `lookup`, including after `replayed`, and compare every receipt field including commit timestamp and outcome. This is stricter than the archive's transaction-collision identity.
4. Only after exact readback, ask the persistence port to atomically remove the exact pending entry and persist the acknowledgement digest/evidence in one durable compare-and-swap commit.
5. A lost append acknowledgement is retried as an archive replay. Concurrent drainers converge only when the persistence port confirms an identical durable acknowledgement; stale or conflicting state fails closed.

The adapter serializes overlapping calls on one instance and relies on the native archive's cross-process writer fence plus the persistence port's durable CAS across instances. The persistence port is an explicit contract, not a production implementation in this change.

This module does not load a native addon, open filesystem paths, start or supervise a process, mutate `RecursiveEarthStore`, or remove production outbox entries. Production lifecycle wiring and an implementation of the atomic acknowledgement persistence port remain separate gates. Tests use synthetic in-memory ports only.
