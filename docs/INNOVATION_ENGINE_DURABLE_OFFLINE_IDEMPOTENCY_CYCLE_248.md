# Recursive Earth — Cycle 248: Durable offline idempotency reference model

Date: 2026-12-07  
Base: `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`  
Branch: `prototype/cycle-248-durable-offline-idempotency-2026-12-07`  
Scope: isolated prototype and tests only; no production application integration.

## Source evidence carried forward

The live `main` source was inspected before this prototype:

- `src/lib/offlineSync.ts` stores queue entries in a single IndexedDB object store keyed by local mutation ID; `OfflineMutation` has no originating principal or grant fields.
- `src/App.tsx` reads the complete queue and posts it to `/api/sync/reconcile` through the current authenticated session.
- `server.ts` calls `store.reconcileOfflineMutations(mutations, user)`.
- `server/store.ts` uses a global `processed_tx_ids` list, checks transaction ID without binding it to principal or mutation content, and caps the list at 2,000 entries.

This confirms that Cycle 247's account-binding prototype addresses a real live-source defect, but the prototype is not integrated into the application.

## Cycle 248 model

`docs/prototypes/durable_offline_idempotency.py` is an isolated SQLite reference model. It demonstrates:

1. A composite primary key of authenticated principal plus transaction ID.
2. A SHA-256 fingerprint over mutation ID, transaction ID, endpoint, method, canonical payload and base revision.
3. Exact retries return the original recorded result; conflicting reuse is rejected.
4. Different principals may independently use the same transaction ID.
5. New execution requires a valid grant; revoked grants block both execution and receipt lookup.
6. An expired grant does not prevent an authenticated, non-revoked principal from retrieving the exact prior result; it cannot authorize a new operation.
7. Receipt and illustrative effect rows are inserted in one SQLite transaction.
8. SQLite writer serialization and uniqueness prevent two concurrent requests from both applying the same principal/transaction pair.
9. No automatic 2,000-record eviction exists in the reference model.

A focused GitHub Actions workflow runs the isolated Python test suite when the prototype files change.

## Acceptance criteria

- [x] Principal-scoped transaction identity represented in schema.
- [x] Exact mutation fingerprint binding represented.
- [x] Conflicting transaction-ID reuse rejected.
- [x] Same transaction ID isolated across principals.
- [x] Exact retry survives ledger object recreation / database reopen.
- [x] Expired-grant replay semantics explicitly tested.
- [x] Revoked-grant lookup denied.
- [x] Receipt/effect atomic transaction represented and rollback tested.
- [x] Concurrent duplicate submissions tested.
- [x] More than 2,000 entries retained and oldest receipt remains replay-protected.
- [x] Independent GitHub Actions run `47863431253` on exact test commit `24cc066903626192c53c44b57fa246580dbdb10f`: **9/9 tests passed**; log confirms `Ran 9 tests`, `OK`.
- [ ] Production integration, real grant verification and real mutation effects: not implemented.
- [ ] Restart/crash/power-loss and multi-process behavior on the selected production database: not independently validated.

## Security and data implications

The principal identifier must be derived from the authenticated server session, never accepted from the queued payload. The grant must bind the principal, mutation ID, transaction ID, endpoint, method, payload digest, base revision, expiry and revocation state. The authenticated identity and grant revocation status must be checked before returning a prior receipt.

The prototype's SQLite transaction illustrates the atomicity requirement; it does not establish that the current JSON-backed Recursive Earth store can provide equivalent guarantees. The live store's business mutation, receipt, sync revision and audit event would all need a single durable transaction or a rigorously specified transactional outbox / commit protocol. External side effects must not occur before that commit boundary.

No ledger-retention deletion policy is implemented. If a retention policy is later required, it must preserve replay safety through permanent compact tombstones or an independently proven expiry/high-water protocol. Simply deleting old receipts would re-enable old transaction IDs.

## Alternatives and blockers

**Preferred production direction to evaluate:** a transactional database ledger with unique constraint on (principal_id, transaction_id), immutable fingerprint/result, and mutation effects committed in the same transaction. This must be compared against the existing live Supabase schema and application architecture; no database choice is authorized by this prototype.

**Alternative if retaining file-backed storage:** a single-writer durable journal with fsync, atomic snapshot/manifest protocol, crash recovery, and explicit cross-process fencing. A process-local mutex or append to the existing capped JSON array is insufficient for multi-instance guarantees.

**Blockers:** Owner approval for production integration and database/schema selection; actual offline grant issuance and cryptographic verification; transaction boundary design; migration/backfill plan for existing processed IDs; retention/tombstone policy; security review; independent crash and concurrency tests.

## Safe containment until remediation

Do not claim production offline reconciliation is account-isolated or durably idempotent. Keep unbound/unverifiable queued mutations pending for review; never attribute them to the currently signed-in account merely because that account is active. Preserve existing queues and records. No SQL, Supabase, production source, deployment, permission, backup, canonical root or descendant change was made.

## Verification

The focused test workflow `47863431253` passed on commit `24cc066903626192c53c44b57fa246580dbdb10f`: **9/9 tests passed**, including injected effect-write failure rollback, concurrent duplicate submission, persistence after reopening, principal isolation, expired/revoked grant behavior, and retention beyond 2,000 records. The normal repository PR verification workflow `47863356528` also completed successfully for PR #73. A green prototype suite does not make the live implementation production-ready.

## Mandatory resolution record

- Finding: global transaction-ID replay guard is not principal/content-bound and is capped at 2,000 IDs.
- Root cause: in-memory global processed-ID list, no authenticated-principal partition or mutation fingerprint.
- Resolution this cycle: isolated durable SQLite reference model and focused regression suite.
- Independent verification: pending GitHub Actions execution.
- Production status: unresolved; no production change authorized or performed.
- Next action: review CI output and compare transactional backend options against existing live schema without applying changes.
