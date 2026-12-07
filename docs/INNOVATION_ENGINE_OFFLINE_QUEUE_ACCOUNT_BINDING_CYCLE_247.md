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
A standard-library Python reference model and **19 tests** cover account partitioning, cross-account replay rejection, grant subject mismatch, correct attribution, expiry, not-yet-valid grants, revocation, scope and payload tampering, endpoint/transaction/base-revision substitution, principal-scoped idempotency, conflicting transaction-ID reuse, identical retries and descendant ownership.

Independent review identified an idempotency flaw in the initial model: any valid mutation reusing an already-processed account/transaction ID was treated as an identical retry. The model now stores a fingerprint per (principal, transaction ID), accepting only an identical retry and rejecting conflicting reuse. The first CI run after this change failed because one descendant-evolution path still used set semantics after the registry became a dictionary. The stale call was corrected.

**Verified result:** GitHub Actions run `47855450747` passed the corrected source/test commit `d46a2cbc3eac08a1691d4eafe15ee50f4aa7c1a0`: **19 tests, 0 failures, 0 errors**. Pull-request run `47855471105` independently reran the 19-test suite successfully. Application validation run `47855471060` passed canonical/server TypeScript validation, server/test TypeScript validation, persistence/authorization tests and production build. Additional typecheck/build run `47855471104` passed.

These results verify the isolated reference model and unchanged application baseline only. They do not implement or verify account partitioning in real IndexedDB or the production Express reconciliation endpoint, and do not test restart persistence or actual browser account switching.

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
