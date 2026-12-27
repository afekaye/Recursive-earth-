# RE-AUTH-003 — shared-coordinator Owner proof contract (27 December 2026)

## Status and scope

This is a non-production design/acceptance contract, not a runtime authorization implementation. It is based on PR #349 exact head `ced6240296fc97f02ccd201ec037183dc5576f43`. It does not activate routes, change Owner policy, create or provision signing secrets, invoke a protected operation, or modify production data.

The existing work is intentionally not treated as complete:

- PR #339 contains a staged encrypted-restore proof route and a durable proof lifecycle, but its restore effect and proof receipt are not one atomic transaction. A crash after restore commit and before receipt publication is `pending_unknown`.
- PR #308 adds a local effect-plus-receipt primitive, but the production integration must inject the already-owned store descriptor and exact existing `NativeStoreTransactionCoordinator`; a ledger-created coordinator or a separate directory coordinator is not equivalent.
- PR #301 makes a separately persisted effect receipt retry-idempotent. That does not make the protected effect and receipt atomic.

Do not transplant or activate the PR #339 route as proof that the shared-store transaction requirement is satisfied.

## Required authority and proof binding

The proof payload must be canonical, versioned and signed by an injected signer whose key material is never persisted in the ledger. It must bind all of:

1. immutable `authorizationId` and one-time `nonce`;
2. authenticated principal/actor identity and authentication provider;
3. a digest of the currently verified session binding (never a client-supplied role or identity);
4. exact operation name and policy version;
5. exact target identity and expected predecessor generation/digest;
6. any staged artifact identity required by that operation (for restore: archive ID, generation, manifest digest and verified payload digest);
7. issue and expiry timestamps.

The server derives operation and target scope from the operation's already-verified state. Request body, headers, query parameters and UI state may carry a capability but may not choose its authoritative actor, target, scope, or permissions.

## Durable lifecycle

All state transitions use the existing RecursiveEarthStore retained native directory descriptor and the exact same `NativeStoreTransactionCoordinator` instance used by primary/.last-good and the canonical journal/outbox. No second coordinator, pathname fallback, parallel proof directory, or data-path migration is allowed.

The durable states are:

- `absent`: no reservation exists;
- `reserved`: nonce and authorization identity are durably reserved, but no usable signed proof exists;
- `issued`: immutable signed capability is durably published;
- `consumed`: exact capability, actor, session binding, operation, target and predecessor have been revalidated and the one-time consume marker is durable;
- `pending_unknown`: consumption is durable but no matching effect+receipt commit is proven;
- `completed`: the protected effect and its immutable receipt are committed in the same coordinator transaction;
- `corrupt`: any malformed record, chain break, identity collision, signature failure, impossible transition or ambiguous state; fail closed and preserve evidence.

Rules:

- Reservation and issue are idempotent only for byte-equivalent canonical authorization payloads. Reuse of a nonce or authorization ID for changed content is a hard conflict.
- Consume is compare-and-swap against the exact issued payload digest and one-time reservation. It revalidates current Owner role, active identity, session revocation, provider identity, operation policy, target generation and expiry immediately before consumption.
- An expired, missing, invalid, revoked, pending, unknown or corrupt proof is never approval.
- A consumed proof cannot authorize a second execution. A retry may only reconcile the original exact effect identity and result; it cannot call the protected effect again merely because a receipt is missing.
- The receipt binds authorization ID, proof payload digest, nonce, principal/actor, session-binding digest, operation, target identity, expected predecessor, effect ID, result digest, outcome and durable completion generation.
- Receipt retries preserve the first immutable receipt. Same identity with changed actor, proof, operation, target, predecessor, result or outcome is a conflict.

## Atomic protected-effect boundary

For a local effect whose target is in the same retained store directory, the coordinator transaction must publish the protected target generation and the immutable effect receipt as one journaled multi-target transaction, with compare-and-swap on the exact predecessor digest. The same coordinator instance must perform recovery before either target or receipt is interpreted after restart.

If the effect lives in another directory or external system, do not claim atomicity. It requires a separately specified cross-directory participant protocol with durable intent, exact participant identity, per-participant receipts, roll-forward recovery and an explicit unknown state. An HTTP call, Supabase write, external message or network operation cannot be made atomic by writing a local receipt afterward.

A transaction failure after durable intent is uncertain. The caller must not blindly replay the effect. Reopen/recover through the same coordinator authority; reconcile the exact target and receipt. If the result cannot be proven, retain `pending_unknown` and require explicit Owner reconciliation under a separately authorized procedure.

## Required tests before implementation acceptance

1. Canonical payload validation, unknown fields, malformed IDs, unsafe timestamps, oversized records and signature/key-ID rejection.
2. Nonce and authorization-ID collision with changed payload; exact issue retry; key rotation retaining verification of old issued proofs.
3. Actor, provider, session-binding, Owner-role, active-identity and revoked-session mismatch.
4. Operation, policy version, target identity, predecessor digest/generation and staged-archive digest mismatch.
5. Expiry immediately before consume; concurrent consume attempts; only one durable consumer.
6. Missing, malformed, forged, revoked-key and wrong-scope proof; each fails closed.
7. Pending/unknown/corrupt state never returns approval and never triggers automatic replay.
8. Effect+receipt same-coordinator transaction: success, exact retry, changed result collision, stale predecessor CAS and concurrent writers.
9. Real child-process crash after durable intent, after first target publication, after receipt publication and before journal cleanup; fresh-process recovery must produce the exact all-or-nothing target/receipt pair.
10. Uncertain commit with unreadable state remains pending/unknown; no path-based repair, truncation or cleanup.
11. Assert the injected coordinator object identity is the exact store-owned instance; assert no coordinator is constructed by the proof adapter.
12. Store close/reopen and process restart preserve proof state and receipts without a second writer authority.

Tests must use isolated temporary fixtures and injected test keys. They must not read production secrets or contact live Owner routes, Supabase, external peers or financial systems.

## Implementation sequence and acceptance gates

1. Reconcile the PR #308 ledger primitive and PR #339 route lifecycle without copying either branch wholesale; inventory their exact current heads and tests.
2. Add a store-owned factory that injects the retained native store descriptor and exact coordinator instance. Construction must fail closed if either is unavailable.
3. Implement reservation/issue/consume persistence and status interpretation against that shared authority.
4. Implement the local protected-effect+receipt transaction and crash matrix. Keep external effects outside this slice.
5. Add route-level tests only after the storage contract is proven; do not activate production routes in this change.
6. Obtain exact-head CI, genuine independent Agent 2 review, and explicit Owner acceptance before any integration or activation.

## Explicit non-goals

No production route activation, automatic emergency-stop delivery, restore execution, production Owner signing-key provisioning, secret changes, Supabase reads/writes/migrations, deployments, permission changes, protected-data mutations, backup deletion, RECOIN operations, merge, rebase, force-push or branch rewrite.

PR #349 and all prior PR heads and histories remain unchanged. This contract does not count as an accepted numbered cycle or as whole-platform completion.
