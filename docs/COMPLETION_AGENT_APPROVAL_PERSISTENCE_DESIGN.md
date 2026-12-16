# Completion-agent Owner approval persistence design (Agent 1)

Status: source-grounded design-only gate. This document makes no code, schema, authentication, database, permission, production-route, deployment, or runtime change. It does not authorize use of Supabase as the approval authority. The completion journal remains development/test-only.

## 1. Source baseline reviewed

Reviewed on 2026-12-16 against main `334de7caccfa906218dd23c9cd58f4ea2849d126`:

- `server.ts` defines `requireAuth` and `requireOwner`. The Recursive Earth signed-session branch verifies the signed token, checks `store.isSessionRevoked(payload.sid)`, resolves the local user, then sets `req.authUser` and `req.sessionId`.
- The Supabase fallback calls `verifySupabaseAccessToken(token)`, resolves the local user by verified email, and sets `req.sessionId = sb_<authUserId>`. It does not call `store.isSessionRevoked(req.sessionId)` in the reviewed path.
- `server/supabaseSync.ts` implements `verifySupabaseAccessToken` by calling Supabase Auth `auth.getUser(token)` and returns only `authUserId` and normalized email. It does not return a verified per-session identifier.
- `server/store.ts` persists revoked session IDs in `revoked_session_ids`. `revokeSession` appends an ID and calls `persistToDisk()`.
- `server/store.ts`'s `persistToDisk` serializes the in-memory state and writes the primary state file and then the `.last-good` file with separate atomic file writes. It catches persistence errors, stores `lastPersistError`, and returns no success/failure result.
- `recordAudit` mutates the in-memory audit list, applies retention, calls `persistToDisk()`, starts `syncAuditLogToSupabase(full)` without awaiting it, and returns the audit entry. It does not provide a transaction result proving that both the audit entry and another state mutation committed together.
- The completion journal adapter is separate development/test infrastructure. It is not the production `RecursiveEarthStore`, and it is not wired to production authentication or routes.

These findings mean that existing `requireAuth` + `requireOwner` are necessary authorization foundations, but the current Supabase fallback and current store write methods are not sufficient evidence for a high-impact, durable, atomic Owner approval operation.

## 2. Authentication decision before any approval endpoint

### Safe initial policy

Until Supabase fallback revocation semantics are deliberately implemented and tested, high-impact completion approvals must accept only a verified Recursive Earth signed Owner session whose exact `sid` passes the local revocation check. This restriction belongs in a dedicated approval authorization guard, not as an undocumented assumption about every caller of `requireAuth`.

The guard must independently verify:
1. the signed token is valid and unexpired;
2. its exact session ID is not locally revoked;
3. the local user exists, is the configured Original Owner, and is not suspended;
4. Owner identity is resolved from server-side state, never from request fields;
5. fresh step-up proof is valid for the approval action, exact task, exact task revision, exact payload digest, exact policy version, and current session;
6. the approval preview has not expired or been consumed, and all bound digests/revisions still match.

Do not accept a client-supplied role, actor ID, email, session ID, approval ID, step-up result, or audit record as authority.

### Supabase fallback is not yet session-scoped

The current helper returns a Supabase Auth user ID, not a per-session ID. The current `sb_<authUserId>` value is therefore user-scoped rather than demonstrably session-scoped. Simply adding a local revoked-list check against this value would make one fallback logout potentially invalidate every fallback access token represented by the same user ID. That may be a deliberate global-user revocation policy, but it is not equivalent to revoking one login session and must not be introduced accidentally.

Before enabling Supabase fallback for approvals, choose and test one explicit policy:
- derive a per-session identifier from claims that are cryptographically verified and whose semantics are confirmed against the deployed Supabase Auth configuration; or
- explicitly define fallback revocation as global per-user revocation and ensure logout, refresh, concurrent sessions, and reauthentication behave accordingly; or
- disallow Supabase fallback for approval actions and retain the signed-session-only guard.

Do not decode an unverified JWT and treat its claims as trusted. Do not infer revocation from successful `auth.getUser(token)` alone. Verify refresh-token rotation, sign-out, global sign-out, password reset, user suspension/deletion, and already-issued access-token behavior with tests against the actual configured Supabase Auth semantics before changing this policy.

