# RECOIN — Reward Provenance, Verification and Authorization Audit

**Cycle:** 97  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source review. No login, reward, challenge, sandbox, contribution or financial operation executed.

## 1. Evidence inspected

- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3:
  - awardVerifiedRecoin ~6230;
  - awardLoginCoin ~6339;
  - runNegativeSandboxSimulation ~5417;
  - createBalanceComparison ~5553;
  - executeNegativeChallenge ~7721;
  - submitLoveContribution ~7970;
  - getEconomyOverview ~7821;
  - listNegativeChallenges ~7717;
  - listSectorsForUser ~3038.
- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b:
  - POST /api/negative/sandbox-simulate ~2123;
  - POST /api/balance/evaluate ~2151;
  - POST /api/negative/challenges and GET ~2730–2753;
  - POST /api/economy/love-contributions ~2768;
  - login reward invocation ~459/479/518.

## 2. RE-121 — Login reward does not enforce daily_user_cap

### Root cause/evidence
awardLoginCoin() checks RECOIN access, policy.enabled, rewardAmount > 0, frozen wallet and per-user login_cooldown_minutes. It does not calculate or enforce policy.daily_user_cap. Default cooldown is 15 minutes and default login reward is 5; up to 96 logins/day can yield 480 units, exceeding the default daily_user_cap of 250.

### Impact
Login issuance can exceed the policy daily cap even when all cooldown checks work. This is a direct anti-farming policy inconsistency.

### Solution
Apply a transactionally maintained per-user/day aggregate to login and every other issuance path. Enforce daily cap before credit; same login session ID remains idempotent. Do not calculate cap from the truncated 300-entry ledger.

### Alternative
A single central issuance service with policy-enforced cap and permanent idempotency ledger for all reward types.

### Dependencies/security/data
RE-114/115 full history/idempotency, RE-060/073 atomic persistence and daily aggregate design.

### Verification
Simulate 96 login attempts across cooldown boundaries; total awarded never exceeds daily cap. Verify frozen user, disabled policy, repeated session and concurrent login requests. Test restart and event replay.

**Approval:** reward policy/source changes require Owner review.  
**Exact next action:** include login issuance in the shared daily aggregate and idempotency design.

## 3. RE-122 — NEGATIVE sandbox reward is issued for canned scenario data, not an executed verified test

### Root cause/evidence
runNegativeSandboxSimulation() selects hard-coded score/findings/recovery text from a scenario map. It creates a SandboxSimulationRun with isolated_sandbox=true, production_data_touched=false and rollback_verified=true as literal values, then awards reward_per_verified_sandbox_fix. The method does not invoke a sandbox runtime, execute a test suite, inspect artifacts or independently verify rollback.

### Impact
The record can claim a verified sandbox and rollback when no actual test execution occurred. Users can request the route and receive an award for a canned demonstration rather than a measured defensive outcome.

### Solution
Separate demonstration/simulation templates from real test runs. Only issue verified-outcome rewards when a signed run record includes actual runner identity/version, test IDs, input/artifact hashes, logs, pass/fail results, rollback evidence and independent validation. Synthetic demos must be labelled illustrative and carry zero RECOIN reward.

### Alternative
Keep the current feature as a no-reward scenario preview and add a separate isolated runner-backed test endpoint.

### Dependencies/security/data
Sandbox runner, signed artifacts, isolated infrastructure, test harness, independent verifier and reward provenance.

### Verification
A demo request creates an illustrative record and no award. A real run with valid signed evidence can qualify. Tampered/missing logs, failed tests or unverified rollback produce no award.

**Approval:** sandbox/reward logic changes require Owner review.  
**Exact next action:** disable award eligibility for template-only scenarios in a proposal; preserve preview UI.

## 4. RE-123 — Negative challenge reward is granted after text/duplicate screening, not independent validation

### Root cause/evidence
executeNegativeChallenge() requires a 15-character thesis and checks only a small manufactured-text regex plus same-user/same-day exact-text duplicate. If it passes, it calls awardVerifiedRecoin immediately with a negative_challenge source. It then generates generic hidden weaknesses and contradictions; no evidence bundle, test result, independent reviewer or Owner validation is required before reward issuance.

### Impact
A plausible-sounding but unsubstantiated challenge can receive a reward. This can be farmed and misrepresents a submitted claim as verified defensive value.

