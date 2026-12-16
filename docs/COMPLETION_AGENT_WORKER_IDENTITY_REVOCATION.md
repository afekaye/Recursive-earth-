# Completion-agent worker identity and revocation design (Agent 1)

Status: source-grounded design-only security gate. No worker identity, credential, endpoint, authentication middleware, permission, database, production store, deployment, or runtime behavior is implemented or changed by this document.

## 1. Current source baseline

Reviewed against main `334de7caccfa906218dd23c9cd58f4ea2849d126` and the Agent 1 branch contracts:

- `server/completionAgent.ts` defines pure task lifecycle transitions. It has no worker authentication, credential registry, revocation check, process identity, or side-effect enforcement.
- `docs/COMPLETION_AGENT_WORKER_CONTRACT.md` correctly treats workers as narrowly scoped execution identities, not Owner/user/admin principals; it prohibits Owner sessions and broad service-role credentials.
- `server.ts` currently models authenticated application users through `req.authUser` and `req.sessionId`. Its `requireOwner` checks the user role and is not a worker authentication mechanism.
- `server/store.ts` exposes `isSessionRevoked(sid)` and `revokeSession(sid)`. The latter mutates `revoked_session_ids` and calls `persistToDisk()`, whose current contract does not return a durable commit outcome. It is unsuitable as the worker credential revocation authority without a separately qualified persistence contract.
- Existing completion journal code is development/test-only and must not be treated as a production worker credential store.

No current worker process or endpoint exists. The design below is prospective.

## 2. Identity model: worker principal, not user

Each worker installation or isolated worker instance receives a unique immutable `worker_id` and a distinct credential identity. Do not reuse:
- Owner or family member accounts;
- Recursive Earth browser/session tokens;
- Supabase Auth user IDs or service-role keys;
- GitHub account tokens;
- shared team-wide bearer secrets;
- credentials embedded in task payloads, source, client bundles, logs or checkpoints.

A worker principal contains only:
- immutable worker ID;
- lifecycle state: `pending`, `active`, `suspended`, `revoked`, or `retired`;
- credential key ID and credential generation;
- allowed task-type/schema capabilities;
- explicit read/write resource scopes;
- software build identity and approved deployment environment;
- creation, activation, expiry and revocation timestamps;
- monotonic registry revision and audit-event references.

The worker principal must not contain an Owner role, general user permissions, arbitrary filesystem/network access, database migration privileges, or authority to create/approve/revoke Owner approvals.

Unknown worker IDs, unknown credential generations, unknown task types, and unspecified capabilities are default-deny.

## 3. Credential issuance and storage

Credential issuance is an Owner-governed, separately approved operation. The proposed protocol is:
1. Owner reviews the worker purpose, environment, capabilities, scopes, expiry and resource limits.
2. Server creates a one-time enrollment challenge bound to worker ID, environment, policy version and short expiry.
3. Worker proves possession of a generated asymmetric private key, preferably hardware/OS-keystore protected where available; the private key never leaves the worker.
4. Server activates the public-key identity only after Owner authorization and durable audit receipt.
5. Worker receives only the minimum signed credential/certificate required for its audience and capability set.

Prefer asymmetric proof-of-possession (for example, a short-lived signed request or mutually authenticated channel) over a reusable static bearer secret. The exact protocol and cryptographic libraries require independent review before implementation.

If a symmetric secret is unavoidable for a constrained environment:
- generate high entropy using a cryptographically secure random generator;
- display/deliver it once through an approved secure enrollment channel;
- store only a keyed verifier/digest where practical, never the raw secret;
- use a unique secret per worker and credential generation;
- never put secrets in task payloads, logs, telemetry, crash dumps or health responses;
- support immediate revocation and planned rotation;
- do not copy a secret into source control or provider configuration by default.

Do not store worker private keys or raw credentials in Recursive Earth JSON state, the completion journal, Supabase tables, backup archives, or ordinary environment logs. Define owner-controlled key custody, recovery, export and rotation separately. A credential lost without a safe recovery method is revoked and re-enrolled, not reconstructed from logs.