## 3. Why the existing store cannot be the approval transaction

The current store's persistence method has no durable commit result and writes primary and `.last-good` as separate file replacements. A failure between those writes can leave the two files at different generations. The method catches errors rather than propagating a commit result to its caller.

The current audit method also persists separately and starts remote audit synchronization asynchronously. A caller cannot infer from a returned audit object that the state mutation and audit event were committed atomically, nor that the remote sync succeeded.

Therefore:
- Do not implement approval by mutating an approval field, calling `recordAudit`, and returning success.
- Do not treat a successful method return from current `persistToDisk` callers as durable-commit evidence.
- Do not use a fire-and-forget Supabase audit projection as the approval transaction.
- Do not write an approval only into the development journal and represent it as production authority.
- Do not retrofit these semantics into the general-purpose store as an incidental change in this PR.

A production approval adapter needs an explicit commit contract: committed, rejected/conflict, failed-before-commit, or commit-uncertain. It must be possible to read back the committed transaction by idempotency key after a timeout or process crash.

## 4. Required transactional record model

The selected production adapter must commit the following as one atomic transaction or one recoverable, fenced generation:
- immutable task identity and payload digest;
- expected task revision and resulting task revision;
- approval decision (approve/reject/revoke) and decision status;
- Owner principal ID and verified session reference (never raw bearer token);
- step-up proof reference and verification metadata (never reusable proof secret);
- policy version and exact approval scope;
- idempotency key and canonical request digest;
- matching task lifecycle event;
- audit outbox receipt with stable event ID and canonical digest;
- transaction/generation ID and server-assigned timestamp.

Approval scope must bind at least task ID, task type/schema, payload digest, task revision, action, policy version, and any explicit side-effect scope. A change to any bound value invalidates the approval. Approval cannot be copied to another task, revision, payload, handler version, or action.

Use strict compare-and-swap on the task revision and approval state. Concurrent approvals, revocation, task mutation, or policy changes must produce one winner or an explicit conflict; never last-write-wins.

### Approval state machine

Use explicit non-authorizing intermediate states:
- `prepared`: read-only preview created; no authority granted.
- `pending_audit_anchor`: approval decision and audit outbox committed locally, but independent audit anchoring is not yet confirmed; workers must treat this as not approved.
- `active`: exact approval and its audit receipt are durably committed and the required independent audit anchor has been verified.
- `rejected`: immutable rejection decision; no execution authority.
- `revoked`: immutable revocation event; no further execution authority.
- `expired`: approval expired by server policy; no execution authority.
- `uncertain`: commit outcome cannot be established; workers fail closed pending reconciliation.

If the independent audit sink is unavailable, leave the approval pending and block the protected side effect. Do not silently downgrade to local-only approval. The audit outbox and approval decision must be in the same authoritative transaction; a separate delivery process may anchor the outbox event, then activate the approval through a second audited compare-and-swap transition.

## 5. Durable adapter options and selection gates

Evaluate adapters without provisioning or changing any production service:

1. **Transactional relational adapter**: a database transaction can atomically update task, approval, lifecycle event, idempotency record, and audit outbox. Before selection, establish actual project ownership, RLS/privilege boundaries, identity mapping, backup/restore, migration approval, availability, and read-back semantics. Supabase must remain a replaceable provider and must not become project authority. No schema migration or cloud write is authorized by this design.
2. **Single-generation local durable adapter**: a reviewed generation store may atomically activate one complete snapshot containing tasks, approvals, events, idempotency records, and audit outbox. It needs a proven cross-process fence, crash recovery, directory durability qualification, immutable evidence, and per-OS testing. The current development journal is not automatically qualified for this role.
3. **Existing RecursiveEarthStore extension**: not acceptable as-is. It would require a separately designed transaction API, explicit persistence outcomes, primary/last-good generation coordination, locking/fencing, durable audit outbox, failure injection, and compatibility testing. Do not assume the existing two-file writes form one transaction.

