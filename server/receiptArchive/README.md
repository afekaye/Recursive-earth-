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


## Isolated outbox replay adapter

`replayAdapter.ts` defines a non-activated adapter around the existing archive append/readback API and the transactional outbox contract. It deliberately receives its archive, state loader, cross-process drain lease, and durable acknowledgement compare-and-swap as dependencies. It does not load the native addon, start a service, or wire a production caller.

For each pending entry the adapter:
1. checks that the exact identity still exists in authoritative `offline_tx_receipts`;
2. appends the deterministic archive receipt (archive append must be idempotent for the same transaction identity);
3. performs verified archive readback using `lookup` (which verifies the manifest and segments);
4. derives acknowledgement evidence only from exact readback; and
5. asks the state adapter to atomically persist the acknowledgement and remove only that exact outbox entry, without modifying the authoritative receipt.

The drain lease must be cross-process, not a process-local mutex, and must provide a monotonically increasing fencing token. The durable acknowledgement commit must validate that token and compare the exact pending and authoritative identities before persisting. If append publication or readback has an ambiguous outcome, or acknowledgement persistence fails, the outbox entry remains pending; a later drain safely retries through idempotent append and verified readback.

This module is an isolated contract only. A production lease implementation, durable store CAS implementation, native addon loading, Owner-authorized lifecycle, coordinated archive/state backup and restore, and end-to-end crash/power-loss qualification remain separate gates.
