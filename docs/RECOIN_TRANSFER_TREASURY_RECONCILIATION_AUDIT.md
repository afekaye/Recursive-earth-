# RECOIN — Transfer, Treasury/Reserve Semantics and Read-Only Reconciliation Report Design

**Cycle:** 99  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Source-only accounting review and report template. No wallet balances or transaction records were read or changed.

## 1. Current source semantics

### Transfer behavior
Current-main transferRecoin() in server/store.ts:
- requires hasRecoinAccess(actor);
- rounds Number(input.amount) and rejects values <=0;
- blocks user-to-user transfers;
- permits non-Owner transfers only to the canonical Treasury wallet; other system-wallet transfers require Owner;
- rejects frozen source/destination wallets;
- checks source earned_balance >= amount;
- subtracts amount from source balance and earned_balance;
- adds amount to destination balance and earned_balance;
- creates one ledger entry with wallet_id=destination and verified_source_id=source;
- records audit and calls persistToDisk();
- returns only {ok:true}, without a stable transaction receipt/idempotency key.

Positive controls: explicit RECOIN permission, P2P disabled, Owner gate for non-Treasury system wallets, frozen-wallet check and earned-balance restriction.

### Treasury/reserve and issuance behavior
- Treasury and 15-Year reserve have code-defined starting balances but no genesis postings (RE-117).
- awardVerifiedRecoin credits the recipient; when intelligence_pool_id is provided it also credits the intelligence wallet by the same amount (RE-126).
- awardLoginCoin credits the user wallet without a corresponding funding debit.
- LOVE ULVEES records Treasury as the source but does not debit Treasury (RE-127).
- transferRecoin can move earned balance into Treasury, but no reciprocal source/destination posting pair is recorded.

### Reporting behavior
getEconomyOverview() sums wallet balances by owner_type for total_circulating and treasury_reserve. Intelligence wallets are included in total_circulating. Category issuance totals and fraud flags are derived from the retained RECOIN ledger array, which is truncated to 300 entries in current main; non-Owner ledger views are further limited. These are not lifetime totals.

## 2. RE-131 — Transfer validates earned_balance but not total balance consistency

### Root cause/evidence
transferRecoin() checks fromWallet.earned_balance < amount but does not also check fromWallet.balance >= amount or verify that balance buckets reconcile before subtracting from total balance.

### Impact
If wallet data is inconsistent (earned_balance exceeds balance), an otherwise eligible transfer can make total balance negative while earned_balance remains non-negative. No such live wallet was inspected.

### Solution
Before mutation, validate every wallet bucket is finite/non-negative and that total balance equals the approved sum of buckets. Require both earned_balance and total balance >= amount. Reject and flag inconsistent wallet for reconciliation rather than repairing automatically.

### Alternative
Compute balances exclusively from immutable postings and update a rebuildable projection inside the transaction.

### Dependencies/security/data
RE-114/117 full ledger/genesis, RE-060/073 atomic commit, typed units and reconciliation report.

### Verification
Synthetic wallets with inconsistent buckets, negative values, Infinity, NaN and boundary amounts must be rejected without mutation. Valid transfer preserves bucket conservation.

**Approval:** financial mutation changes require Owner review.  
**Exact next action:** add wallet invariant checks to the proposed transaction contract.

## 3. RE-132 — Economy issuance and fraud metrics are calculated from truncated/filtered ledger views

### Root cause/evidence
getEconomyOverview() derives login_coins_issued, positive_earnings, negative_earnings, balance_earnings, love_earnings and fraud_flags_count by summing ledgerForIntelligence. Owner path uses current persisted ledger (capped at 300); non-Owner path uses the user-filtered RECOIN state view, which is further limited to recent entries.

### Impact
These values are recent-window indicators, not lifetime issuance or complete fraud totals. Labelling them as aggregate totals can mislead Owner reporting, treasury decisions and sustainability assessment.

### Solution
Compute lifetime accounting metrics from the complete immutable event ledger or verified aggregate tables, with explicit as_of_revision and period labels. UI recent activity remains paginated and must not be used as accounting source.

### Alternative
Label existing figures clearly as “recent retained ledger window” until a full-history ledger is approved and migrated.

### Dependencies/security/data
RE-114/115 full event history and idempotent aggregates; accounting review and reporting DTO.

### Verification
Generate >300 events and compare lifetime aggregates to independent sum of full event records; pagination must not change totals. Cross-check per-user and Owner aggregates.

**Approval:** accounting/reporting semantics require Owner review.  
**Exact next action:** define lifetime vs period metrics and report provenance.

## 4. RE-133 — Transfer record is not an explicit paired posting and has no stable receipt

### Root cause/evidence
transferRecoin() records a single ledger entry with destination wallet_id and source wallet encoded in verified_source_id. It does not write explicit debit and credit postings, a transaction group ID or idempotency receipt. Each invocation creates a new random event ID.

### Impact
The transfer is harder to reconcile as double-entry and a retry after a lost response can create another transfer (RE-116). There is no durable client-visible receipt to query.

### Solution
Create a transaction ID and stable idempotency key bound to actor/source/destination/amount/payload hash. Atomically write debit and credit postings, balance projection, immutable receipt and audit record. Same key/same payload returns the original receipt; changed payload conflicts.

### Alternative
A single transfer event may retain both source and destination IDs, but still requires a permanent idempotency key and a conservation check.

### Dependencies/security/data
RE-060/073/114/116, full event journal and Owner-approved transfer policy.

### Verification
Concurrent duplicate and retry after response loss produce one effect; source debit equals destination credit; no negative balance; restart retains same receipt.

**Approval:** transfer accounting contract changes require Owner approval.  
**Exact next action:** incorporate paired postings and stable receipt into RECOIN accounting design.

## 5. Read-only reconciliation report template

No live balances were retrieved in this cycle. The following is the required report structure before any repair or genesis posting.

| Field | Required evidence |
|---|---|
| Wallet ID/type/owner | Current state record and canonical identity |
| Stored balance | balance, earned, generosity, login reward, intelligence buckets |
| Ledger-derived net | Full verified postings, not UI slice |
| Opening/genesis source | Approved genesis event or signed opening-balance record |
| Debits/credits | Separate totals and conservation |
| Expected balance | Opening + credits - debits |
| Difference | Stored minus expected, never auto-corrected |
| Event coverage | First/last sequence, count, hash/checkpoint |
| Duplicate/replay | Idempotency key and payload-hash conflicts |
| Missing source records | Reward/contribution/ULVEES linkage |
| Freeze/consent | Current state and Owner authorization provenance |
| Recovery source | Current state, last-good, verified backup, audit archive |
| Confidence | Verified, partial, unrecovered, or needs Owner review |

All discrepancies must remain unresolved until evidence supports correction. Do not infer historical events or balances from current policy defaults.

## 6. Cycle acceptance and preservation

Read-only source review only. No wallet, balance, transfer, ledger, database, backup, permission, secret, canonical root or protected descendant was touched. No financial test or mutation executed.

RE-131–RE-133 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. RE-116/126/127 and RE-114/117 remain open.

**Next cycle:** Cycle 100 — inspect Owner authority, identity and audit enforcement around RECOIN policy changes and reward controls; map any route that can modify financial policy without strong Owner authentication or explicit confirmation. No policy changes.
