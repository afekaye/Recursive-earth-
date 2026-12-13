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