### Solution
Create challenge lifecycle states: submitted, evidence_attached, under_review, validated, rejected, rewarded. Award only after a separate verifier confirms a reproducible finding, affected asset, evidence hash, severity and remediation outcome. Keep self-authored text as a proposal, not verified output.

### Alternative
No reward for challenge submission; reward only a merged, independently verified defensive fix or reproduced vulnerability report.

### Dependencies/security/data
Negative review workflow, evidence storage, independent validator, appeal/dispute process, RE-115 idempotency.

### Verification
Submit low-quality, duplicate, fabricated and high-quality evidence-backed challenges. Only independently validated outcomes receive reward; same source event cannot be rewarded twice.

**Approval:** reward criteria and validation authority require Owner approval.  
**Exact next action:** define challenge verification rubric and status lifecycle.

## 5. RE-124 — BALANCE evaluation reward is based on heuristic/static metrics rather than independent validation

### Root cause/evidence
createBalanceComparison() derives reliability from a fixed base plus experiment count, uses a default resilience score when no sandbox exists, sets NEGATIVE security score to 94, and derives POSITIVE security from a single signed-descendant policy flag. It awards reward_per_verified_balance_eval immediately after constructing the report; no independent validation of the evidence or metrics is required.

### Impact
A report may be labelled verified and rewarded despite using heuristic or default values. The reward does not necessarily represent a validated outcome.

### Solution
Mark generated reports as provisional. Require source-linked measurements, freshness, scope, reproducible calculations, uncertainty and independent review before verified status/reward. Distinguish calculated indicators from observed metrics.

### Alternative
Remove RECOIN rewards for reports; reward only independently verified corrections arising from a report.

### Dependencies/security/data
Metrics provenance, evidence registry, validation workflow and RE-115 idempotency.

### Verification
No-data fixture must not invent 90%/94% measured scores; missing evidence stays provisional; only signed measurements pass verification.

**Approval:** reward criteria and metric semantics require Owner review.  
**Exact next action:** define provisional vs verified report states and remove hardcoded score claims from the verification contract.

## 6. RE-125 — LOVE contribution marks owner_approved true when any RECOIN reward is awarded

### Root cause/evidence
submitLoveContribution() sets value_registry.owner_approved to `actor.role === 'owner' || recoinOut.awardedAmount > 0`. A non-Owner contributor who receives a reward is therefore recorded as Owner-approved without an Owner action. Contribution score is also derived primarily from description length and is marked verified when reward is awarded.

### Impact
The registry can falsely represent Owner authorization, compromising the Owner approval record and downstream use of value items. This directly violates Owner authority.

### Solution
Set owner_approved only from an explicit, separately audited Owner approval record with actor ID, timestamp and decision. Reward receipt must never imply Owner approval. Keep contributions provisional until validation; use verified evidence/outcomes rather than text length.

### Alternative
Separate contribution acceptance, independent validation, reward issuance and Owner authorization into four distinct states.

### Dependencies/security/data
Owner approval workflow, value-registry schema, audit integrity and contribution validation policy.

### Verification
Non-Owner reward must leave owner_approved=false. Only an authenticated Owner approval action changes it, with immutable audit event. Test all role/reward combinations.

**Approval:** Owner approval semantics are Owner-reserved.  
**Exact next action:** prepare a source patch proposal replacing the derived boolean with an explicit approval record; do not modify current main.

## 7. RE-126 — Award credits both recipient and intelligence pool, increasing aggregate circulating balance twice

### Root cause/evidence
awardVerifiedRecoin() increases userWallet.balance and earned_balance by finalAmount. When intelligence_pool_id is supplied, it also increases the intelligence wallet balance and intelligence_balance by the same finalAmount. getEconomyOverview() includes user, descendant and intelligence wallet balances in total_circulating.

### Impact
The same award is counted in both recipient and intelligence pool balances, with no debit from an issuance/funding source. Aggregate circulating balance can increase by twice the award. If the pool is intended as a budget/source, it is being credited rather than debited; if it is a metric, it should not be represented as a spendable wallet balance.

### Solution
Define pool semantics. For funded rewards, debit the source pool/treasury and credit recipient atomically. For newly issued rewards, post one issuance debit/credit pair to an explicit issuance account. If intelligence pools are analytics-only, remove them from wallet balances and circulating totals and store them as non-financial counters.

