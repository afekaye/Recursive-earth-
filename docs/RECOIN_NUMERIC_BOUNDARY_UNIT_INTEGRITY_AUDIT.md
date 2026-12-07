# Recursive Earth — Cycle 125: RECOIN Numeric Boundary and Unit Integrity Audit

**Cycle:** 125  
**Main baseline:** `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Documentation baseline:** `07ba9d8ec4edb485b8330c22d3d636daa82fd35d`  
**Status:** Read-only API/store audit. No financial operation, policy change, wallet mutation, or balance change occurred.

## Objective

Trace RECOIN amount values from HTTP request parsing and Owner policy updates into award/transfer arithmetic, persisted wallet buckets, ledger entries and returned results. Determine whether integer-unit and safe-number invariants are enforced consistently.

## Evidence inspected

- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`:
  - `POST /api/economy/transfer`, around line 2857, converts `body.amount` using `Number(body.amount) || 0` without first requiring a JSON number.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`:
  - `transferRecoin()`, around lines 8112–8120, applies `Math.round(Number(input.amount) || 0)`.
  - `updateRecoinPolicy()`, around lines 6095–6155, bounds reward and generosity amount fields with `Math.max/Math.min` but does not require integer values.
  - `awardVerifiedRecoin()`, around lines 6232–6335, uses `params.amount` directly for cap comparison, wallet addition and ledger amount; it does not enforce a finite positive safe integer.
  - `awardLoginCoin()`, around lines 6342–6428, uses `policy.login_coin_reward` directly in wallet bucket arithmetic and ledger posting without a safe-integer check.
- Existing tests in `tests/economyAndAtomicAccess.test.ts` cover selected wallet/transfer access and accounting paths but do not demonstrate rejection of non-number JSON types or fractional RECOIN amounts.

## RE-218 — Transfer API coerces arbitrary JSON values and rounds fractional RECOIN amounts

### Root cause and evidence

The HTTP route applies JavaScript `Number()` coercion before store validation. Numeric strings and booleans can therefore become numeric amounts. The store then rounds the value to the nearest integer rather than rejecting a fractional amount. For example, a submitted value of `1.6` is converted into a transfer of `2`, while `1.4` becomes `1`. This changes the requested amount without an explicit user decision.

### Impact

A malformed client payload or UI precision error can result in a different amount being transferred than the caller supplied. Coercion also weakens the API contract and can conceal invalid input. The current behavior is not an observed transaction; no transfer was submitted during this audit.

### Proposed solution

- Require `typeof amount === 'number'` at the HTTP boundary; reject strings, booleans, null, arrays and objects.
- At the store boundary require `Number.isSafeInteger(amount)` and an explicit positive/minimum/maximum policy.
- Reject fractions; never silently round financial amounts.
- Validate destination, source, wallet status and all limits before provisioning or mutating either wallet.
- Return a typed validation error without side effects.

### Alternative

If fractional RECOIN units are ever intentionally supported, define a fixed integer minor-unit scale and convert using exact decimal parsing; do not use binary floating-point rounding. This requires a separate Owner-approved monetary-unit decision.

### Dependencies and data implications

Canonical RECOIN unit/precision policy, API schema, UI input constraints and transfer transaction boundary. No historical ledger rewrite is justified. Preserve all existing balances and records.

### Verification

Test integer boundary values, zero, negative, fractional values, numeric strings, booleans, null, arrays, objects, `NaN`/infinity via direct store calls, and values above `Number.MAX_SAFE_INTEGER`. Assert invalid input is rejected before wallet provisioning, balance changes, ledger writes, audit success, or persistence.

**Approval:** Owner review required before transfer/API behavior changes.  
**Exact next action:** define the canonical integer unit and submit a narrow validation patch plus isolated request/store tests for approval.

## RE-219 — Owner policy and reward issuance paths permit fractional RECOIN units

### Root cause and evidence

`updateRecoinPolicy()` checks only `typeof value === 'number'` before clamping reward amounts and `generosity_allocation_per_user`; fractional values remain fractional. `awardVerifiedRecoin()` does not independently validate its amount argument before adding it to wallet balances and recording it in the ledger. `awardLoginCoin()` likewise trusts the policy reward amount during wallet and ledger arithmetic. A decimal policy value can therefore propagate into RECOIN balances and ledger entries even though transfer later rounds amounts to whole units.

### Impact

Different parts of the economy can represent the same unit inconsistently: award and login paths may create fractional balances/ledger amounts, while transfer rounds a requested amount. This complicates equality checks, reconciliation, caps, reporting and eventual double-entry posting. No policy update or reward issuance occurred during this audit.

### Proposed solution

- Establish one shared `validateRecoinUnits()` contract for every monetary field and operation.
- Require finite safe integers within explicit domain bounds for wallet balance buckets, policy reward/allocation fields, award inputs, login rewards, transfers, Treasury/reserve postings, loans and ledger legs.
- Keep non-monetary quantities (valuation scores, ratios, years, cooldown durations) under separate domain-specific validation rather than applying a blanket money rule.
- Validate loaded/imported state using the same unit contract before any arithmetic.
- Reject invalid policy changes without changing the current policy; never clamp/round an invalid financial amount silently.
- Add invariant checks after candidate transaction calculation and before durable commit.

### Alternative

Adopt fixed-point decimal arithmetic with a documented scale only if Owner explicitly approves fractional RECOIN units and the complete ledger/reporting contract is migrated consistently. This is more complex and requires backward-compatible exact conversion.

### Dependencies and data implications

Owner-approved RECOIN unit definition, central domain schema, strict startup/import validation (RE-216), atomic mutation boundary (RE-014/RE-020) and double-entry ledger design (RE-013/RE-133). Do not auto-convert existing historical decimal values; inventory and reconcile them read-only first.

### Verification

- Test all policy reward/allocation fields at negative, zero, integer maximum, maximum+1, fractional, non-finite and unsafe-integer values.
- Test direct calls to awardVerifiedRecoin and awardLoginCoin with invalid amounts.
- Assert invalid policy/reward inputs cause no wallet, ledger, Treasury, reserve, idempotency or audit-success mutation.
- Verify all accepted balances and ledger postings remain safe integers and all accounting projections reconcile exactly.
- Run regression tests for legitimate integer rewards, transfer limits, login caps, wallet bucket invariants and restore fixtures.

**Approval:** Owner approval required before policy schema, reward issuance, monetary-unit or financial mutation changes.  
**Exact next action:** approve a canonical RECOIN integer-unit specification, then prepare the shared validator and isolated regression suite; no financial operation until approved.

## Cycle acceptance and preservation

- **Inspected:** transfer route, store transfer, policy update, award and login issuance paths, and existing relevant tests.
- **Investigated:** API coercion, fractional rounding and propagation of decimal policy/reward values.
- **Solutions designed:** RE-218 and RE-219 each include root cause, evidence, alternative, dependencies, security/data implications, implementation steps, verification, approval and exact next action.
- **Implemented:** no code changes.
- **Tested:** no runtime tests executed; static source inspection only.
- **Independently verified:** route and store paths were cross-checked; no runtime verification.
- **Blocked:** financial behavior changes require explicit Owner approval.
- **Preservation:** no wallet, balance, ledger, Treasury, reserve, backup, database, permission, canonical root or protected descendant changed.