## 4. Authentication proof and request authorization

A future worker request must prove all of the following:
- cryptographic proof matches the registered worker public key or approved credential verifier;
- credential issuer, audience, algorithm and key ID are allowlisted;
- issued-at, not-before and expiry are valid under server time and bounded clock-skew policy;
- request method, canonical path, body digest, timestamp and unique nonce are bound to the proof;
- nonce has not been consumed within the replay-protection window;
- worker registry record is active at the authoritative current revision;
- credential generation matches the current registry generation;
- task type, schema, operation and resource scopes are explicitly allowed;
- task lease belongs to this worker and remains current;
- any required Owner approval is active, exact-scope, unexpired and unrevoked.

Never trust a worker ID, capability, role, task owner, lease expiry, timestamp, approval state or credential generation supplied only in the request body. Derive identity and authority from verified cryptographic proof and authoritative server-side records.

Worker authentication must populate a separate `req.workerPrincipal` (or equivalent typed context), not `req.authUser`. Worker routes must use dedicated worker authorization middleware. They must not call `requireOwner` or impersonate an Owner to reuse existing route guards.

## 5. Revocation model and semantics

Revocation is authoritative registry state, not merely a local in-memory cache or an unverified list append.

Each worker record has a monotonically increasing `credential_generation` and registry `revision`. Each issued credential is bound to both. Revocation increments the generation and transitions the principal to `revoked` (or `suspended` for a reversible policy hold) in one durable, audited transaction. All credentials from prior generations then fail.

Support explicit scopes:
- **single credential revocation**: revoke one key ID while leaving other registered keys active only if policy explicitly permits;
- **worker-wide revocation**: increment the worker generation and deny every credential for that worker;
- **environment/tenant suspension**: disable a precisely scoped group only through a separately approved operation;
- **planned rotation**: allow a bounded overlap only when the old credential remains explicitly active and the new one is proven; emergency revocation has no overlap.

Revocation must be idempotent and return an explicit durable outcome: committed, conflict, failed-before-commit, or commit-uncertain. Do not treat a successful in-memory mutation, HTTP response, or current `revokeSession()` return as durable revocation evidence.

### Request-time enforcement

- Check current credential generation and status on every state-changing request.
- Do not rely on long-lived positive authorization caches. If a cache is introduced, its maximum staleness must be explicit and must be incompatible with any operation requiring immediate revocation unless a strongly consistent fence is checked at the side-effect boundary.
- On authoritative store outage, stale registry, uncertain revocation commit, or unavailable fence, fail closed for all worker mutations and protected side effects.
- A worker may finish local computation after revocation, but it must not checkpoint, renew, claim, complete, or perform any externally visible side effect.
- A lease token alone does not override credential revocation.
- A credential rotation never silently reactivates a revoked worker or revives an expired lease.

### In-flight side effects and the revocation race

A request-time check alone cannot eliminate a race where revocation commits after authorization but before an external side effect. Therefore:
- every side effect must have a durable intent/outbox record bound to worker ID, credential generation, task ID/revision, lease generation, approval reference, action and idempotency key;
- the side-effect dispatcher must re-check the current worker generation and all required approval/lease state immediately before dispatch;
- the downstream operation must be idempotent and, where possible, accept a fencing generation or idempotency key;
- where a downstream system cannot enforce fencing or deduplication, the handler must remain read-only or use an independently reviewed prepare/commit/reconcile protocol;
- revocation and dispatch authorization need a defined linearization point in the selected durable adapter. If that cannot be proven, the operation remains blocked.

Revocation cannot retroactively undo a side effect already accepted by a downstream system. Record this limitation honestly and provide an Owner-visible list of in-flight intents requiring reconciliation.

## 6. Suspension, recovery and rotation

