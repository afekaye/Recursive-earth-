# Completion-agent Owner approval and audit contract (Agent 1)

Status: design-only security contract. No route, credential flow, store mutation, approval record, audit table, permission change, or production integration is implemented by this document.

## 1. Existing authority boundary reviewed

The current `server.ts` authentication flow:

- `requireAuth` verifies the bearer session token, checks the session ID against `store.isSessionRevoked`, reloads the current user from the store, and rejects missing or suspended users.
- The Supabase access-token fallback verifies the token server-side and resolves the local ecosystem user by email.
- `requireOwner` requires `req.authUser` and checks the current local user role is exactly `owner`; unauthorized attempts are recorded as security incidents.
- Existing Owner authentication and audit events are recorded by `RecursiveEarthStore`.
- `CompletionAgentStore.commit()` intentionally requires the worker update to preserve `owner_approval_required` and `owner_approval_reference`. Worker commits cannot change either field.

This is a sound separation principle, but it does not yet constitute a completion-agent approval workflow. No approval endpoint exists, no durable approval ledger is defined in code, and the current journal has no Owner-only operation for persisting an approval and corresponding event atomically.

## 2. Authority rules

1. Owner authority comes only from server-verified authentication middleware and the current user record. Never accept `role`, `owner_id`, `actor_email`, `approved_by`, or an approval reference supplied by the request body as proof of authority.
2. Approval routes must run `requireAuth` followed by `requireOwner`. They must not be mounted behind a weaker client-side guard or rely on the desktop registry's `ownerOnly` flag.
3. Re-check the current Owner account and session state at the time of approval commit. Reject suspended, revoked, expired, replaced, or otherwise invalid sessions.
4. Require step-up Owner re-authentication for high-impact approvals. The proof must be verified server-side, scoped to this approval action, short-lived, one-use, and never stored in logs or the journal. Do not treat an existing 12-hour bearer token alone as fresh step-up proof.
5. Do not permit worker credentials, task payloads, callbacks, retries, scheduler metadata, or task event fields to create, change, revoke, or impersonate Owner approval.
6. Approval is task-specific and payload-specific. Bind it to immutable task ID, task type, payload digest, required approval policy/version, requested action, and a human-readable decision summary/digest.
7. A task payload change requires a new approval. An approval for one task or digest cannot be replayed for another task, a changed payload, or a different action.
8. Approval must not authorize forbidden side effects: production migration/deployment, database or permission changes, protected-root or `re_descendants` changes, RECOIN financial transactions, external sharing, or physical quantum hardware remain separately gated by the existing Owner authorization rules.

## 3. Approval record

A durable approval record should contain:

- globally unique approval ID and one-time nonce;
- task ID, task type, immutable payload digest and task revision observed at approval;
- approval policy/version and action scope;
- decision (`approved` or `rejected`) and bounded reason/summary;
- authenticated Owner user ID resolved server-side;
- authenticated session ID or non-reversible session reference;
- step-up authentication method and verification timestamp, without credentials or reusable proof;
- created/expiry timestamps and one-time consumption state;
- request idempotency key and canonical request digest;
- linked task event ID, audit event ID, and resulting task revision;
- approval evidence digest and external audit receipt reference.

Never place passwords, bearer tokens, session secrets, raw private payloads, or step-up proof in task events, audit details, URLs, or client-visible responses.

## 4. Atomic approval operation

Approval must be one transaction at the authoritative persistence layer:

1. Authenticate Owner and validate step-up proof.
2. Load the task from the authoritative journal; verify exact task ID, task type, payload digest, status, revision, approval requirement and policy.
3. Reject if the task is already terminal, cancelled, stale, or its payload/revision changed since the approval preview.
4. Check approval idempotency. Same key + same canonical request digest returns the original result; same key + different digest conflicts.
5. Create the immutable approval record and append the Owner approval event.
6. Set the task's approval reference and increment its revision in the same atomic transaction as the approval event and durable audit receipt/outbox entry.
7. Return success only after durable commit and read-back verification.

The current development journal's `commit()` explicitly prevents changing Owner approval fields. Do not weaken that worker path. Add a separate, narrowly scoped Owner-authorized store operation or a distinct approval ledger with a transaction that proves atomic linkage to the task. The implementation must prove that task approval state, approval record, event and audit evidence cannot disagree after a crash.

If audit persistence is unavailable, do not commit approval. If commit outcome is uncertain, return an explicit uncertain state and reconcile by idempotency key; do not create a second approval or report a definite failure that encourages replay.

Rejection should be recorded as an immutable decision event with the same task/payload binding. It must not set an approval reference or make a task eligible to succeed.

## 5. Revocation and lifecycle

- Approval can be revoked only through a separate authenticated Owner action with step-up proof, reason and audit event.
- Revocation must be durable and linked to the exact approval ID, task ID and payload digest.
- A revoked approval must prevent task success even if a worker already holds a lease.
- Task success must atomically check that the referenced approval exists, is approved, unexpired if expiry applies, unrevoked, and bound to the exact current task digest/policy.
- Reapproval after revocation requires a new approval ID and nonce; never reactivate or rewrite the prior approval record.
- Session revocation after approval does not retroactively erase a valid already-committed decision, but high-risk task commit policy may require the Owner session to remain valid until the decision transaction commits.
- Define expiry semantics explicitly. If an approval expires before task completion, require renewed Owner approval; do not silently extend it.

