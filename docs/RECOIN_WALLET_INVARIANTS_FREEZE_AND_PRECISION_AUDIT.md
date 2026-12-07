# RECOIN Wallet Initialization, Balance Invariants, Freeze Controls and Precision Audit

**Cycle:** 187  
**Scope:** `ensureWallet()`, wallet component balances, direct balance mutation paths, frozen-state lifecycle, non-negative/finite constraints and RECOIN numeric precision.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected wallet type/default creation, `ensureWallet()`, all direct wallet balance mutations, RECOIN policy validation, transfer route and wallet freeze references. No wallet was created, frozen/unfrozen, read from live state, or modified; no transfer/reward/database operation was performed.

## Positive controls confirmed

- `ensureWallet()` blocks full wallet reinitialization when the wallet array is missing/empty while ledger history exists.
- Transfer rejects non-positive amounts, same-wallet transfers, missing destinations, frozen source/destination wallets and insufficient earned balance.
- Transfers round requested amounts to whole numbers.
- Login reward checks the wallet's frozen flag before crediting.
- Restricted/suspended users are denied RECOIN access.
- These controls are not consistent across all wallet mutation paths.

## Finding RE-293 — wallet component invariants are not enforced and intelligence-wallet transfers update the wrong component

**Root cause:** direct wallet mutations are spread across `awardVerifiedRecoin()`, `awardLoginCoin()` and `transferRecoin()`. No shared validator/reconciler enforces finite, non-negative and type-specific component invariants before/after a mutation. In particular, `transferRecoin()` credits a destination intelligence wallet by increasing `balance` and `earned_balance`, but does not increase `intelligence_balance`; the reward path credits intelligence wallets by increasing `balance` and `intelligence_balance`. Existing wallet objects are returned by `ensureWallet()` without validating their component fields.

**Impact/evidence:** the same intelligence wallet can receive value through two code paths with different component classification. Intelligence-specific reports can diverge from total wallet balance. Invalid/non-finite/corrupt component values are not rejected by a central invariant gate, making later transfers and aggregate reporting harder to trust. This is a confirmed static inconsistency; no wallet state was read or modified.

**Preferred solution:** centralize all wallet changes in one typed ledger transaction service. Define wallet-type invariants (for example, user generosity/earned components, login reward as a subset of earned, intelligence attribution as a separately defined component, and treasury/reserve source accounting). Validate all numeric fields are finite, safe and non-negative; ensure balance components reconcile exactly; stage all wallet legs and ledger entries atomically. A transfer into an intelligence wallet must update the correct component and produce matching ledger legs.

**Alternative:** introduce a read-only reconciliation layer first, reporting component differences and blocking new operations on inconsistent wallets, then migrate mutation paths into the central transaction service. Do not silently repair existing balances.

**Dependencies/resources:** Owner-approved RECOIN chart of accounts and component definitions; RE-286 immutable ledger; RE-288 intelligence-pool semantics; RE-292 issuance/transfer distinction; atomic commit/idempotency service; isolated reconciliation fixtures.

**Security/data implications:** do not alter existing balances to force invariants. Preserve all current wallet/ledger values and mark discrepancies unverified until an approved reconciliation. No issuance, transfer or database change is authorized.

**Verification criteria:** each wallet type has explicit invariant equations; all direct mutation paths call the central validator; synthetic transfers into each wallet type update the correct components; negative, NaN, Infinity, unsafe integer and inconsistent snapshots are rejected before mutation; ledger replay matches wallet snapshots; no partial multi-wallet commit; independent reconciliation returns zero unexplained difference.

**Approval/status:** accounting schema/transaction service requires explicit Owner approval. Inspected; missing invariant gate and intelligence transfer component mismatch confirmed statically; preferred/alternative solutions designed; no source/wallet/ledger changes or runtime tests; not independently verified.

## Finding RE-294 — wallet freeze lifecycle has no Owner control path and reward issuance ignores frozen state

**Root cause:** `RecoinWallet.frozen` is initialized in wallet constructors (including frozen=true for users who are suspended at wallet seeding) and checked by `awardLoginCoin()` and `transferRecoin()`. No Owner API route or store method to freeze/unfreeze an existing wallet was found in the inspected source. `updateUserGovernance()` changes user role/password/permissions but does not update wallet freeze state. `awardVerifiedRecoin()` does not check `userWallet.frozen` before crediting.

**Impact/evidence:** an account whose wallet was created while suspended can remain frozen after the user is later reactivated, with no in-app Owner unfreeze path. Conversely, if a wallet is frozen by imported/administrative state, `awardVerifiedRecoin()` can still credit it while login rewards and transfers reject it. This creates inconsistent freeze semantics and weak Owner control. No wallet was frozen or changed.