The choice must be recorded with a threat model, operational ownership, failure model, restore procedure, and portability/export plan. No provider is selected by this document.

## 6. Idempotency, uncertain commits and recovery

- Idempotency key is generated by the trusted client or server under a documented scope and is bound to the canonical request digest.
- Same key + same digest returns the original decision/transaction result.
- Same key + different digest is a conflict and security event.
- On timeout or lost response, the caller queries the authoritative store by idempotency key; it must not issue a new approval key and retry blindly.
- A commit-uncertain result blocks worker execution and requires read-only reconciliation against the transaction ID, approval ID, task revision, event ID and audit outbox digest.
- Recovery must preserve before/after bytes and append receipts; no automatic rollback or lock reclamation.
- Revocation is a new durable event and cannot erase the original approval. Worker authorization must re-check current approval state at the point of each protected side effect, not only at initial claim.

## 7. Required acceptance tests

1. Signed Owner session: valid, expired, malformed, wrong-signature and locally revoked session outcomes.
2. Supabase fallback: prove current fallback behavior; prove no approval accepted through fallback under signed-session-only policy.
3. Supabase session semantics: concurrent sessions, one-session logout, global logout, refresh rotation, password reset, account suspension/deletion, and access-token expiry; no unverified claim is trusted.
4. Owner authority: missing local Owner, suspended Owner, non-Owner roles, client-supplied Owner fields, and role changes during preview all reject.
5. Step-up: missing, expired, replayed, wrong-session, wrong-task, wrong-payload, wrong-revision, wrong-policy and wrong-action proofs all reject.
6. Scope binding: approval for payload A cannot authorize payload B, a later revision, another handler version, or another side effect.
7. Concurrency: two approvals, approval-vs-revocation, approval-vs-task-update, and approval-vs-policy-change have one deterministic winner or conflict.
8. Atomicity: inject failure before and after every write boundary for task, approval, event, idempotency, outbox, audit anchor and activation.
9. Crash recovery: restart before commit, after commit before response, after outbox delivery, and during activation; reconcile exactly one durable outcome.
10. Idempotency: same key/same digest returns same result; same key/different digest conflicts; timeout lookup does not duplicate approval.
11. Audit outage: approval remains non-active and no protected worker side effect can run until anchoring completes.
12. Audit integrity: event ordering, canonical digest, duplicate delivery, tampering, missing anchor, retention and restore are independently verified.
13. Persistence failure: adapter reports failed or uncertain explicitly; no success response is possible without required read-back.
14. Worker isolation: worker cannot create, approve, reject, revoke, edit or activate Owner approval; revoked/expired/pending/uncertain approval blocks side effects.
15. Portability: export/import and backup/restore preserve approval, event, idempotency and audit evidence without replay or rollback.
16. Independent security review covers authentication, session revocation, step-up, transaction boundaries, outbox, replay, recovery and worker enforcement.

## 8. Implementation sequence and blockers

1. Keep approval routes unimplemented.
2. Complete the signed-session-only approval guard design and tests; separately resolve whether Supabase fallback should be session-scoped or globally revoked.
3. Define and independently review the durable adapter contract and commit outcomes.
4. Define audit outbox, independent anchor, key ownership/rotation/recovery and outage behavior.
5. Implement isolated adapter tests with injected failures before connecting any production store.
6. Obtain explicit Owner approval for the selected production integration, schema changes (if any), routes, and rollout.
7. Implement behind disabled-by-default configuration; run security review and Linux/macOS/Windows qualification.
8. Only after verified evidence, consider enabling any approval route or worker side effect.

Current blockers: no production approval adapter; no verified per-session identifier from the Supabase helper; no transaction-returning commit API in the existing store; no independent audit anchor for approval decisions; no production route or worker. This is a source-grounded design, not implementation or a claim that these blockers have been fixed.


## 9. Explicit session-revocation and Owner-field enforcement contract

### Durable session revocation

The existing `RecursiveEarthStore.revokeSession(sid)` and `persistToDisk()` methods are not an acceptable durable authorization boundary as currently implemented: the revocation method returns no outcome, while persistence may be blocked or may catch a write error and return normally. An in-memory revocation entry is not proof that the denial will survive restart.

