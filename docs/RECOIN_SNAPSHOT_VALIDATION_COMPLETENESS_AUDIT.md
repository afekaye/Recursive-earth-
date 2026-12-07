# Recursive Earth — RECOIN Cloud Snapshot Completeness and Validation Audit

**Cycle:** 92  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Draft reference:** integrate/competition-recoin-cloud-2026-12-05  
**Status:** Read-only type/store/adapter inspection. No cloud RPC, snapshot hydration, SQL or financial mutation.

## 1. Snapshot completeness

Draft PR #32 getRecoinCloudSnapshot() includes:
- policy;
- all wallets;
- full local RECOIN ledger array;
- ledger initialization timestamp;
- Loved Ones relationships;
- loans;
- Love contributions;
- value registry;
- ULVEES exchanges;
- Negative challenges;
- reinvestments;
- login award timestamps and awarded login session IDs;
- competition programmes.

The snapshot does not include local cloud revision metadata; that is kept separately as recoin_cloud_revision. This separation is reasonable if revision is treated as synchronization metadata, not financial state.

**Correction to Cycle 90 — superseded by Cycle 94:** the initial Cycle 92 correction was wrong because the store.ts file used for the comparison came from draft PR #32, not main. Current main does truncate recoin_ledger to 300 in awardVerifiedRecoin() and awardLoginCoin(). Draft PR #32 removes those caps and serializes the full ledger. Cycle 90's original 300-entry finding was correct. RE-105 still concerns the cloud mutation table being an idempotency index rather than a historical snapshot archive; the current-main local truncation is tracked separately as RE-114/RE-115 in Cycle 94.

## 2. RE-109 — Cloud snapshot validator accepts incomplete financial invariants

### Root cause and evidence
Draft validateRecoinCloudSnapshot() checks broad object/array shapes, but several financially important records are only partially validated:
- policy: only updated_at, enabled and daily_user_cap are checked; reward amounts, reserve ratio, owner approval threshold and billing_enabled are not fully validated;
- wallets: id, owner_id, finite balance/earned_balance/generosity_balance and frozen are checked, but negative balances are accepted and owner_type, owner_label, other balance buckets and timestamps are not validated;
- ledger: id, recipient_id, finite amount and created_at are checked; negative amount, direction, transaction_id, status, source, approval and wallet linkage are not fully validated;
- relationships: IDs and status are checked, but consent timestamps, verification tier/reference, Owner authorization and transfer/loan limits are not fully validated;
- loans: IDs, relationship_id, lender/borrower IDs and finite principal/outstanding balance are checked, but status, zero-interest invariant, consent, approval and due-date rules are not validated;
- most top-level arrays have no explicit count cap; only competition programmes/entries and some nested fields have limits.

### Impact
A malformed or corrupted cloud snapshot can pass application validation and be hydrated into local state with invalid financial policy, negative balances, malformed ledger entries or unauthorized loan/relationship states. No malformed live snapshot was observed; live tables remain empty. This is a draft-code integrity gap.

### Solution
Use strict versioned schemas for every nested record and enforce invariants at both application and database boundaries:
- wallet balances/buckets finite and non-negative; owner_type enumerated; IDs and timestamps valid;
- ledger amount non-negative with direction/category/status enumerations, transaction/event IDs, wallet references and paired debit/credit constraints;
- policy numeric bounds and billing_enabled false unless separately approved;
- relationships require explicit consent, verification tier, Owner authorization and limit bounds;
- loans require interest_rate_bps === 0, valid status transitions, consent and Owner approval;
- cross-record invariants: all wallet references exist, transaction pairings balance, no duplicate event IDs, no orphan loan relationship;
- strict total JSON byte ceiling and per-array count ceilings before network/RPC.

Database RPC should independently validate critical shape/size/revision invariants; do not rely solely on TypeScript validation.

### Alternative
Normalize high-risk wallet/ledger/loan data into relational tables with database constraints and retain JSONB only for non-financial projections. This is more complex but improves enforceability.

### Dependencies/security/data
Schema versioning, canonical field contracts, RECOIN accounting rules, migration provenance (RE-104), full event semantics (RE-105), independent accounting review and disposable database tests. No production schema change is authorized.

### Verification
Fuzz every nested field with negative, NaN/infinite, malformed enum, invalid timestamp, missing reference and oversized array; all invalid snapshots rejected before local mutation. Validate valid full snapshots round-trip exactly. Test database RPC independently, including direct malformed service-role payloads in a disposable project.

