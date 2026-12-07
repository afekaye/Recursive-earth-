# RECOIN — Full-History, Idempotency and Genesis Accounting Design

**Cycle:** 95  
**Status:** Design-only proposal. No SQL, schema, wallet, ledger or database changes.
**Related issues:** RE-060, RE-062, RE-073, RE-105, RE-114, RE-115, RE-116, RE-117.

## 1. Design objective

Establish a complete, durable, append-only financial event history for RECOIN with double-entry conservation, stable idempotency, explicit genesis/opening balances, immutable reversals, and independently verifiable projections. The existing application and database remain unchanged until separate Owner approval.

RECOIN must remain an internal ecosystem accounting unit unless the Owner separately authorizes a different legal/financial status. Unverified valuations, contributions and rewards are not confirmed financial value.

## 2. Proposed logical data model

### A. Transaction header
- transaction_id (UUID, immutable);
- transaction_type (issuance, reward, transfer, allocation, reserve movement, reversal, genesis);
- actor_id and actor identity provenance;
- source_type/source_id and verification evidence reference;
- idempotency_scope and idempotency_key;
- canonical_payload_hash;
- policy_version and approval/consent references;
- status (pending, committed, rejected, reversed, needs_review);
- created_at/committed_at;
- reversal_of_transaction_id where applicable.

Unique constraint: same actor/scope/idempotency_key can commit once. Reuse with different payload hash must conflict. Financial idempotency records must not expire merely because UI history is paginated.

### B. Immutable postings
Each committed transaction has at least two postings:
- posting_id;
- transaction_id;
- wallet_id;
- debit_units;
- credit_units;
- unit_code/version;
- created_at.

Constraints:
- exactly one of debit_units or credit_units is positive for each posting;
- both are finite non-negative integer units (or approved fixed-precision decimal if the Owner defines fractional RECOIN);
- sum(debits) equals sum(credits) per transaction;
- wallet references exist;
- no update/delete by application roles; corrections use compensating transactions.

A transfer creates a debit posting to the source wallet and a matching credit posting to the destination wallet. A reward/issuance must identify the approved funding/issuance account and policy basis; it cannot silently create value without provenance.

### C. Wallet balance projection
Maintain a current balance projection per wallet, updated in the same database transaction as postings. The event journal is authoritative; the projection is rebuildable. Every projection includes last_transaction_id and revision. Reconciliation recomputes balances from postings and compares them with projections.

### D. Idempotency and daily anti-farming controls
Maintain a permanent idempotency record for each financial event, independent of bounded UI history. Store actor, source event, payload hash, outcome and committed transaction ID.

Maintain per-user/day aggregates transactionally from committed postings. A daily cap must not depend on the last 300 UI-visible ledger entries. The same event ID with a changed payload is rejected.

### E. Genesis/opening-balance register
Every pre-existing wallet balance must be represented by:
- a verified genesis transaction and balanced source/destination postings; or
- a signed opening-balance record with provenance, Owner approval, cutover timestamp and reconciliation evidence.

Do not invent historical genesis events. If source history cannot be recovered from verified backups/audit evidence, record an explicit opening balance at an Owner-approved cutover and clearly label the unavailable pre-cutover provenance.

### F. Versioned cloud snapshots
Retain current snapshot as a projection, but add versioned snapshot checkpoints with monotonic revision, previous-hash link, content hash, creation timestamp and restore verification. Mutation metadata remains a replay/idempotency index, not a substitute for the financial event ledger.

## 3. Migration and recovery plan

### Phase 0 — Read-only discovery
1. Inventory current wallets, balances, ledger entries, policies and event IDs.
2. Inventory all existing local/last-good/manual/pre-operation backups without deleting or rewriting them.
3. Compare backup versions and recoverable historical ledger entries by stable IDs and hashes.
4. Produce a per-wallet reconciliation report: current balance buckets, recoverable ledger postings, unexplained differences, missing genesis and duplicates.
5. Do not change balances or infer missing events.

### Phase 1 — Owner policy approval
Approve unit precision, issuance source, genesis/opening-balance policy, freeze semantics, reward approval, daily cap, reversal policy, retention and external validation requirements.

### Phase 2 — Isolated proof of concept
Build schema and transaction functions in disposable PostgreSQL only. Test atomic posting, idempotency, concurrency, failure injection, offline replay and restoration. No live project.

### Phase 3 — Shadow migration rehearsal
Use a verified copy of a backup in an isolated environment. Convert existing ledger entries to candidate events, identify missing debit/credit legs and calculate opening balances. Produce before/after reconciliation; do not write to live wallets.

### Phase 4 — Approval-gated production migration
Only after explicit Owner approval: create additive schema, migrate records with provenance, reconcile every wallet, verify counts/hashes, and keep cloud feature gate disabled until the Owner authorizes activation.

### Phase 5 — Staged activation
Run shadow comparison, then limited canary under Owner oversight. No transfer, lending, rewards or external settlement until accounting, security and recovery checks pass. Rollback must restore the pre-migration verified snapshot without deleting history.

## 4. Alternatives

**Preferred:** relational append-only transaction/posting journal plus rebuildable balance projection and versioned snapshots. Strongest double-entry and idempotency enforcement.

**Alternative:** full append-only JSONB event array plus permanent unique idempotency index and versioned full snapshots. Faster migration from current store but weaker database-level validation and queryability.

Do not solve the 300-entry cap by merely increasing 300 to a larger number; the authoritative history must not be bounded by UI retention.

## 5. Security, privacy and governance

- Private schema; no browser direct table access.
- Server-side service role only through narrowly scoped RPC.
- Owner approval and participant consent are explicit records, not UI-only checks.
- Immutable audit records for every commit/rejection/reversal.
- No unverified contribution/reward/valuation treated as financial value.
- No negative wallet balance, duplicate idempotency key, hidden issuance or silent ledger truncation.
- Frozen-wallet semantics must be Owner-defined and applied consistently.
- Offline actions remain pending until server-side reconciliation and commit receipt.
- Financial writes fail closed if durable persistence, idempotency or reconciliation is unavailable.

## 6. Verification acceptance

1. Full history survives >300, >10,000 and multi-year synthetic event volumes.
2. Debit/credit conservation holds for every transaction.
3. Same key/same payload retry returns the original receipt; same key/different payload conflicts.
4. Concurrent duplicates create one effect.
5. Daily caps remain accurate after UI pagination and large event volumes.
6. Genesis balances have approved provenance and reconcile exactly.
7. Freeze, consent, Owner approval, reversal and dispute workflows pass.
8. Snapshot version restore reconstructs identical balances and event IDs.
9. Crash during each write phase cannot create partial postings or false success.
10. Offline retries reconcile without duplicate financial effects.
11. Independent reviewer can reproduce every wallet balance from immutable postings.
12. No production data is used in test fixtures.

## 7. Approval and next action

This document is a design proposal only. It does not authorize SQL, DDL, migration, wallet changes, data seeding, cloud sync activation, transfers, borrowing/lending or external financial activity.

**Exact next action:** produce the read-only per-wallet reconciliation report from current-main source semantics and existing verified backup inventories, clearly separating observed balances from recoverable historical postings. Do not inspect or alter protected roots/descendants and do not change any wallet.