**Preferred solution:** add an Owner-only wallet governance lifecycle with explicit freeze/unfreeze reason, actor, timestamp, scope and audit record. Define whether frozen means no debits only or no balance mutations; apply that rule consistently to all reward, issuance, transfer, refund and adjustment paths. On user suspension/reactivation, apply a documented wallet policy without automatically clearing a separately Owner-imposed freeze. Require step-up confirmation for unfreeze.

**Alternative:** if wallet freeze is not a supported feature, remove the misleading field and replace it with a clearly defined account-access gate; however, this removes a useful financial safeguard and requires Owner approval.

**Dependencies/resources:** Owner-approved freeze semantics; wallet governance API/UI; current-role/suspension integration; audit and persistence transaction service; migration for pre-existing frozen flags.

**Security/data implications:** do not automatically unfreeze or freeze existing wallets during this audit. A frozen wallet must not be credited/debited inconsistently; preserve all existing balances and history. No Owner permission or wallet state changed.

**Verification criteria:** Owner-only freeze/unfreeze route; non-Owner cannot alter freeze state; all award/transfer paths honor the defined freeze policy; suspended-to-active transitions follow policy; imported frozen wallet remains frozen until explicit Owner action; freeze/unfreeze events are durably audited; persistence failure does not falsely report success.

**Approval/status:** freeze policy and Owner controls require explicit Owner approval. Inspected; missing control path and reward bypass confirmed statically; preferred/alternative solutions designed; no source/state/runtime changes; not independently verified.

## Finding RE-295 — policy accepts fractional RECOIN amounts while transfers round to whole units

**Root cause:** `updateRecoinPolicy()` clamps numeric reward, allocation and cap values with `Math.max/Math.min` but does not require integer values or define decimal precision. `awardVerifiedRecoin()` credits the supplied amount without rounding. `transferRecoin()` applies `Math.round()` to every requested amount.

**Impact/evidence:** policy can authorize fractional reward amounts and wallet balances, but transfer requests are rounded to whole units. This can leave fractional dust that cannot be transferred exactly and makes reward/transfer/reporting arithmetic inconsistent. No policy or balance was changed.

**Preferred solution:** Owner must choose a formal RECOIN precision (for example integer base units or a fixed decimal scale). Validate all policy and transaction amounts as safe integers in base units, or convert to a fixed-point integer representation at API boundaries. Reject excess precision rather than silently rounding; use exact integer arithmetic for balances and ledger replay.

**Alternative:** if fractional RECOIN is intended, define the exact decimal scale and use fixed-point integer storage with deterministic rounding rules for every issuance, transfer, cap and report. Never mix floating-point rounding paths.

**Dependencies/resources:** Owner-approved currency precision and rounding policy; migration assessment of existing balances; validation across reward, transfer, billing and reporting; independent replay tests.

**Security/data implications:** do not round or rewrite existing balances during migration without Owner approval and a reversible reconciliation report. No external monetary valuation is implied.

**Verification criteria:** all API/policy amounts use one documented precision; excess decimal places are rejected or normalized by the approved rule; reward and transfer preserve exact value; daily caps and total supply calculations use exact arithmetic; replay from ledger matches balances; boundary tests cover zero, negative, fractional, maximum safe value and overflow.

**Approval/status:** RECOIN precision policy and any balance migration require explicit Owner approval. Inspected; fractional-policy/whole-unit-transfer mismatch confirmed statically; preferred/alternative solutions designed; no source/policy/wallet changes or runtime tests; not independently verified.

## Revalidation — existing findings, not new IDs

- **RE-284:** `ensureWallet()` and `getEconomyOverview()` can create a non-zero user wallet on a read path; automatic seeding remains open.
- **RE-288:** reward path increments intelligence wallet balance/intelligence_balance without a matching ledger leg; RE-293 covers the related transfer component inconsistency.
- **RE-289:** award source evidence remains caller-trusted.
- **RE-160:** balance mutations still use void persistence and can return success without durable commit confirmation.

## Remediation register and cycle acceptance

- RE-293: inspected; no central balance invariant gate and inconsistent intelligence-wallet transfer component confirmed; transaction service/reconciliation solution designed; Owner approval required.
- RE-294: inspected; no Owner freeze/unfreeze control found and award path ignores frozen; lifecycle solution designed; Owner approval required.
- RE-295: inspected; fractional policy versus rounded transfer mismatch confirmed; fixed-point precision solution designed; Owner approval required.
- RE-284/288/289/160 revalidated; no duplicate IDs.
- No wallet, ledger, policy, source, database/Supabase or production operation occurred; no runtime tests were run.
- **Exact next action:** Cycle 188 — audit RECOIN treasury/reserve supply invariants, source accounts, issuance/burn definitions and aggregate reporting for double counting or unbacked value. Read-only; do not calculate from or query live wallet balances.
- **Meaningful cycles completed:** 128
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** three distinct RECOIN wallet governance/accounting defects have root causes, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Existing seed/provenance issues are revalidated without double-counting.
