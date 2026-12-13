# Native receipt archive lifecycle and outbox qualification gate

Date: 2026-12-13  
Status: engineering specification and audit record; implementation NOT qualified

## 1. Scope and safety boundary

This document defines the next isolated engineering gate after PR #211. It does not start, deploy, or integrate a production archive service. It does not change application persistence, Supabase, permissions, protected roots, descendants, or RECOIN. The durable application receipt map `offline_tx_receipts` remains authoritative.

The work is deliberately split into:
1. production lifecycle extraction behind injected, typed capabilities;
2. a production Owner-session adapter that binds authorization to a live, verified application session;
3. outbox capacity and backup/restore qualification;
4. restart, crash-boundary, replay, concurrency and restore tests;
5. only after all prior gates, a separately approved production caller integration.

## 2. Source audit at PR #211 head

Audited source at `19e1acca335945790fb9bac5d0c4730cb5f12478`:
- `tests/helpers/nativeArchiveService.cjs` (337 lines)
- `tests/helpers/nativeArchiveOwnerCapabilityV2.cjs` (307 lines)
- `tests/helpers/nativeArchiveSnapshotV2.cjs` (295 lines)
- `tests/helpers/nativeArchiveQuarantineJournal.cjs` (325 lines)
- `tests/helpers/nativeArchiveOutcomeV2.cjs` (231 lines)
- `server/receiptArchive/nativeCapability.ts`
- `server/receiptArchive/receiptOutbox.ts`

The service helper is explicitly test/development-only. It currently:
- loads native addon modules using environment-provided module paths;
- obtains Owner public-key material from an environment-provided file path;
- configures `ownerSubject`, issuer, audience and archive ID from environment variables;
- validates a configured peer UID/GID at the native IPC boundary;
- constructs the v2 capability verifier with fixed configuration;
- uses systemd socket activation variables and `systemd-notify` in the helper process;
- owns archive recovery, nonce/outcome journals and shutdown cleanup.

The Owner capability helper verifies signed capability claims against configured public keys and a configured Owner subject. It records a `sessionBindingSha256`, but the helper does not itself resolve that hash against a currently authenticated Recursive Earth Owner session or prove that the session remains active at the moment of the privileged operation. A signed session-binding claim is not a substitute for a live application-session check.

Therefore, copying the helper into production unchanged would incorrectly elevate test configuration and static process configuration into production Owner authentication. Do not copy its environment-based key loading or fixed Owner identity into a production adapter.

## 3. Required production module boundaries

### 3.1 Lifecycle supervisor

A production lifecycle module may own only:
- native capability acquisition through an explicitly injected, verified addon loader;
- startup ordering and readiness state;
- archive open, recovery and journal-integrity checks;
- bounded IPC accept/close lifecycle;
- graceful shutdown and descriptor/resource release;
- health state that distinguishes ready, read-only, recovery-required and failed;
- structured, secret-free operational events.

It must not own application login, issue Owner identities, invent session validity, store private signing keys, or bypass the application's canonical identity/session resolver.

All filesystem operations must remain descriptor-relative through the typed capability contract. No mutable-path fallback is permitted.

### 3.2 Owner-session adapter

The adapter must consume an authenticated principal produced by the existing application auth/session boundary, not caller-supplied identity fields. Its contract must:
- accept only a verified principal with canonical internal user ID, verified Auth UUID, stable session ID and current session status;
- re-check revocation/current-session validity at operation authorization time;
- require the canonical Owner role/authority decision from the existing Owner authorization path;
- derive the session binding internally from canonical session identity using a documented, domain-separated construction;
- bind every authorization to operation, storage domain, archive ID, snapshot ID, generation, manifest digest, expiry, nonce and authorization ID;
- reject missing, stale, revoked, mismatched or unverifiable principals before nonce consumption;
- never persist raw bearer tokens, refresh tokens, cookies, raw session IDs or private keys in the archive;
- return a narrowly scoped authorization decision or capability, not an ambient reusable Owner credential;
- fail closed if canonical identity resolution, session revocation lookup, key verification, or journal integrity is unavailable.

A production signing-key custody design is still required. Public verification keys may be supplied to the service only through an approved integrity-protected configuration path. Private signing keys must remain under Owner-controlled custody and must not be copied into the service environment or repository. Key rotation, revocation, recovery and backup ownership require explicit design and tests.

### 3.3 IPC and process identity

The existing native peer-credential check is necessary but not sufficient for Owner authorization. Qualification must establish:
- the service UID is non-root and distinct from authorized client identity;
- the client UID/GID and service UID/GID are provisioned by an approved deployment contract, not guessed defaults;
- socket directory ownership, mode, inode identity and activation descriptor identity are checked;
- systemd socket activation accepts exactly the expected descriptor count and PID;
- peer credentials are captured in native code before exposing the accepted descriptor;
- request framing, byte limits, connection limits, timeout and shutdown behavior remain bounded;
- request IDs are not mistaken for durable replay protection; nonce and authorization ledgers remain authoritative;
- a service restart cannot bypass nonce consumption or terminal-outcome reconciliation.

