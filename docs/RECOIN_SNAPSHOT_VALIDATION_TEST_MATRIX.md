# RECOIN Snapshot Validation — Required Invariant and Test Matrix

**Cycle:** 93  
**Target under review:** draft PR #32 validateRecoinCloudSnapshot()  
**Status:** Test specification only. No production/draft validator code changed and no cloud data used.

## 1. Current test coverage observed

Draft PR #32 tests/recoinSupabaseSync.test.ts contains 14 tests. The domain validation test exercises Love contribution category, value registry external-market claim, ULVEES self-transfer, Negative challenge severity, reinvestment allocation bounds, negative Love contribution reward and invalid timestamp.

The inspected test file does not currently contain focused invalid-fixture tests for:
- wallet negative balances, owner_type and balance bucket completeness;
- ledger negative amount, direction/status, transaction ID and wallet references;
- policy numeric bounds and billing_enabled;
- relationship consent/verification/Owner authorization/limits;
- loan interest_rate_bps/status/consent/approval;
- cross-record wallet/relationship/transaction consistency;
- total JSON byte size before RPC.

This is a test-coverage finding, not a test failure. The existing 14-test suite was inspected but not executed in this cycle.

## 2. Required test matrix

| Domain | Valid fixture | Invalid fixtures that must be rejected |
|---|---|---|
| Snapshot envelope | schema_version 1, complete required arrays | missing required array, unknown version, non-object policy |
| Policy | bounded reward/cap/reserve values, billing disabled | negative or unsafe numeric values, cap overflow, billing_enabled true without explicit release policy, malformed updated_at |
| Wallet | valid owner_type, IDs, non-negative buckets, timestamps | negative balance/bucket, NaN/infinity, unknown owner_type, missing owner_id, malformed timestamp, duplicate wallet ID |
| Ledger | positive amount with explicit direction/status/source/transaction | negative amount, invalid direction/status/category, missing transaction ID, missing wallet reference, duplicate event ID, inconsistent debit/credit pair |
| Relationship | both consent records, approved tier, Owner authorization, bounded limits | active without both consents, active without Owner authorization, invalid tier, negative/oversized limits, participant self-link |
| Loan | zero interest, valid relationship, borrower/lender consent and Owner approval before active | non-zero interest, active without approval, missing consent, negative principal/outstanding, outstanding > principal, invalid relationship reference |
| Love contribution | allowed category/status, bounded fields and score | negative reward/score, invalid category/status, overlong text, missing contributor |
| Value registry | internal-only claim and provenance | external_market_claim true, negative valuation, missing provenance hash, malformed legal status |
| ULVEES | distinct wallets, non-negative amount and valid status | same from/to wallet, negative amount, missing wallet/registry reference, invalid status |
| Negative challenge | allowed severity/risk state, bounded arrays | manufactured risk accepted, invalid severity, unbounded weakness/contradiction arrays |
| Reinvestment | allocation 0–100 and approval provenance | allocation outside range, negative units, approved without approver |
| Competition | valid kind/status/entries and capped totals | invalid status, excessive programs/entries/evidence, unsafe submission URL |
| Cross-record | all wallet IDs/relationship IDs resolve; event pairs conserve value | orphan references, unbalanced paired entries, duplicate transaction/event IDs |
| Payload size | canonical UTF-8 size below configured ceiling | payload at/above 8 MiB ceiling; reject before RPC |

## 3. Critical accounting invariants

1. Every wallet balance is finite and non-negative.
2. Ledger amounts are non-negative magnitudes; direction determines debit/credit.
3. Every financial mutation has stable transaction_id/event_id and idempotency key.
4. Paired debit/credit postings conserve value; no orphan debit or credit.
5. Wallet references resolve to existing wallets and ownership types.
6. Opening balances have explicit approved provenance.
7. Transfers require valid relationship, consent and policy limits.
8. Loans remain zero-interest under current policy and cannot become active without both parties' consent and Owner approval.
9. Reward entries require verified source and approved policy; unverified valuation is not money.
10. Snapshot import cannot enable billing or external settlement.

## 4. Validation layering

- **TypeScript adapter:** strict versioned schema, field bounds, enum checks, canonical byte-size preflight, cross-record validation.
- **PostgreSQL RPC:** independently enforce snapshot version/size, expected revision, mutation idempotency, actor/action bounds and critical financial invariants.
- **Store hydration:** validate again before mutating state; use typed persistence outcomes and rollback (RE-111).
- **UI:** surface invalid snapshot/degraded sync as blocked; never silently fall back to unsynchronized financial writes while cloud gate is enabled.
- **Independent accounting verification:** reconcile wallet balances against full ledger and report differences before activation.

## 5. Test execution plan

1. Build valid canonical snapshot fixtures from a disposable in-memory RecursiveEarthStore.
2. Clone and mutate one field per invalid case; assert validator rejects before RPC or local state mutation.
3. Assert valid fixture round-trips byte-stably through canonical serialization.
4. Run cross-record conservation and reference checks.
5. Generate large synthetic ledgers and test byte-size preflight.
6. Run SQL RPC contract tests in a disposable Supabase/PostgreSQL project only after Owner approves use of that project; never use live project.
7. Run restart/hydration fault injection for RE-111.

**Pass criteria:** every invalid fixture is rejected; valid fixtures preserve all fields; no local/cloud state mutation occurs on validation failure; no test uses production credentials/data.

## 6. Approval and next action

No production code, draft PR code, SQL, schema, cloud data, credentials or permissions changed. No tests executed. This matrix is a proposed acceptance contract, not a claim that the current validator passes it.

**Approval:** implementation in draft PR #32 can proceed as isolated tests/prototype only; merging, schema changes and cloud activation require separate explicit Owner approval.

**Exact next action:** create a test-only branch from the draft PR head, add the missing wallet/ledger/policy/relationship/loan/size cases, and use the failures to guide a separately reviewed validator hardening patch. Keep PR #32 Draft and cloud sync disabled.
