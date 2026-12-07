# RECOIN Lending and Borrowing Capability Gap Audit

**Cycle:** 189  
**Scope:** RECOIN lending/borrowing model, loan lifecycle, collateral, limits, interest/fees, consent, default/recovery and double-entry settlement.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only repository review.  
**Method:** searched repository code for loan/borrow/lend/collateral/interest/repayment concepts; inspected `server/store.ts`, `server.ts`, RECOIN types, `RecoinEconomyView.tsx` and `003_recursive_earth_ucre_recoin_atomic.sql`. No loan was created or simulated; no wallet/ledger/database operation occurred.

## Confirmed existing capability boundary

- The current RECOIN UI exposes wallets, LOVE/ULVEES, value registry and ledger tabs; no lending/borrowing tab or loan workflow is present.
- Inspected server routes/store methods and RECOIN TypeScript types contain no loan agreement, repayment, collateral lock, default or loan-dispute model.
- The inspected SQL migration creates wallet and related UCRE/value/Atomic Earth structures but no RECOIN loan, repayment, collateral or loan-event tables.
- Repository code search for “loan” returned no matches.
- Existing wallet transfer is not a loan: it moves earned balance to a system wallet, and peer-to-peer user transfers are paused pending Verified Loved Ones verification, recipient consent and Owner authorization.

## Finding RE-298 — agreed RECOIN lending/borrowing capability is absent

**Root cause:** the current platform implements wallet balances, reward issuance, limited wallet transfers, LOVE/ULVEES records and a ledger view, but no loan domain model or lifecycle. There are no loan agreements, lender/borrower consents, collateral records/locks, repayment schedules, interest/fee rules, default/dispute/restructure states, loan-specific limits, or loan settlement journal entries in the inspected backend, UI, types or migration.

**Impact/evidence:** the agreed internal economic ecosystem requirement for borrowing/lending—including the Verified Loved Ones Network—cannot currently be used. A transfer record cannot safely substitute for a loan because it does not represent a receivable/liability, repayment obligation, collateral, default or mutual consent. No lending capability is claimed as implemented.

**Preferred solution — design-first, Owner-governed loan subsystem:**

1. **Agreement model:** immutable `loan_agreements` with stable ID, lender/borrower identities and wallet IDs, principal in approved base units, terms hash/version, purpose, status, created/accepted/funded/due/closed timestamps, and idempotency key.
2. **Separate consents:** lender consent, borrower consent, collateral-owner consent, Verified Loved Ones relationship verification where applicable, and Owner authorization are independent records. No one consent implies another.
3. **Collateral model:** explicit asset/valuation evidence, ownership proof, lien/lock state, haircut/LTV, concentration limits, release rules and dispute status. Unverified collateral cannot secure a loan.
4. **Terms and costs:** Owner-approved interest type/rate, APR, compounding, fees, grace periods, repayment cadence, maximum term, late/default treatment and caps. Keep zero-interest loans possible. Do not enable interest/fees or external monetary claims until legal review and Owner approval.
5. **State machine:** `draft → offered → borrower_accepted → lender_accepted → collateral_verified → owner_approved → funded → active → partially_repaid → repaid`, with controlled branches to `overdue`, `disputed`, `restructured`, `defaulted` or `cancelled`. Funding is impossible until every required state/consent is verified.
6. **Double-entry settlement:** loan funding debits the lender's available wallet and credits the borrower's wallet, while recording corresponding lender receivable and borrower liability entries. Repayment separates principal, interest and fees into explicit ledger legs. Collateral lock/release and default recovery are distinct immutable events. Never mint principal as a reward.
7. **Limits and risk:** enforce per-borrower exposure, lender concentration, available earned balance, collateral LTV, total outstanding principal, reserve constraints and Owner-defined risk limits. A failed check blocks funding before any wallet mutation.
8. **Default and recovery:** notices, grace period, evidence, dispute window, restructuring and recovery approvals are explicit. No automatic collateral seizure, cross-account debit or forced recovery without the agreed terms, valid consent and Owner authorization.
9. **Offline behavior:** offline loan requests may be drafted/queued but cannot fund or change balances until server-side consent, limits, idempotency and durable commit are verified. Replayed requests return the original result.
10. **Privacy and audit:** lender/borrower data is visible only to authorized parties and Owner; sensitive collateral documents are protected; every state transition is immutable and independently auditable.

**Alternative:** deliver a read-only loan proposal/eligibility calculator first. It may estimate terms from Owner-approved rules but must not create an agreement, reserve funds, lock collateral, issue value or claim approval. This allows design validation without financial side effects.

**Dependencies/resources:** Owner-approved lending policy and legal review; RE-286 immutable ledger; RE-287 idempotent transaction service; RE-288 intelligence-wallet accounting; RE-293 balance invariants; RE-295 precision; RE-296 supply/reserve constitution; RE-289 evidence/validation workflow; privacy-preserving Verified Loved Ones verification and consent.

**Security/data implications:** no live lending, borrowing, interest accrual, collateral lock, debt collection, wallet debit/credit or external financial commitment is authorized. Preserve Owner authority, current peer-transfer pause, consent, identity verification, privacy and non-Owner access isolation.

**Verification criteria:**
- No loan can be funded with missing lender/borrower consent, Owner approval, required verification or collateral proof.
- Loan principal is never treated as newly issued RECOIN.
- Every funding/repayment event balances across wallet, receivable/liability and fee/interest accounts.
- Duplicate requests are idempotent under concurrent retry and offline replay.
- Collateral cannot be double-pledged or released before settlement/dispute resolution.
- Default/recovery requires the approved state transitions and audit trail.
- Role/privacy tests prove lender, borrower and Owner access boundaries.
- Failed persistence or partial settlement rolls back atomically.
- Independent ledger replay reproduces every loan balance and wallet balance.
- No interest/fee is enabled before legal/Owner approval.

**Approval/status:** design and any schema/API/UI implementation require explicit Owner approval. Inspected; capability absence confirmed; complete technical design and read-only alternative prepared; no code/database changes or runtime tests; not independently verified because no implementation exists.

## Remediation register and cycle acceptance

- RE-298: inspected; lending/borrowing requirement absent from current implementation; design-first subsystem and read-only alternative documented; Owner approval required before implementation.
- Existing transfer and Verified Loved Ones safeguards remain; no loan is simulated or represented as active.
- No source, SQL, Supabase, wallet, ledger, collateral, consent or production changes occurred.
- **Exact next action:** Cycle 190 — audit RECOIN offline synchronization and conflict reconciliation for wallet/ledger mutations, including idempotency, ordering, stale snapshots, replay and double-spend prevention. Read-only; do not sync or mutate live economic state.
- **Meaningful cycles completed:** 130
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** a distinct missing economic capability has evidence of absence, root cause, preferred design, safe alternative, dependencies, security/data implications, approval status and measurable acceptance criteria. No unimplemented feature is described as complete.