The current process-local `seenRequestIds` set resets at restart. This is acceptable only as an IPC request-window guard; it must never be relied upon as the durable replay defense.

## 4. Outbox resource and backup/restore gate

PR #211 defines `MAX_PENDING_RECEIPT_OUTBOX_ENTRIES = 512`. This is a contract ceiling, not a measured production capacity. Do not raise or lower it based on intuition.

Before integration, record:
- measured serialized bytes per entry (minimum, median, p95 and maximum using representative valid records);
- worst-case JSON state growth at the configured ceiling;
- startup parse/validation cost and replay duration at ceiling;
- memory peak during validation, deterministic replay and archive readback;
- disk usage for outbox state, archive segments, manifests, journals and temporary staging;
- expected peak receipt creation rate and a documented outage/recovery window;
- behavior when capacity is exhausted (mutation must fail before committing if its outbox intent cannot be committed atomically);
- resource limits under the actual supported deployment environment.

The backup/restore representation must preserve, as one consistent recovery point:
- every authoritative `offline_tx_receipts` entry;
- every pending outbox entry;
- every archive acknowledgement/digest already committed to application state;
- archive manifest and segment identity;
- nonce and terminal-outcome journal state;
- journal sequence/hash heads and required directory metadata.

A backup must not claim consistency if the application state and archive were captured at different logical points. Define a coordinated checkpoint protocol or mark the backup as requiring reconciliation. Restore must first validate all manifests, hashes, chain continuity and cross-ledger bindings; it must not discard pending entries or synthesize acknowledgements. Any ambiguity must leave the service read-only and preserve source evidence.

## 5. Required qualification matrix

No production caller integration until all applicable cases pass on exact tested commits.

| Area | Required cases | Acceptance condition |
|---|---|---|
| Lifecycle | clean start, already-running conflict, partial startup failure, graceful stop, repeated stop | deterministic readiness and complete resource release |
| Native capability | missing addon, malformed addon, incomplete root/file methods, descriptor close failure | fail closed; no path-based fallback; no leaked descriptors |
| Owner session | valid Owner, non-Owner, missing principal, stale session, revoked session, Auth UUID mismatch, canonical mapping unavailable | only current canonical Owner session can authorize |
| Key custody | unknown key ID, revoked key, rotation overlap, malformed public key, signature mismatch | fail closed; no private key in service process/config |
| IPC | wrong UID/GID, wrong PID, malformed/trailing frame, oversized request, timeout, connection saturation, socket replacement | reject safely; bounded resources |
| Replay | repeated nonce, repeated authorization ID, replay after restart, stale snapshot, expired capability | one durable consumption at most; replay rejected |
| Crash boundaries | before/after stage write, file sync, publish, directory sync, archive append, readback, acknowledgement commit | deterministic recovery; no false acknowledgement |
| Outbox concurrency | same tx ID/same identity, same tx ID/different identity, competing distinct IDs, capacity race | idempotent same identity; conflict rejected; no lost update or over-capacity commit |
| Backup/restore | pending-only, archive-written/outbox-pending, acknowledgement-committed, torn journal, missing segment, stale backup | restore preserves evidence; cross-ledger reconciliation is exact or fails closed |
| Availability | archive unavailable, journal unavailable, disk full, bounded resource exhaustion | mutation behavior is explicit and never reports archive acknowledgement prematurely |

For process-crash tests, inject deterministic failure at each durable boundary. For hard-power-loss claims, a process kill is insufficient: the separate disposable-VM host-observed power-cut qualification remains OPEN / NOT QUALIFIED.

## 6. Production caller integration protocol (future, approval-gated)

The intended two-commit protocol remains:
1. In one atomic application-state commit, persist the mutation, the authoritative `offline_tx_receipts` entry and the pending outbox intent.
2. Append the corresponding archive receipt using its stable transaction ID.
3. Read back the exact receipt through the archive's descriptor-backed API and verify every identity field.
4. In a second atomic application-state commit, remove only the matching pending intent and persist the returned acknowledgement digest/evidence.
5. On restart, replay pending entries deterministically; existing exact archive receipt is idempotent, missing receipt is appended, conflicting receipt fails closed.
6. Preserve `offline_tx_receipts` as authoritative through a complete backfill, count/hash reconciliation, backup/restore qualification and separate explicit Owner approval.

The application must never commit a mutation if it cannot atomically persist the authoritative receipt and pending outbox intent. The archive must never be treated as acknowledged until exact readback succeeds and the second application-state commit is durable.

## 7. Current disposition