A future authoritative revocation operation must:
- return exactly one explicit result: `committed`, `conflict`, `failed_before_commit`, or `commit_uncertain`;
- on `committed`, include a stable transaction/revocation ID, monotonic generation, and read-back receipt proving the exact session tombstone and audit-outbox event;
- atomically commit the revocation tombstone, idempotency record and audit outbox, or use a separately qualified fenced-generation protocol;
- treat timeout, process termination, write exception and lost acknowledgement as uncertain unless authoritative read-back proves otherwise;
- reconcile uncertainty by stable transaction/idempotency key before retrying; never retry with a fresh key blindly;
- fail closed for high-impact authorization whenever revocation status or durable commit cannot be established;
- preserve revocation tombstones and monotonic generations across backup, restore and export/import; restore must not resurrect revoked sessions;
- make revocation effective at the authoritative commit linearization point, with no positive authorization cache allowed to outlive that point.

The existing `persistToDisk()` must not be represented as a transaction or changed incidentally to imply these guarantees. Any production implementation requires a separate design, failure-injection tests and explicit Owner authorization.

### Worker transition cannot mutate Owner approval

The worker-facing task transition boundary must not accept an unrestricted `CompletionTask` replacement that allows a worker to set, replace, clear or toggle `owner_approval_required` or `owner_approval_reference`.

Required enforcement:
1. Define worker transition input types that omit both Owner approval fields; do not expose a generic patch or arbitrary task replacement to workers.
2. In the authoritative adapter transaction, load the current task under the same revision/CAS boundary and preserve the two Owner approval fields from authoritative stored state.
3. Reject any legacy or untyped command whose proposed approval fields differ from the stored values, before any task, event, idempotency or outbox mutation.
4. Provide separate Owner-only operations for preparing, committing and revoking approval. They must resolve the approval record from authoritative storage and bind task ID, task type/schema, payload digest, task revision, action, policy version, expiry, revocation state and side-effect scope at commit time.
5. A non-empty approval reference is only a pointer, never proof of approval. Worker completion must re-read the authoritative approval state and require an active, unexpired, unrevoked decision matching the exact task revision and action at the protected side-effect boundary.
6. Tests must prove worker attempts to set, replace, clear and toggle approval fields fail without changing task, event, idempotency or audit state; expired, revoked, mismatched and pending approvals must not authorize completion.

The current PR #232 memory adapter now contains a test-only reference guard for the set/replace/clear cases. It is volatile test infrastructure only and does not implement production authorization or durable storage. Independent review remains outstanding.


## 10. Exact-main Owner middleware review — direct Supabase bearer fallback

Reviewed source: `server.ts` at main `334de7caccfa906218dd23c9cd58f4ea2849d126`, `requireAuth` around lines 123–202, `requireOwner` around lines 205–239, login/logout around lines 464–566, and Owner route declarations from approximately line 623 onward.

### Finding

`requireAuth` accepts two distinct authentication paths:

1. A Recursive Earth signed session token. This path verifies the local token and checks `store.isSessionRevoked(payload.sid)`.
2. A direct Supabase access-token fallback. This path calls `verifySupabaseAccessToken(token)`, maps the verified Supabase identity to a local profile by email, and sets `req.sessionId = sb_<authUserId>`. It does not check the local revoked-session list.

`requireOwner` then checks only that `req.authUser` exists and its local role is `owner`. It does not require a locally signed Recursive Earth session or a verified per-session identifier. Therefore a direct Supabase access token that resolves to the local Owner profile can satisfy the same Owner middleware as a locally signed session. This is a source-level authorization-boundary gap; it is not evidence of account compromise.

Important distinction: the normal Supabase password-login route first authenticates through Supabase and then issues a new Recursive Earth signed token with a fresh random `sid`. That path is not the same as presenting a direct Supabase access JWT to `requireAuth`. The compatibility login path need not be removed merely to close the direct-fallback privilege gap.

### Logout durability consequence

