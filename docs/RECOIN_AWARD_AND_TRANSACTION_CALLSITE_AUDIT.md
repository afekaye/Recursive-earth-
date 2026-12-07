# RECOIN Award and Transaction Call-Site Audit — Cycle 97

**Date:** 7 December 2026 (Africa/Lagos)  
**Repository:** `afekaye/Recursive-earth-`  
**Inspected source:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Ledger branch:** `docs/recursive-earth-500-cycle-ledger-2026-12-06`  
**Scope:** Read-only source audit of RECOIN reward issuance, LOVE contribution/value registration, transfer route, and persistence boundary.

## Executive result

The current-main source confirms several previously registered RECOIN integrity risks and exposes a status-semantics defect in the LOVE contribution flow. Existing authentication and capability checks are present on the inspected RECOIN routes, and the Owner policy route is explicitly Owner-gated. These checks do not compensate for transaction durability, evidence-validation, or idempotency gaps.

No source code, SQL, database, wallet, ledger, backup, permission, canonical root, protected descendant, or production configuration was changed. No financial operation was executed. No tests were run in this read-only cycle.

## Source evidence

- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`:
  - `awardVerifiedRecoin` checks access and policy, calculates duplicate/daily-cap status, mutates wallet balances, appends an event, truncates the ledger to 300 entries, calls `persistToDisk()`, then returns an award result.
  - `awardLoginCoin` mutates wallet, ledger, session-id and cooldown state, truncates the ledger to 300 and session-id history to 500, calls `persistToDisk()`, then returns `awarded: true`.
  - `transferRecoin` mutates both wallet balances, creates a fresh random transfer event ID, calls `persistToDisk()`, then returns `ok: true`.
  - `submitLoveContribution` calls `awardVerifiedRecoin` before appending the value-registry, ULVEES and contribution records, then calls `persistToDisk()` again.
  - `registerValueAsset` accepts a numeric valuation, appends the item, calls `persistToDisk()`, and returns the item.
  - `persistToDisk` returns `void`; it catches write errors, records an audit event and logs the error, but does not signal failure to the caller or restore the pre-mutation in-memory state.
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`:
  - `GET /api/recoin/status`, `GET /api/economy/overview`, `POST /api/economy/love-contributions`, `POST /api/economy/value-registry`, and `POST /api/economy/transfer` require authentication and explicit RECOIN access.
  - `PATCH /api/owner/recoin/policy` additionally requires `requireOwner`.
  - The value-registry route converts `valuation_units` using `Number(value) || 0`; this does not reject positive Infinity.
  - The transfer route accepts no stable idempotency key and returns success based on the store's `ok` result.
- The existing test suite includes RECOIN access, privacy, treasury, and selected atomicity tests, but this cycle did not execute it.

## Findings and remediation register

### RE-019 refinement — RECOIN callers cannot observe durable-write failure

**Status:** Investigated; confirmed in current-main source; solution designed; awaiting Owner approval for implementation.

**Root cause and evidence:** The store's `persistToDisk` catches filesystem errors and returns no success/failure value. Award, login-reward, transfer, LOVE-contribution and value-registration methods mutate shared in-memory state before calling it, then return success-shaped results without checking whether the primary and last-good writes completed.

**Impact:** A failed disk write can leave memory ahead of durable state. A route may report an award, transfer or contribution as successful even though restart loses some or all of that operation. The two-step LOVE flow can persist the reward/ledger before its associated contribution, value and ULVEES records are committed.

**Solution:** Introduce one transaction boundary for each logical RECOIN operation: clone/stage candidate state; validate all wallet, ledger, policy and cross-record invariants; persist the candidate through a writer that returns a typed durable commit receipt; publish the candidate in memory only after durable commit; and return success only after that receipt. On failure, retain the prior in-memory state, return a retry-safe error, and preserve diagnostic evidence. Make the LOVE reward and its three related records one atomic logical commit.

**Alternative:** Use a durable append-only local transaction journal with checksummed before/after images and deterministic replay, provided the journal's own crash durability and recovery are independently proven.

**Dependencies/resources:** Owner-approved source changes; isolated filesystem failure-injection harness; single-writer/locking contract; stable transaction IDs and payload hashes.

**Security/data implications:** Never silently roll back or rewrite historical financial entries. No cloud/DB write may be considered committed until its own idempotent receipt and reconciliation protocol succeeds. Existing backups and state files must remain preserved.

**Verification:** Inject primary-write, last-good-write, fsync, rename, process-crash and restart failures for every award/transfer/LOVE operation. Assert no success response without durable commit, no partial LOVE composite, no memory/disk divergence, and safe retry after ambiguous response. Verify both wallet balances and full ledger/event provenance before and after restart.

**Approval:** Owner approval required before code changes affecting RECOIN persistence or transaction semantics.

**Exact next action:** Prepare a narrow patch proposal and isolated test matrix for the typed commit receipt and LOVE atomic transaction; do not change production code before approval.

### RE-121 — LOVE contribution status can claim verification without evidence validation or reward approval

**Status:** Identified; investigated; remediation designed; awaiting Owner approval.

**Root cause and evidence:** `submitLoveContribution` derives a score from description length and issues a base reward through `awardVerifiedRecoin`. It sets contribution status to `verified` unless the reward entry is specifically `blocked_anti_gaming`; a `pending_owner_approval` reward therefore still produces a `verified` contribution. The generated value item sets `owner_approved` to true when a reward was issued, although reward eligibility is not proof of Owner approval of the underlying value asset. The route directly invokes this method after basic string checks.

