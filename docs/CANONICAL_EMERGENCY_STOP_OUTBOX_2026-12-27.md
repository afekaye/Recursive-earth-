# Canonical Emergency-Stop Outbox Adapter — 27 December 2026

## Scope

This change adds an inert, bounded, canonical emergency-stop event outbox. It is a storage adapter and verification seam only. It does not introduce routes, startup workers, peer transport, network delivery, signal handlers, automatic stopping behavior, or production service activation.

The outbox is stored as `emergency-stop-outbox-v1.json` under the existing RecursiveEarthStore root. Its read and compare-and-swap write methods use the retained native store directory capability and the same `NativeStoreTransactionCoordinator` instance used by primary/.last-good, the canonical innovation journal, and canonical lease history. There is no pathname fallback, second coordinator, or data-path migration.

## Event identity and enqueue

Each event has caller-supplied event, operation, and idempotency identities. The canonical request digest binds those identities to scope, severity, reason code, bounded reason text, actor, source, timestamp, and normalized bounded JSON details. The event is hash-chained and its exact bytes are committed with compare-and-swap. A replay succeeds only when all identities and the full request digest match. Reusing any identity for changed content fails closed.

Event scope is a single bounded identifier. Severity is restricted to `critical` or `high`; reason codes use a bounded uppercase identifier. JSON is strict, canonical, depth-limited, and rejects prototype-polluting keys and non-finite numbers.

## Pending enumeration and backpressure

- Maximum serialized outbox: 4 MiB.
- Maximum retained events: 1,024.
- Maximum pending events: 128.
- Maximum single event: 8 KiB.
- Pending enumeration is capped at 128 and returns oldest unacknowledged events first.
- Enqueue stops with a limit/backpressure error when the pending ceiling is reached. It never silently drops, overwrites, or compacts an event.

Events are retained after acknowledgement; acknowledgement receipts do not erase the event or its evidence.

## Authenticated acknowledgement and durable receipt

An acknowledgement names the exact event ID and event hash, authority ID, key ID, acknowledgement/operation/idempotency identities, timestamp, and Ed25519 signature. The verifier must resolve the authority and key from an authoritative trust source, prove the authority is enabled and explicitly authorized for the event's exact scope, then verify the actual Ed25519 signature over the canonical acknowledgement payload. A caller-provided boolean or stored “verified” assertion is not accepted.

The durable acknowledgement receipt binds the exact event hash and authority/key identity, retains the signature, and forms its own append-only hash chain. The receipt is committed in the same atomic canonical snapshot as the event history. Exact retries replay; identity collisions fail. Every read, enqueue, and acknowledgement re-verifies persisted acknowledgement signatures and current authority/scope resolution. Loss or revocation of the authority trust source therefore fails closed rather than silently treating a historical boolean as proof.

This adapter intentionally does not define production Owner key provisioning, key rotation, revocation history, trusted clock policy, authority quorum, or external delivery semantics. Those remain explicit trust and governance requirements before activation.

## Recovery and failure semantics

The store adapter commits through the existing native transaction coordinator, which journals intent and performs roll-forward recovery. A non-conflict commit error is treated as uncertain: the RecursiveEarthStore instance is poisoned and must be closed; a fresh process performs recovery before the outbox is read again. The crash fixture exits after durable transaction intent and the test verifies fresh-process recovery.

CAS conflicts are retried within a bounded attempt count. Exhaustion returns a conflict. Corrupt, oversized, non-canonical, or signature-invalid persisted data is rejected; no repair, truncation, or destructive cleanup is attempted.

## Qualification and non-activation

Tests cover canonical enqueue, exact idempotent replay, changed-content collisions, actual Ed25519 acknowledgement verification, exact event binding, authority scope enforcement, forged signatures, CAS retry, pending backpressure, store close/reopen, and fresh-process recovery after an injected crash at the durable-intent boundary.

No production store was opened or written. No routes, workers, transport, deployment, secrets, permissions, Supabase, RECOIN, protected data, or backup deletion were touched. Keep the PR OPEN/DRAFT/UNMERGED pending exact-head CI, genuine independent Agent 2 review, and Owner acceptance.
