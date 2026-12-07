# Cycle 247 — offline queue account ownership and cross-account replay

## Finding and direct evidence
RE-241 is confirmed in the inspected `main` branch (`b26e12c1ec15377759ac540bac60be9c15c77473`):
- `src/lib/offlineSync.ts` stores all mutations in one IndexedDB object store (`mutation_queue`) and `listOfflineMutations()` returns every record without an account filter.
- `OfflineMutation` in `src/types/recursiveEarth.ts` has no originating principal, authorization grant, or account partition key.
- `src/App.tsx` submits the full queue to `POST /api/sync/reconcile` using the currently authenticated session.
- `server.ts` passes the current `req.authUser` to `store.reconcileOfflineMutations`.
- In `server/store.ts`, queued descendant creation is executed as that replaying actor. Consequently, a mutation created while account A was active may be attributed to account B after an account switch. Evolution has an ownership check, but the queue is not consistently principal-bound.
- The server checks the global processed transaction ID set before checking any origin principal because no origin principal is represented. This also leaves transaction replay status unscoped to an account.

The issue is not hypothetical: the current data model and call path establish the cross-account replay path. This is a source-level finding, not a claim of live exploitation.

## Resolution design in this isolated reference model
- Partition local queue reads by originating account. Account switching must never present another account's pending records for replay.
- Bind each queued operation to a server-issued, signed, short-lived offline authorization grant. The grant binds subject, exact method/endpoint scope, issue time, expiry and grant ID.
- On replay, the server must validate the grant signature, grant revocation, time window, exact subject match, and exact operation scope against the authenticated principal before idempotency lookup or any mutation.
- Attribute creation to the validated grant subject, not an arbitrary client-supplied owner field.
- Scope idempotency by authenticated principal and transaction ID. A different principal must not receive an idempotent-success response for another account's transaction.
- Preserve the existing descendant-owner check for evolution.
- On account switch, queue reads are filtered to the current principal; other account records remain stored and untouched. Unreadable storage remains distinct from an empty queue.

## Prototype tests
A standard-library Python reference model and 17 tests cover queue partitioning, A-to-B replay rejection, grant subject mismatch, attribution, expiry, not-yet-valid grants, revocation, scope tampering, exact endpoint/method scope, signed payload integrity, transaction/endpoint/base-revision substitution, per-account idempotency, replay-status privacy and descendant ownership. The one-use grant now signs the mutation ID, transaction ID, endpoint, method, payload digest and base revision as well as the principal and validity window, preventing a valid grant from being repurposed for altered queued work. Independent review found that the first idempotency implementation accepted any new valid mutation reusing an already-processed transaction ID. The processed record is now a per-account transaction-to-fingerprint mapping: identical retries are idempotent, while conflicting reuse is rejected. Two additional tests cover both outcomes.

**Verified result:** Initial GitHub Actions run `47854207290` passed the earlier 13-test model. The model was then strengthened to bind each one-use grant to the exact mutation envelope (payload digest, mutation/transaction IDs, endpoint/method and base revision), adding four substitution/tampering tests. The first 17-test run exposed a fixture collision: both test accounts used the same local mutation ID, causing the in-memory queue fixture to overwrite one record. The fixture was corrected to use distinct IDs. GitHub Actions run `47854616027` passed on corrected source/test commit `87d180673063bed011753883acbc161f9bc3990b`: **17 tests, 0 failures, 0 errors**. A subsequent pull-request validation on head `c7d94652077eb9033a66e09d2f15ea8d20436c96` also passed the dedicated 17-test prototype workflow (run `47854713248`) and all three application checks: server TypeScript, canonical TypeScript, production build, and persistence/authorization test jobs (run `47854713306`), plus typecheck/build (run `47854713702`). These CI runs do not integrate the prototype or verify real IndexedDB/Express account switching; they establish that the existing app baseline still passes and the isolated reference model passes.

## Critical trust boundary
A plain `user_id` stored in IndexedDB is only a UI partition key and is attacker-controlled. It is not an authorization control. Production must not trust a client-supplied account ID. The server-issued signed grant is the security boundary; its signing key must remain server-side, grants must be narrowly scoped, one-use and short-lived, and cryptographically bound to the authenticated principal and exact immutable mutation envelope. Revocation must be checked online. Offline actions without a valid cached grant must remain queued and require re-authentication/re-authorization rather than being replayed under a different account.

HMAC is used only as a test stand-in here. Production requires reviewed asymmetric or equivalent server-protected signing, key rotation/revocation, grant issuance policy, secure storage and audit controls.

## Acceptance criteria
1. Queue listing and replay are account-partitioned.
2. A queue item created under A cannot be replayed under B, including create operations.
3. Server validates a server-issued grant before idempotency or state changes.
4. Each grant is bound to the exact payload digest, mutation ID, transaction ID, endpoint, method and base revision.
5. Grants bind principal, method, endpoint, issue/expiry and revocation state.
6. Rejected cross-account replay leaves both queue item and server state unchanged.
7. Idempotency keys are principal-scoped, bind the exact mutation fingerprint, and do not disclose another principal's transaction status; conflicting reuse is rejected.
8. Owner checks and existing server authorization remain enforced.
9. Tests cover account switching, grant expiry/revocation/tampering, retries, and restart persistence. Restart persistence remains a production integration acceptance test, not covered by this in-memory model.
10. Production integration requires explicit Owner authorization; this prototype does not change application source, database, permissions, deployment or queue data.

## Resolution register
- RE-241: source root cause evidenced; reference-model remedy drafted. Independent review found and corrected an idempotency fingerprint flaw in the prototype; the updated suite is pending CI. Production remediation remains open pending grant architecture review and Owner authorization.
- RE-240: separate identity/session draft has CI evidence; integration/review pending.
- RE-143 / RE-144: preserve original evidence; no closure asserted.
- Durable atomic writer fencing and anti-rollback transaction: open.
- Independent storage durability, immutable provider versions and read-back: open.
- Replicated commit authority and recovery fault testing: open.
- Production identity binding, receipt ACLs and asymmetric signing/key custody: open.
- Backup/restore, session revocation, QPU fail-closed and integration findings: open and carried forward.

## Scope and status
Prototype and documentation only. No application source, production runtime, database/Supabase, deployment, permissions, credentials, backup, live queue contents, protected roots/descendants, or canonical progress ledger changed. This work is not counted until independent security review and Owner acceptance of the remediation approach are complete.
