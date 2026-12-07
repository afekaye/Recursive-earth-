# RECOIN Treasury, Reserve, Supply and Aggregate Reporting Audit

**Cycle:** 188  
**Scope:** treasury/reserve policy, source-account funding, issuance/burn definitions, total-supply reconciliation and aggregate reporting.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected RECOIN policy fields/defaults, wallet creation, reward/transfer methods, economy aggregate calculations and all backend references to treasury/reserve ratio, mint/issuance and burn. No live balances were queried, no supply calculation was run against project data, and no wallet/ledger/transaction/database action occurred.

## Positive controls confirmed

- Treasury and reserve are distinct wallet owner types and are reported separately from circulating user/descendant/intelligence wallets.
- Non-Owner users cannot transfer into reserve, intelligence or descendant wallets; peer-to-peer transfers remain blocked pending the Verified Loved Ones workflow.
- RECOIN policy exposes a `treasury_reserve_ratio_pct` setting and a daily per-user reward cap.
- The code distinguishes issuance categories and transfer records.
- These controls do not currently form a complete supply-governance or reserve-reconciliation model.

## Finding RE-296 — treasury/reserve ratio and issuance source are not enforced by the transaction engine

**Root cause:** `treasury_reserve_ratio_pct` is initialized/migrated in policy state but no backend enforcement path was found in the inspected store logic. `awardVerifiedRecoin()` credits recipient wallets directly (and may credit intelligence pools) without debiting a treasury/reserve source account or checking a total-supply/issuance cap. `transferRecoin()` always uses the actor's own user wallet as the source; Treasury/Reserve can receive certain transfers, but there is no corresponding Treasury/Reserve disbursement path in this method. No burn method or burn policy was found in the inspected backend.

**Impact/evidence:** the configured reserve ratio can drift without a policy violation being detected; reward issuance can increase wallet balances without a defined source account or reserve impact; treasury/reserve balances are not operationally tied to reward issuance; and there is no explicit rule stating whether RECOIN is burnable or permanently non-burnable. This makes supply governance incomplete and prevents a reliable proof that issuance, reserve and outstanding balances comply with policy. No live balances or ratios were queried.

**Preferred solution:** Owner must approve a formal RECOIN supply constitution specifying: maximum authorized supply (if any), issuance authority, source account/issuance account, treasury and reserve ratio definition (reserve/treasury or reserve/total supply), permitted reserve movements, burn policy (explicitly disabled or governed), and treatment of internal intelligence attribution. Enforce these rules in one atomic transaction service. Every issuance must record a source/issuer and policy version; every reserve movement must preserve the approved ratio or create a separately authorized exception.

**Alternative:** if the system is not ready for monetary supply governance, freeze all non-zero issuance and Treasury/Reserve disbursement, allow only read-only accounting and zero-balance wallet shells until the Owner approves a complete supply policy. This is safer than pretending the ratio is enforced.

**Dependencies/resources:** Owner-approved supply constitution; RE-286 immutable ledger; RE-288 intelligence-pool semantics; RE-292 issuance-versus-transfer accounting; RE-284/285 genesis and provenance; exact fixed-point precision from RE-295.

**Security/data implications:** do not change current treasury/reserve balances, seed new units, burn units, transfer from reserves or claim that a reserve ratio is satisfied. No external financial commitment or redemption value is implied.

**Verification criteria:** policy ratio is enforced on every relevant issuance/transfer; source account debits and recipient credits balance; total authorized supply never exceeds the Owner-approved cap; reserve ratio is recalculated from the approved definition; burn is either impossible by policy or represented by an authorized immutable burn entry; failed commits leave all wallets unchanged; independent ledger replay proves the supply equation.

**Approval/status:** supply constitution and any treasury/reserve transaction behavior require explicit Owner approval. Inspected; ratio/source/burn enforcement gap confirmed statically; preferred/alternative solutions designed; no balance query or transaction; no runtime tests; not independently verified.