The local logout route calls `store.revokeSession(req.sessionId)`, clears the archive cookie, and responds `{ ok: true }`. The current `revokeSession` returns `void`; it calls `persistToDisk()`, which may return early when persistence is blocked or catch a write error and return normally. Consequently, logout can report success without proving that the local revocation tombstone was durably committed. This creates a restart/replay risk if the revocation existed only in memory.

The synthetic direct-Supabase fallback ID is user-scoped rather than session-scoped. Treating it as an ordinary per-session revocation key would silently change semantics toward account-wide revocation and must not be used as a substitute for a real session identifier.

### Required correction design — no production change made

- Add an explicit authentication provenance/session assurance field to the request context, derived only by the trusted authentication middleware and never from request body/header claims.
- Keep direct Supabase bearer fallback available only for routes whose policy explicitly accepts that assurance level. It must not satisfy `requireOwner` or any high-impact Owner/step-up/approval operation.
- Require a verified local signed-session `sid` for Owner authority, and check its authoritative revocation state on every protected request.
- Preserve the normal Supabase password-login flow that issues a local signed Recursive Earth session, subject to the same local revocation and Owner policy as other signed sessions.
- Change logout semantics only as part of a separately approved durable-revocation implementation. Do not return successful durable logout until a committed outcome/read-back is established; on uncertain outcome, fail closed and expose a safe reconciliation path.
- Do not use `sb_<authUserId>` as a per-login session key. If global account revocation is required, model and name that separately from individual session revocation.

### Required tests

1. Direct Supabase access JWT mapped to an Owner is denied by `requireOwner` and every high-impact Owner route.
2. Supabase password login that returns a local signed session is accepted only while its exact local `sid` is valid and unrevoked.
3. Local Owner signed session revoked before request is denied; revocation after restart remains effective.
4. Logout with persistence blocked, write failure, process termination and lost acknowledgement never reports durable success without authoritative read-back.
5. Concurrent logout/replay and refresh-rotation cases have deterministic session-level versus account-level semantics.
6. Non-Owner local users, suspended Owner profiles, malformed tokens and stale role claims remain denied.
7. Archive-session cookie and any route that authenticates it are reviewed independently; a route-specific cookie must not bypass local revocation or Owner assurance requirements.

This finding is additional to the previously documented synthetic session-ID and persistence-return issues. It remains an unimplemented design/remediation item; independent security review is still outstanding.


### Additional route-specific Owner archive finding

The separate `GET /api/owner/project-archive` route does not use `requireAuth` / `requireOwner`; it implements its own authentication. A valid locally signed session is checked against `isSessionRevoked(payload.sid)`, but when the supplied bearer token is not a valid local signed token, the route calls `verifySupabaseAccessToken`, maps by email, and accepts the result when the local profile role is `owner`. This independently reproduces the direct-Supabase-to-Owner privilege path for project archive download. The HttpOnly `re_archive_session` cookie contains the local signed token and is scoped to the archive path; that cookie path correctly takes the local signature/revocation branch when valid.

The correction must cover both the shared Owner middleware and this custom archive handler (or refactor the route to a single reviewed Owner-authentication boundary). Do not fix only `requireOwner` and leave the archive route as a parallel bypass. Tests must cover direct Supabase bearer, valid archive cookie, revoked archive cookie, malformed cookie, and non-Owner profile.

### Scope note on current repository evidence

The main-branch tree currently contains no checked-in representative backup archives or backup-state fixtures. Therefore the new PR #232 parser caps have not been calibrated against a real project backup fixture in this review. The 64 MiB raw envelope, 48 MiB ciphertext and 128 MiB plaintext ceilings in `server/backupManager.ts` are existing distinct constraints; they must not be collapsed into the raw JSON parser limit. Use owner-authorized sanitized representative fixtures or a generated schema-faithful fixture before selecting aggregate member/token defaults for production.


## 11. Concrete local-store revocation journal design

The current store is a JSON snapshot with primary and last-good files. Its existing write sequence is not a transaction spanning both files. A revocation written to the primary snapshot but not the last-good snapshot can be lost later if recovery falls back to the older last-good image. Merely changing `persistToDisk()` to return a boolean would not close that rollback path.