### Alternative
Maintain separate non-monetary attribution metrics by issuance category, never as spendable wallet balances.

### Dependencies/security/data
RE-114/117 full ledger/genesis, double-entry model, wallet classification and Owner issuance policy.

### Verification
For every reward, total debits equal credits; aggregate circulating value increases exactly once; pool metrics reconcile and cannot be spent unless explicitly defined.

**Approval:** RECOIN monetary semantics and issuance model require Owner approval.  
**Exact next action:** decide whether intelligence pools are spendable wallets or analytics-only metrics.

## 8. RE-127 — LOVE ULVEES record reports Treasury as source without debiting Treasury

### Root cause/evidence
submitLoveContribution() creates a settled ULVEES exchange with from_wallet_id='wallet-treasury', to_wallet_id=userWallet.id and recoin_amount=awardedAmount. The called awardVerifiedRecoin() credits the user wallet directly and does not debit the Treasury wallet.

### Impact
The exchange record reports a Treasury-funded transfer that is not reflected in Treasury balance movements. Reports can misstate funding provenance and wallet reconciliation.

### Solution
Either create a real atomic Treasury debit + user credit with paired postings and idempotency, or represent this as a newly issued reward from an explicit issuance account and label the ULVEES source accurately. Do not create a settled exchange record until both postings commit.

### Alternative
Separate contribution valuation/recognition from financial settlement; keep ULVEES status pending until funded and reconciled.

### Dependencies/security/data
RE-116 idempotent transfer, RE-117 genesis/issuance, double-entry ledger and Owner approval.

### Verification
Treasury balance change equals source posting; user credit equals destination posting; paired transaction conserves value; response loss/retry produces one settlement.

**Approval:** funding source and accounting semantics require Owner approval.  
**Exact next action:** map every ULVEES exchange to actual wallet postings before any further settlement.

## 9. RE-128 — NEGATIVE and BALANCE routes do not enforce sector access policy; challenge list exposes all records to authenticated users

### Root cause/evidence
- POST /api/negative/sandbox-simulate uses requireAuth only; store method checks restricted/suspended role and global NEGATIVE status/destructive flag, but does not check the sector's access_policy/allowed_user_ids.
- POST /api/negative/challenges uses requireAuth only; store method checks role and global status, but no per-user sector allowlist.
- GET /api/negative/challenges uses requireAuth only and listNegativeChallenges() returns the first 60 global records without actor filtering.
- POST /api/balance/evaluate blocks only restricted/suspended roles; it does not check BALANCE sector access/allowed_user_ids.
- listSectorsForUser() separately enforces sector status, access_policy and allowed_user_ids, but these routes do not use that policy filter.

### Impact
Authenticated users who are not Owner-authorized for NEGATIVE/BALANCE may execute actions or view global Negative challenge details, including hidden weaknesses and contradictions. This is an authorization and confidentiality gap.

### Solution
Introduce a central server-side requireSectorAccess(actor, sectorCode, action) check used by every read/write route and store method. Filter challenge records by sector access and user scope. Owner-only or allowlisted sectors must fail closed. Do not rely on client navigation hiding a page.

### Alternative
Make NEGATIVE/BALANCE explicitly public-read only if the Owner chooses; still restrict sandbox execution and sensitive challenge details to allowlisted users.

### Dependencies/security/data
Sector policy source of truth, allowed_user_ids, Owner governance and route authorization test suite.

### Verification
Test owner, allowlisted Love, unlisted authorized user, restricted and suspended accounts against every GET/POST route. Verify no unauthorized challenge metadata or sandbox action is exposed. Confirm changing UI visibility alone does not alter authorization.

**Approval:** access policy changes require Owner review. No permission changes made.  
**Exact next action:** prepare a route-by-route access matrix and central middleware proposal; do not modify live permissions.

## 10. Cycle acceptance and preservation

Read-only current-main source review. No login, reward, challenge, sandbox, contribution, transfer or wallet operation executed. No code, data, wallet, ledger, database, permission, secret, backup, canonical root or protected descendant changed. No tests run.

RE-121–RE-128 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. RE-125 and RE-128 are critical Owner-authority/access concerns and should be prioritized before any RECOIN or sector expansion.

**Next cycle:** Cycle 98 — audit the Owner approval/value-registry and ULVEES persistence path, then design an isolated proof of concept for separate submission, verification, approval and settlement states; no financial actions.