## Finding RE-297 — aggregate reporting does not provide a reconciled total-supply figure

**Root cause:** `getEconomyOverview()` reports `total_circulating` as the sum of user, descendant and intelligence wallet balances, and reports `treasury_reserve` separately. It does not provide a reconciled `total_supply` value or a proof that circulating + treasury/reserve + other controlled accounts equals the authorized supply. Category issuance totals are calculated from the current in-memory ledger, which is capped at 300 entries by reward methods (RE-286). Intelligence wallets are included in circulating totals despite the separate intelligence-pool double-credit issue (RE-288). Generosity issuance is reported as a component of user wallet balances, not as a separate source-of-supply ledger.

**Impact/evidence:** the aggregate dashboard cannot independently demonstrate total supply or reconcile balances against full transaction history. Category totals can undercount after ledger truncation; circulating totals can be inflated by intelligence-pool duplication; and treasury/reserve is displayed separately without an explicit total-supply equation. The reported metrics are therefore descriptive snapshots, not verified accounting totals. No live report was requested or calculated.

**Preferred solution:** build a versioned reconciliation engine over the complete immutable ledger and approved chart of accounts. Publish separate measures for authorized supply, issued supply, circulating balances, treasury, reserve, frozen/unverified balances, burned units (if permitted), and non-monetary attribution metrics. Show reconciliation status and the exact calculation timestamp/source checkpoint. Block “verified” or “complete” status if any wallet cannot be reconciled.

**Alternative:** keep the current dashboard but relabel all current values as provisional, non-reconciled indicators until the full ledger and source-account model are implemented. Do not label a snapshot as total supply.

**Dependencies/resources:** RE-286 full history; RE-288 intelligence wallet accounting; RE-293 balance invariants; RE-295 precision; RE-296 supply constitution; independent audit/replay tests.

**Security/data implications:** do not infer or fabricate total supply from incomplete data. Do not expose private wallet-level data to non-Owners; aggregate-only non-Owner views must remain privacy-preserving. No production reporting behavior changed.

**Verification criteria:** independent ledger replay computes every wallet; authorized supply equation balances exactly; report distinguishes monetary accounts from attribution metrics; category totals include full history; missing/corrupt ledger records yield an explicit incomplete status; same snapshot yields deterministic report; independent reviewer reproduces the totals.

**Approval/status:** reporting/accounting contract requires Owner approval. Inspected; absence of reconciled total supply and dependency on truncated/double-counted data confirmed statically; preferred/alternative solutions designed; no live balance query or runtime test; not independently verified.

## Revalidation — existing RECOIN findings, not new IDs

- **RE-284/285:** startup/ensureWallet seeding and unbacked genesis balances remain open.
- **RE-286:** 300-entry ledger truncation affects category totals and auditability.
- **RE-288:** intelligence pool credit is double-counted in circulating wallets.
- **RE-292:** ULVEES settlement can claim Treasury source without a matching Treasury debit.
- **RE-293/295:** balance component invariants and precision policy remain open.

## Remediation register and cycle acceptance

- RE-296: inspected; reserve-ratio/source-account/burn governance not enforced; supply constitution and freeze-until-approved alternative designed; Owner approval required.
- RE-297: inspected; no reconciled total-supply metric and aggregate totals depend on incomplete/mismatched sources; full-ledger reconciliation designed; Owner approval required.
- Related findings revalidated without duplicate IDs.
- No wallet/ledger balances were queried, no supply calculation against live data was performed, no issuance/transfer/burn, source change, database/Supabase action or production operation occurred.
- **Exact next action:** Cycle 189 — audit RECOIN lending/borrowing, loan lifecycle, collateral/limits, interest/fees, consent, default/recovery and double-entry settlement. Read-only; do not create or simulate a live loan.
- **Meaningful cycles completed:** 129
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** two distinct RECOIN supply-governance/reporting weaknesses have root causes, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. No live financial values were inferred or changed.