### Proposed isolated design

Use a dedicated append-only revocation journal as the authoritative deny source, separate from the replaceable state snapshot:

- Each record contains schema version, monotonically increasing sequence, unique revocation event ID, idempotency key, exact session ID (or a keyed digest if the chosen lookup model supports it), timestamp, actor/reason metadata, previous-record digest and current-record digest.
- Append one canonical, bounded record using a stable open file descriptor; complete the write, fsync the journal descriptor, and fsync the parent directory when the journal is first created. Do not unlink/recreate the lock or journal inode during normal operation.
- Serialize writers through a stable coordination mechanism. The first implementation must explicitly declare and enforce its process model; an in-process promise queue alone is not cross-process safety. If more than one server process can write the store, use a reviewed cross-process lock or transactional database adapter before enabling this design.
- After fsync, read back the exact record and verify sequence, event ID and digest. Only then return `committed` with a receipt. A duplicate idempotency key with the same digest returns the original receipt; a different digest conflicts.
- If a write or acknowledgement fails after append may have started, return `commit_uncertain`, retain a local deny overlay for that session, and reconcile by the same idempotency key. Never retry with a fresh key until authoritative lookup proves the first operation did not commit.
- On startup, validate and replay the journal before serving authenticated requests. A malformed, truncated, discontinuous or unverifiable journal must fail closed for high-impact Owner authorization; it must never be silently discarded or replaced by a snapshot.
- Apply journal tombstones over the primary snapshot, last-good recovery image, backup import, export/import and restore. A restored snapshot may add revocations but may never remove or roll back a committed tombstone or sequence.
- Keep individual session revocation distinct from account-wide revocation. Do not encode account-wide semantics using the synthetic `sb_<authUserId>` key.

### Outcome semantics

- `committed`: exact durable record read back and verified after fsync; receipt includes event ID, sequence, digest and idempotency key.
- `conflict`: idempotency key or sequence conflicts with existing authoritative state; no new record is appended.
- `failed_before_commit`: the implementation proves no append was started and no durable state changed.
- `commit_uncertain`: append may have reached durable storage, but the operation cannot prove its final outcome. Deny the affected session locally and reconcile before permitting privileged work.

The local session is considered revoked at the journal's durable commit point. The authentication middleware must consult the replayed journal (or a cache whose invalidation is synchronously tied to the committed generation) on every privileged request.

### Failure-injection matrix

Inject termination/failure:
1. Before opening journal.
2. After open, before first byte.
3. During partial record write.
4. After complete write, before fsync.
5. After fsync, before read-back.
6. During read-back.
7. After read-back, before HTTP response.
8. During startup replay with truncated final record, invalid digest, sequence gap or duplicate event.
9. During primary snapshot write, last-good write and recovery fallback.
10. During backup export/import and restore with a newer journal generation than the snapshot.

For each point, prove the outcome is one of committed/conflict/failed-before-commit/commit-uncertain, no false success is emitted, retries are idempotent, and no restart/restore path resurrects a revoked session.

This is a proposed design, not an implementation. It must be reviewed independently and authorized before touching `server/store.ts`, authentication middleware, backup/restore or production persistence.


### Direct-fallback logout is not an effective local revocation

The source path also shows a concrete mismatch: `/api/auth/logout` calls `revokeSession(req.sessionId)` for both authentication paths, but the direct Supabase fallback in `requireAuth` does not call `isSessionRevoked` on subsequent requests. Thus, even if the synthetic `sb_<authUserId>` tombstone is durably stored, the direct Supabase bearer fallback ignores that tombstone and can authenticate again while Supabase still accepts the access token. If persistence fails, the tombstone may not survive at all. This is distinct from the ambiguity of whether the synthetic ID represents one session or all sessions.

Do not describe local logout as revoking a direct Supabase access token under the current implementation. The remediation must either reject direct Supabase bearer fallback for routes requiring local logout/revocation semantics, or implement a separately reviewed verified token/session revocation design whose identity, expiry, refresh rotation, storage, and failure behavior are explicit. The fallback must never be permitted to satisfy Owner authorization while that design is unresolved.
