# Production innovation-engine service and native build boundary — 2026-12-27

## Purpose

This change establishes explicit composition boundaries before wiring the Cycle 220–227
innovation-engine behaviors into the running Recursive Earth application. It is not a
journal implementation, a peer transport, a lease-history implementation, or a production
activation.

## Authoritative application state

- The existing `RecursiveEarthStore` and its configured state file remain authoritative.
- Existing store, backup, quarantine, archive, and staging paths are not renamed or moved.
- The production innovation-engine service must be composed by the server lifecycle and
  must use the existing store/transaction gate. It must not create an independent journal
  file or a second source of truth.
- The existing `NativeReceiptOutboxDrainer` remains an injected orchestration adapter;
  its README explicitly leaves production lifecycle wiring and the atomic persistence
  adapter as separate gates.

## TypeScript service boundary

`server/innovationEngine/productionPorts.ts` defines the required injected ports:

1. Canonical journal append, snapshot read, and verified restore.
2. Lease-history append, verified read, and restore.
3. Durable emergency-stop outbox enqueue, pending enumeration, and acknowledgement.
4. Authenticated peer publish and acknowledgement verification.
5. Shared cross-directory transaction commit and startup recovery.
6. Owner-proof reserve/consume plus read-only `pending_unknown` reconciliation.
7. The existing native descriptor Node-API boundary.

The composition guard rejects missing or partial ports and has no I/O side effects. It
validates object shape only; it does not certify persistence atomicity, cryptographic
authentication, quorum, replay correctness, or crash recovery. Those properties require
separate adapter implementations and semantic tests before any server lifecycle wiring.

The prototype's Python journal and lease-history models remain reference models only.
Their limits and state-machine behavior are not silently promoted to a production schema
by this boundary.

## Native source/build boundary

The descriptor implementation and Node-API binding now have canonical production source
locations under `native/dirfd/`. The build script emits the existing
`build/native/native_dirfd_capability.node` artifact and retains the separate
test-only failpoint artifact. Existing `tests/native/` entry points are compatibility
include shims, so native test harnesses and the production build compile the same
implementation rather than maintaining duplicate C source.

The native addon remains Linux-only, requires Node-API headers, and retains the existing
fail-closed loader behavior. This change does not claim power-loss qualification or add
new native transaction semantics.

## Explicitly not integrated

- No innovation journal is persisted or restored.
- No emergency-stop event is enqueued, replicated, or replayed.
- No authenticated peer transport is started or contacted.
- No lease history is appended or restored in production.
- No cross-directory transaction participant is wired into the store or backup manager.
- No Owner proof route is changed and no `pending_unknown` state is mutated.
- No production data path, backup, Supabase resource, secret, deployment, or RECOIN state
  is changed.

## Release gates

Before production activation, each port needs a concrete adapter against the canonical
store and native descriptor boundary, with exact-head tests for concurrent writers,
process restart, process termination at every commit boundary, bounded parsing,
idempotent replay, and preservation of unknown outcomes. Power-loss claims require a
separate filesystem/VM qualification; process-crash tests alone are insufficient.

The service must be started only after store/native recovery completes and stopped only
after request drain and durable outbox/transaction quiescence. Until those lifecycle hooks
exist and pass tests, this boundary remains inert.