- Suspension is a durable deny state and cannot be cleared by the worker.
- Reinstatement requires Owner review, explicit new credential generation, fresh proof of possession, and an audit event; never simply flip a revoked credential back to active.
- Key rotation creates a new key ID and generation. Test old-key rejection, new-key activation, overlapping windows, rollback attempts and crash between activation steps.
- If worker host compromise is suspected, revoke worker-wide, stop its leases, quarantine affected tasks and preserve evidence. Do not automatically delete task data or abandoned locks.
- If the registry or revocation ledger is corrupt/unavailable, no worker may mutate tasks. Recovery requires read-only evidence capture, Owner-authorized recovery and independent verification.
- Backup/restore must preserve credential generations and revocation tombstones. Restoring an older backup must not resurrect revoked credentials; require a monotonic revocation high-water mark or equivalent anti-rollback anchor outside the rollback domain.

## 7. Audit and privacy requirements

Every enrollment, activation, denied authentication, capability denial, rotation, suspension, revocation, reinstatement and recovery operation must create a tamper-evident audit event containing:
- event ID and monotonic registry revision;
- worker ID and key ID (never secret material);
- actor principal and authorization evidence reference;
- operation, reason code, policy version and outcome;
- affected credential generation;
- server receipt time and transaction ID;
- prior and resulting record digests;
- independent audit-anchor receipt where required.

Do not log bearer tokens, private keys, raw symmetric secrets, request signatures, full sensitive task payloads or medical/personal records. Rate-limit failed proofs and protect audit endpoints against enumeration.

## 8. Required acceptance tests

1. Valid proof for active worker and allowed scope succeeds.
2. Invalid signature, unknown key ID, unknown worker, wrong issuer/audience/algorithm and expired/not-yet-valid proof fail.
3. Replayed nonce, duplicate request, altered body digest, method/path substitution and timestamp outside skew window fail.
4. Suspended, revoked, retired or unknown credential generation fails.
5. Worker A cannot use Worker B's proof, lease, task, checkpoint or capabilities.
6. Worker cannot set Owner role, call Owner-only routes, create/revoke approval, or mutate approval state.
7. Capability tests prove default-deny for unknown task types, schema versions, resources, network targets and side effects.
8. Revocation racing with claim, heartbeat, checkpoint, completion and side-effect dispatch has deterministic, documented outcomes.
9. After worker-wide revocation commits, every old credential and lease is denied.
10. Credential-only revocation does not accidentally revoke unrelated worker keys unless policy explicitly defines that scope.
11. Rotation crash tests prove no old credential resurrection and no unapproved overlap.
12. Store unavailable, stale, corrupted or commit-uncertain: worker mutations fail closed.
13. Revocation acknowledgement is not returned as committed without durable read-back and required audit receipt.
14. Same idempotency key/same request returns the original result; same key/different digest conflicts.
15. Backup restore cannot resurrect a revoked credential generation.
16. Worker host compromise workflow revokes, quarantines and preserves evidence without deleting records.
17. Logs, errors, traces, checkpoints and health responses contain no credentials or private keys.
18. In-flight side-effect race tests prove fencing/idempotency or demonstrate that unsupported actions remain disabled.
19. Linux, macOS and Windows key storage, process identity, filesystem permissions, rotation and revocation qualification.
20. Independent security review of cryptographic protocol, credential custody, registry transaction, cache consistency, replay protection and side-effect fencing.

## 9. Implementation sequence and blockers

1. Keep worker endpoints and processes unimplemented.
2. Review the selected cryptographic proof-of-possession protocol and key custody model.
3. Select a durable worker registry/revocation adapter with explicit transaction outcomes and anti-rollback protection.
4. Define the revocation/side-effect linearization point and downstream fencing contract.
5. Implement isolated unit, concurrency, crash and failure-injection tests without production wiring.
6. Obtain explicit Owner authorization for any production credential store, secrets, endpoints, host provisioning or deployment.
7. Integrate behind disabled-by-default configuration only after independent security review and platform qualification.

Current blockers: no worker runtime; no worker identity registry; no approved credential issuer or key custody; no production revocation adapter; no durable transaction-returning store contract; no side-effect dispatcher/fencing; no cross-platform worker qualification. This document does not claim any of these blockers are resolved.