- PR #211 extraction and descriptor contract: qualified by its recorded exact-head CI; PR remains draft/open/unmerged.
- Production service lifecycle: NOT IMPLEMENTED / NOT QUALIFIED.
- Production Owner-session adapter: NOT IMPLEMENTED / NOT QUALIFIED.
- Private-key custody and rotation: DESIGN REQUIRED.
- Outbox 512-entry resource budget: NOT MEASURED.
- Coordinated outbox/archive backup and restore: NOT IMPLEMENTED / NOT QUALIFIED.
- Restart/crash/replay/concurrency matrix for the production two-commit protocol: NOT IMPLEMENTED / NOT QUALIFIED.
- Production caller integration: NOT STARTED; approval-gated.
- `offline_tx_receipts`: authoritative and unchanged.
- Live Supabase migration, deployment, permission changes, protected-root/descendant mutation and RECOIN financial operations: not performed.

## 8. Next implementation sequence

1. Design the Owner-session adapter against the existing canonical auth/session interfaces and add contract tests without changing production routes or persistence.
2. Extract a lifecycle supervisor that accepts injected native addon, acceptor, session adapter and key-verification interfaces; do not port environment-based Owner identity/key loading.
3. Add lifecycle tests for partial startup, shutdown, restart and descriptor/resource cleanup.
4. Measure the outbox ceiling and define coordinated backup/restore checkpoint semantics.
5. Implement deterministic crash/replay/concurrency/restore tests.
6. Submit the caller integration as a separate PR only after independent review and explicit Owner approval.

No cycle is earned by this specification or by CI alone.


## 9. Concrete Owner-session adapter integration surface (PR #209 source audit)

Additional source audit at PR #209 head `57debc5b286114e700a4c2e1ef646563eb315ac4`:

- `server.ts` defines `AuthenticatedRequest` with `authUser?: EcosystemUser` and `sessionId?: string`.
- `requireAuth` validates the local HMAC session token through `verifySessionToken`, rejects a revoked `sid`, reloads the internal user by `uid`, rejects missing/suspended users, then assigns `authUser` and `sessionId`.
- The Supabase path calls `verifySupabaseAccessToken`, rejects a revoked stable session ID, reloads the internal user by the resolved internal ID, rejects missing/suspended users, then assigns `authUser` and `sessionId`.
- `requireOwner` authorizes only when the current internal user role is exactly `owner`.
- `server/security.ts` local token payload includes `uid`, `email`, `role`, `sid` and `exp`. The role claim must not be trusted as the current authority; the request path correctly reloads the user from the store.
- `server/supabaseSync.ts` verifies the access token through both Supabase Auth user and claims calls, derives a stable session ID from verified Auth UUID + verified `session_id`, and resolves the Auth UUID to the canonical internal user ID. Email is descriptive only.
- The Supabase verifier returns `authUserId`, but the current `AuthenticatedRequest` does not retain it as a separate field. The adapter must not attempt to reconstruct it from email or caller-supplied IPC fields.

### Required adapter shape

The adapter should accept an opaque, server-created authentication context only after `requireAuth` and `requireOwner` have completed. The context must be created inside the trusted application process and must not be deserialized from a client request as a principal.

Minimum internal fields:
- canonical internal user ID from the reloaded `authUser.id`;
- verified current role from the reloaded user record;
- stable session ID from the verified local token or Supabase verified claims;
- authentication provenance (`local_hmac_session` or `supabase_verified_session`);
- verified Supabase Auth UUID only when the Supabase verification path supplied it;
- issuance/verification time and a bounded operation scope.

The adapter must perform a fresh current-user lookup and `isSessionRevoked(sessionId)` check immediately before authorization. It must require the reloaded role to remain `owner`. For Supabase provenance, the Auth UUID-to-internal-ID binding must remain consistent with the canonical resolver; for local HMAC provenance, the signed local session must remain the source of the internal ID. The adapter must reject incomplete provenance rather than silently downgrade between providers.

The application should pass this principal over a narrowly scoped, authenticated IPC contract. The native service must not accept a bare `ownerSubject`, `sessionBindingSha256`, email, internal ID or role supplied by an untrusted IPC caller and treat it as proof. A session-binding digest is useful only after the trusted application adapter has verified the underlying live session.

### Required race and provenance tests

- Local HMAC session: valid Owner, expired token, revoked `sid`, missing user, suspended user, role downgraded after initial request authentication.
- Supabase session: verified user/claims success, missing `session_id`, invalid claims, missing resolver mapping, resolver error, Auth UUID/internal ID mismatch, revoked stable session.
- Cross-provider isolation: a local session cannot be reinterpreted as Supabase provenance and vice versa.
- Revocation race: revoke the session after request authentication but before the archive operation authorization; the operation must be rejected before nonce consumption.
- Role-change race: downgrade Owner role after request authentication but before authorization; the operation must be rejected before nonce consumption.
- IPC spoofing: reject caller-supplied principal fields, email-derived identity, mismatched session digest and replayed/expired scoped authorization.
- Availability: if the canonical identity resolver or session-revocation store cannot be consulted, privileged archive operations fail closed.

No `server.ts`, auth, store, Supabase or route code was modified by this source audit.