**Approval:** draft adapter/schema changes require Owner review before merge. No production change made.  
**Exact next action:** build a complete RECOIN snapshot schema and invariant matrix, then add isolated validator fuzz tests to PR #32.

## 3. RE-110 — Adapter has no application-side total snapshot byte preflight for the database's 8 MiB limit

### Root cause and evidence
Draft migration SQL rejects snapshots whose serialized JSON exceeds 8 MiB. The adapter validates nested shapes but does not calculate canonical UTF-8 byte size before calling the RPC, and most arrays have no count limits.

### Impact
As the ledger, wallets, contributions and competitions grow, the adapter may serialize and send an oversized snapshot only for PostgreSQL to reject it. This can block financial mutations and consume memory/network unnecessarily. It is a bounded failure, but it needs predictable preflight and scaling design.

### Solution
Measure canonical UTF-8 JSON bytes before RPC and reject with a typed size-limit error well below the database ceiling to leave envelope overhead. Add per-array limits and telemetry. For long-term scale, use chunked/versioned event and projection sync rather than increasing the limit blindly.

### Alternative
Use normalized relational/event tables and incremental sync, with the snapshot as a bounded projection.

### Dependencies/security/data
Canonical serialization, DB limit contract, compression/transport budgets, chunk protocol, monitoring and schema versioning.

### Verification
Test sizes below/at/above limit; ensure oversized candidate is rejected before RPC and no local or cloud mutation occurs. Test gradual growth and chunk resume/replay.

**Approval:** adapter/SQL protocol changes require Owner review. No change made.  
**Exact next action:** add canonical byte-size preflight and size-bound tests in isolated PR fixtures.

## 4. RE-111 — Snapshot hydration may revert in-memory state while leaving primary file updated

### Root cause and evidence
Draft PR #32 applyRecoinCloudSnapshot() snapshots prior in-memory values, mutates all RECOIN fields and revision, calls void persistToDisk(), then checks lastPersistError. On any persistence error it restores in-memory fields and returns false. The shared persistToDisk writes primary first and .last-good second (RE-102). If primary succeeds but .last-good fails, lastPersistError is set after primary already contains the new snapshot; applyRecoinCloudSnapshot then restores only memory, not the primary file bytes.

### Impact
The running process may hold the previous in-memory snapshot while the primary state file contains the newer cloud snapshot. After restart, the newer snapshot may load, creating different state depending on whether the process restarted. This is a concrete manifestation of RE-102 and a cloud hydration consistency hazard.

### Solution
Use a typed persistence outcome with exact prior-byte rollback or journaled candidate commit. Only revert in-memory state when the primary commit is proven not committed. If primary committed but last-good failed, keep the candidate in memory, report committed_degraded, mark redundancy stale and reconcile before further financial operations.

### Alternative
Use a dedicated atomic state adapter with one authoritative file/journal or a transactional local database.

### Dependencies/security/data
RE-060/073/101/102, candidate-state commit API and fault-injection tests. Preserve exact primary/last-good bytes and cloud revision.

### Verification
Inject failure after primary rename but before .last-good; assert memory, primary, last-good and reported outcome are consistent. Restart and compare. Test failure before primary commit separately.

**Approval:** persistence/hydration source changes require explicit Owner approval. No change made.  
**Exact next action:** include applyRecoinCloudSnapshot in the journaled persistence migration and add a dedicated failure-injection test.

## 5. Cycle acceptance and preservation

Read-only source inspection of draft PR #32 and current-main ledger append paths. No RPC, data hydration, financial mutation, SQL, schema, permission, secret, backup, canonical root or protected descendant changed. No tests run.

RE-109–RE-111 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Cycle 90's original ledger-cap finding is correct; the intermediate Cycle 92 correction was erroneous and is superseded by Cycle 94.

**Next cycle:** Cycle 93 — build isolated RECOIN snapshot validator fixtures for wallet, ledger, policy, relationship, loan and payload-size invariants; test rejection/round-trip without live data.


## Cycle 94 correction
The Cycle 92 branch comparison used the draft PR #32 store.ts (which removes the ledger cap) while describing it as current main. Current-main blob 030aee399229c5a0a5975eac80343fec101173f3 has ledger.slice(0,300) in awardVerifiedRecoin() and awardLoginCoin(). Cycle 90's original finding was correct. This document's earlier contrary statement is superseded; see RE-114/RE-115 in Cycle 94.