**Impact:** Contribution verification, financial reward approval, and value-asset Owner approval are conflated. A pending reward can coexist with a contribution marked verified; a heuristic score is not independent evidence validation.

**Solution:** Separate lifecycle states for submitted, evidence-validated, reviewer-verified, reward-pending, reward-approved, rejected and settled. Store evidence references and the identity/method/time of the validator. Only set `owner_approved` after an explicit Owner decision. Treat internal scoring as an advisory signal, not verification by itself. Award only after the configured verification and approval policy has been satisfied.

**Alternative:** Keep immediate low-value automated rewards only if Owner approves a clearly bounded, abuse-tested automatic-verification policy with auditable evidence thresholds and a separate Owner-approved asset status.

**Dependencies/resources:** Owner policy decision; evidence schema; reviewer/validator authority model; anti-farming and appeal workflow.

**Security/data implications:** Do not retroactively label historical contributions verified or approved without evidence. Preserve existing contribution and ledger records; do not claw back or reclassify value automatically.

**Verification:** Test every reward status (awarded, pending approval, anti-gaming blocked, policy disabled) against contribution and value-item statuses. Test repeated titles, title variation, cross-account submissions, malformed evidence and reviewer authorization. Assert no pending reward is reported as approved and no automated reward implies Owner approval.

**Approval:** Owner approval required for lifecycle, reward and approval-policy changes.

**Exact next action:** Specify the evidence/verification state machine and obtain Owner approval before changing status semantics or reward policy.

### RE-122 — Value-registry valuation lacks finite and explicit range validation

**Status:** Identified; investigated; remediation designed; awaiting Owner approval.

**Root cause and evidence:** The HTTP route applies `Number(body.valuation_units) || 0`; the store applies `Math.max(0, Number(input.valuation_units) || 0)`. Positive Infinity remains Infinity through these expressions. JSON serialization converts non-finite numeric values to `null`, which can silently change the stored representation and undermine valuation/reporting invariants. No explicit maximum or safe-integer/decimal policy is enforced in this path.

**Solution:** Validate raw input at the route and store boundary using `Number.isFinite`, a documented precision model, non-negative constraint and an Owner-approved maximum. Reject invalid values with a typed 400 response; do not silently coerce invalid input to zero. Apply the same validator to all RECOIN valuation and reward inputs.

**Alternative:** Represent high-precision or large financial units as validated decimal strings parsed by a decimal arithmetic library, with explicit scale and range.

**Dependencies/resources:** Owner-approved unit/range policy; shared validation helper; API error contract.

**Security/data implications:** Do not reinterpret existing null or non-finite legacy values as zero without read-only inventory and Owner-approved reconciliation. No existing value records were inspected or changed in this cycle.

**Verification:** Cover missing, null, empty, negative, fractional, maximum, over-maximum, `1e400`, Infinity, NaN, and unsafe-integer inputs at both API and store boundaries. Verify invalid input leaves state and audit/ledger unchanged.

**Approval:** Owner approval required for valuation bounds and any historical data remediation; defensive validation implementation also requires review under the existing RECOIN code-change gate.

**Exact next action:** Propose a single shared finite/range validator and test vectors; request Owner decision on units, scale and maximum.

### RE-116 / RE-114 / RE-115 reaffirmed — Transfer retry and truncated-history idempotency

**Status:** Previously identified; current-main call-site evidence reconfirmed; not fixed.

**Evidence:** `transferRecoin` generates a new random `event_id` on each call and accepts no idempotency key. `awardVerifiedRecoin` and `awardLoginCoin` truncate the financial ledger to 300 entries; login session IDs are truncated to 500. Existing duplicate and daily-cap checks scan the retained ledger. A retry with a fresh random transfer event can create another movement; old dedupe evidence can be evicted.

**Solution:** Use durable, payload-bound idempotency receipts and an append-only financial event history independent of UI pagination/retention. Reject key reuse with a different actor or payload. Maintain durable daily anti-farming aggregates.

**Approval:** Owner approval required for RECOIN schema, persistence and financial-history changes.

**Exact next action:** Carry forward the previously documented additive full-history/idempotency design; implement only after Owner approval and isolated migration rehearsal.

## Existing safeguards observed

- Inspected RECOIN endpoints require authentication and explicit RECOIN capability checks.
- The Owner policy endpoint is additionally protected by `requireOwner`.
- Peer transfers to user wallets are currently blocked pending Verified Loved Ones verification, recipient consent and Owner authorization.
- Non-Owner transfers are restricted to the canonical Treasury destination; frozen-wallet checks are present in `transferRecoin`.

These observations are limited to the inspected routes and methods; they are not a complete security certification.

## Cycle 97 acceptance

A distinct source-level RECOIN call-site audit was completed. Three findings (RE-019 refinement, RE-121 and RE-122) have evidence-backed remediation paths; RE-116/114/115 were reconfirmed without being misrepresented as fixed. No implementation or financial mutation occurred. No test was attempted or claimed.

**Next cycle 98:** audit login reward invocation, policy update validation/backup preconditions, and all remaining award call sites; map each result to the existing remediation register and identify any new gaps without issuing RECOIN.