## 6. Audit and tamper evidence

Use the existing audit vocabulary where compatible, but define dedicated event types such as:

- `COMPLETION_OWNER_APPROVAL_REQUESTED`;
- `COMPLETION_OWNER_APPROVED`;
- `COMPLETION_OWNER_REJECTED`;
- `COMPLETION_OWNER_APPROVAL_REVOKED`;
- `COMPLETION_OWNER_APPROVAL_EXPIRED`;
- `COMPLETION_OWNER_APPROVAL_DENIED`;
- `COMPLETION_OWNER_APPROVAL_COMMIT_UNCERTAIN`.

Audit fields should identify actor, session reference, task, approval, payload digest, policy version, outcome and correlation ID. Keep sensitive payload contents out of audit details. Record denied attempts without echoing secrets or exposing whether protected task IDs exist to unauthenticated callers.

The journal snapshot checksum is not a cryptographic signature or an independently protected audit ledger. Before production approval, define an external append-only audit receipt or protected digest anchor, retention policy, key ownership, rotation/recovery, and independent verification procedure. The Owner approval and audit record must not be stored only inside the same replaceable journal snapshot they are intended to protect.

## 7. Endpoint shape (proposed, not implemented)

All routes below are proposals and must be mounted with `requireAuth` then `requireOwner`:

- `POST /api/owner/completion/tasks/:taskId/approval-preview`: read-only preview; no approval mutation.
- `POST /api/owner/completion/tasks/:taskId/approve`: step-up verified, idempotent approval transaction.
- `POST /api/owner/completion/tasks/:taskId/reject`: immutable rejection decision.
- `POST /api/owner/completion/approvals/:approvalId/revoke`: step-up verified revocation.
- `GET /api/owner/completion/tasks/:taskId/audit`: read-only audit view with payload redaction.

Request validation must enforce bounded JSON size, strict allowlisted fields, schema/version checks, CSRF protections if cookie auth is ever used, rate limits, replay-resistant idempotency, safe error messages, and no mass assignment. No endpoint should expose arbitrary task payloads or raw journal files.

## 8. Required acceptance tests

1. No bearer token, invalid token, expired token, revoked session, suspended Owner, missing local Owner record, or invalid Supabase identity: reject.
2. Steward, Love, restricted and suspended roles: reject and record security incident; no approval state change.
3. Client-supplied `role: owner`, actor ID, Owner email, approval reference, session ID, or audit event: ignored/rejected; never confers authority.
4. Valid Owner session without fresh step-up proof: reject high-impact approval.
5. Invalid, expired, replayed, wrong-scope, wrong-session, or wrong-task step-up proof: reject.
6. Payload digest, task revision, approval policy, or task status changes after preview: reject commit.
7. Same idempotency key and same digest: return the same approval; same key and different digest: conflict.
8. Concurrent approvals: one transaction wins; no duplicate approval or event.
9. Crash/fault injection before and after approval record, task update, event append, audit outbox and final commit: all recover to one consistent result or explicit uncertain state.
10. Audit persistence failure: no approval success.
11. Worker attempts to set, replace, or clear Owner approval: reject.
12. Revoked/expired approval: worker completion fails even with a valid lease and checkpoint.
13. Approval for payload A cannot authorize payload B, another task, or another action.
14. Approval and audit read endpoints redact secrets and enforce Owner authorization.
15. Rate-limit and security-incident behavior is tested without leaking task existence or sensitive values.
16. Independent security review confirms authority derivation, transaction atomicity, step-up proof, idempotency and tamper-evident audit.

## 9. Current status

- Existing `requireAuth` and `requireOwner` are the required server-side authorization foundation.
- No completion approval endpoint or durable approval ledger is implemented.
- The development journal intentionally blocks worker mutation of Owner approval fields.
- No production route, permission, identity, audit schema, database or journal behavior has changed.
- This document defines acceptance requirements only. It is not evidence that Owner approval has been implemented or tested.


## 10. Authentication implementation caveat found during source review

The current server has two `requireAuth` paths:

- The Recursive Earth signed-session path calls `store.isSessionRevoked(payload.sid)` before resolving the current user.
- The Supabase access-token fallback calls `verifySupabaseAccessToken()`, which delegates to Supabase Auth `getUser(token)`, and then sets `req.sessionId` to `sb_<authUserId>`. In the reviewed `requireAuth` code, this fallback does not call `store.isSessionRevoked(req.sessionId)`.

Therefore a future Owner approval route must not assume that the shared `requireAuth` middleware currently applies the same local revocation check to both token paths. Before approval endpoints are implemented, either:
1. require a Recursive Earth signed Owner session with the existing explicit local revocation check and a fresh step-up proof; or
2. extend and test the Supabase fallback's session revocation semantics so that a revoked Supabase session is rejected server-side before `requireOwner` succeeds.

The chosen behavior must be documented and tested against actual Supabase Auth semantics, including refresh/revocation behavior. Do not infer revocation from successful `getUser(token)` alone. This is a source-level design finding, not evidence of a currently exploitable bypass or a change to current authentication behavior.
