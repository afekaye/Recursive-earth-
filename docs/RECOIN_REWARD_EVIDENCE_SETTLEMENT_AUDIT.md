# Recursive Earth — RECOIN Reward Eligibility, Evidence and Settlement State Audit

**Cycle:** 121  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source/UI audit. No rewards, balances, contributions, valuations, ledger entries or transactions were created or changed.

## 1. Evidence inspected

- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3:
  - awardVerifiedRecoin is called by daily login, positive descendant creation, negative challenge submission and LOVE contribution submission.
  - awardVerifiedRecoin applies policy amount/daily cap, duplicate/reason heuristics and threshold approval logic; it does not resolve the source record and independently validate evidence/outcome before crediting earned_balance.
  - submitLoveContribution computes verified_value_score from description length; it can auto-award a fixed base reward below the Owner approval threshold and sets owner_approved true when a positive reward is returned.
  - submitLoveContribution sets contribution status to verified unless anti-gaming marks it rejected, even where ULVEES status is pending_owner_approval/blocked_policy and awarded amount is zero.
  - submitNegativeChallenge marks a challenge verified_genuine when thesis length is at least 15 characters, it is not a duplicate in the retained challenge list and it does not match a keyword blacklist. It then calls awardVerifiedRecoin for a fixed reward. No evidence, test result or independent reviewer record is required for that verified_genuine label.
  - createDescendant automatically calls awardVerifiedRecoin for positive-face descendant creation; the amount is policy-derived. The same method creates a UCRE record with lifecycle_stage='tested' and testing_status='tested' without running a test suite or recording independent test evidence.
  - transferRecoin permits earned_balance to be transferred to canonical Treasury; the auto-awarded balances therefore enter the spendable/transferable balance path.
  - registerValueAsset labels non-Owner valuation entries pending_legal_review/internal_unit_only; no evidence was found that these internal valuation units are added to circulating RECOIN.
  - The 300-entry RECOIN ledger retention limit and its effect on daily caps/dedupe revalidate RE-062.
- src/components/desktop/RecoinEconomyView.tsx blob 9f2bbac77c84b6d85e02b5d7a2c15d4b5a1c:
  - contribution history displays contribution.status and verified_value_score;
  - the submit handler reports “ULVEES settled” even when recoin_awarded is zero;
  - the UI does not display the distinct Owner approval state for contribution entries.
- Prior docs/LOVE_ULVEES_APPROVAL_AND_ATOMICITY_AUDIT.md and RECOIN_PERSISTENCE_IDEMPOTENCY_LEDGER_AUDIT.md rechecked.

## 2. RE-208 — Negative challenge is labelled verified_genuine and rewarded using a text/blacklist heuristic

### Root cause and evidence

submitNegativeChallenge sets manufactured_risk_check to verified_genuine when:
- thesis length is at least 15 characters;
- no retained challenge has the same thesis on the same day;
- the thesis does not contain a short list of suspicious/manufactured keywords.

It then calls awardVerifiedRecoin with the policy negative reward. The challenge is not required to include a reproducible test case, evidence hash, affected version, measured impact, independent reviewer or Owner approval. The blacklist and duplicate check are not validation of genuine defensive value.

### Impact

A user can submit arbitrary text meeting the length/keyword test and have it labelled verified_genuine. If RECOIN access and policy allow the reward, the resulting amount is credited to earned_balance and becomes transferable to Treasury. This creates a reward-farming path and falsely records unverified content as genuine.

### Solution

Separate submission from validation:
1. Initial state is submitted/pending_validation, never verified_genuine.
2. Require reproducible evidence: target/version, expected versus actual behavior, test artifact or evidence hash, reproduction steps and impact.
3. Run internal validation in an isolated environment; record validator identity, tool/version, test result and evidence hash.
4. Require external validation where policy classifies the finding as high impact or where internal validation is insufficient.
5. Require Owner approval for reward issuance under the current governance model.
6. Only after all gates pass, create a separate immutable reward decision and ledger posting.
7. Store the validation outcome independently from the reward state; a failed validation must not be relabelled as a contribution reward.

### Alternative

Keep challenge submissions visible as unverified reports and award no RECOIN until a human/Owner-reviewed validation process is available.

### Dependencies/security/data implications

Requires a versioned evidence/validation record, isolated test runner, anti-farming policy and auditable reward decision. Do not alter existing challenge records or claw back balances automatically.

### Verification

Test arbitrary 15-character strings, blacklist evasion, duplicate submissions, changed target titles, repeated users, high-impact claims and invalid evidence. Assert none receive verified_genuine or spendable reward without passing the defined validation/approval workflow.

**Approval:** reward eligibility and challenge-validation policy require Owner review.  
**Exact next action:** define a validation state machine and evidence schema; leave current rewards unchanged.

## 3. RE-209 — Positive descendant creation receives spendable RECOIN and UCRE “tested” status without outcome validation

### Root cause and evidence

createDescendant automatically issues a policy-derived reward for positive-face creation through awardVerifiedRecoin. In the same method, it creates a UCRE entry with lifecycle_stage='tested' and testing_status='tested'. The method does not run tests or attach independent validation evidence before these assignments.

### Impact

Creating a descendant is treated as proof of tested defensive value. The creator receives earned_balance that can be transferred to Treasury, even though the descendant may not have passed tests or produced a verified outcome. This can reward quantity of creation rather than measured value and can misstate UCRE lifecycle status.

### Solution

- Record new descendants as created/prototype, not tested.
- Require actual isolated tests, test-suite version, test artifact hash, result, independent validation and outcome metrics before advancing lifecycle_stage/testing_status.
- Keep creation incentive, if desired, as a separate explicitly named non-value bonus with Owner-approved budget, not a verified defensive-value reward.
- Award value-based RECOIN only after measured, validated outcomes and Owner-approved reward decision.
- Enforce per-user creation quotas and idempotent source references.

### Alternative

Disable automatic descendant creation rewards and retain the current descendant creation workflow without financial issuance until the validation engine is operational.

### Dependencies/security/data implications

Requires UCRE lifecycle transition rules, test evidence registry, reward approval record, anti-farming controls and an Owner policy decision. Existing UCRE history and wallets must remain unchanged pending a separately approved reconciliation plan.

### Verification

Create a synthetic descendant without tests and assert lifecycle remains prototype/created and reward remains pending/zero. Add successful test evidence and independent validation; only then allow Owner-approved transition and reward. Test duplicate creation, replay and daily limits.

**Approval:** UCRE lifecycle and RECOIN reward changes require Owner approval.  
**Exact next action:** separate creation, test validation and reward issuance states in the architecture proposal.

## 4. RE-210 — LOVE contribution heuristic and UI settlement state misrepresent validation/approval

### Root cause and evidence

submitLoveContribution derives verified_value_score from description length, not verified outcome. It may automatically award a base reward and set owner_approved true because a positive reward was issued, rather than because an Owner approved it. If the award is pending or blocked, contribution status can still be verified while ULVEES is not settled.

The UI reports “ULVEES settled” on successful submission even when recoin_awarded is zero, and displays contribution status/score without a distinct Owner approval indicator.

### Impact

Users and reviewers can mistake a text-quality heuristic for verified value, a positive automatic reward for Owner approval, and a successfully submitted contribution for a financially settled ULVEES transaction. This undermines accounting clarity and can misstate what is confirmed value.

### Solution

Use separate fields and states:
- contribution_status: submitted, under_review, validated, rejected;
- evidence_validation_status: pending, internally_validated, externally_validated, failed;
- owner_approval_status: not_required, pending, approved, rejected, revoked;
- reward_status: not_eligible, pending, approved, posted, reversed;
- settlement_status: not_started, pending, settled, failed, reversed.

The UI must render the exact server state. A score based on description length must be labelled completeness/quality heuristic, never verified_value_score. owner_approved must be set only by an Owner approval event, not by reward issuance.

### Alternative

Until the state machine exists, display all submissions as pending/unverified, show only actual awarded amount, and never use “verified”, “approved” or “settled” unless the corresponding state is independently confirmed.

### Dependencies/security/data implications

Requires contribution/ULVEES DTO and UI changes, migration plan and ledger status semantics. Preserve current contribution and reward history; do not retroactively rewrite approval fields without Owner approval.

### Verification

Test pending Owner approval, zero reward, blocked policy, failed validation, successful validation without Owner approval, approved but not yet posted, posted, failed posting and reversed transaction. UI status and API values must match exactly; zero reward must never display settled.

**Approval:** contribution/reward state model requires Owner review.  
**Exact next action:** prepare state-machine schema and UI truth-table; no balance or ledger change.

## 5. RE-211 — Reward engine trusts internal caller/source metadata instead of verified evidence

### Root cause and evidence

awardVerifiedRecoin receives recipient, amount, source_type, source_id and reason from internal callers. It applies caps, duplicate and reason heuristics, but does not verify that the referenced source record exists, is in a validated state, has immutable evidence, or carries the required Owner/external approval. It credits earned_balance and appends an awarded ledger record based on caller-provided metadata.

### Impact

The method name and ledger status imply verified value, but the method is an issuance primitive, not a verification engine. Any internal caller that supplies an amount/source can create earned balance without the value validation contract. Current LOVE, NEGATIVE and descendant callsites demonstrate this gap.

### Solution

Split the workflow:
1. validateEvidence(source_record) returns a signed/immutable ValidationReceipt;
2. authorizeReward(ValidationReceipt, OwnerApproval, policy_version) returns a RewardAuthorization;
3. postReward(RewardAuthorization, idempotency_key) performs one atomic ledger/wallet commit;
4. no public/internal call may post an award from a bare amount and source string.
Use a separate issuance type for daily login bonuses so they cannot be mistaken for verified contribution value.

### Alternative

Restrict awardVerifiedRecoin to a private internal module and require an unforgeable VerifiedValueReceipt parameter; reject all legacy calls until migrated.

### Dependencies/security/data implications

Requires validation receipt schema, Owner approval service, immutable source IDs, transaction idempotency, double-entry issuance record and migration plan. No reward issuance or balance correction during this audit.

### Verification

Directly call the reward service with missing source, nonexistent source, pending/rejected source, mismatched evidence hash, missing Owner approval, duplicate authorization and altered amount. All invalid requests must be rejected before wallet/ledger mutation. Valid authorization must create exactly one auditable issuance.

**Approval:** reward engine redesign and any balance reconciliation require explicit Owner approval.  
**Exact next action:** define a non-bypassable validation/authorization/posting interface.

## 6. Revalidated existing issues (not counted as new)

- RE-063/064/065/125 remain: LOVE contribution auto-reward, owner_approved conflation, contribution status mismatch and non-atomic multi-record persistence.
- RE-062 remains: 300-entry ledger retention weakens historical integrity and anti-farming calculations; the daily cap calculation depends on the retained ledger, so truncation can undercount prior same-day rewards.
- RE-060 remains: reward and ledger persistence can be acknowledged without durable commit confirmation.
- The UI settlement phrase is an additional consumer-side defect found while revalidating RE-065.

## 7. Cycle acceptance and preservation

Read-only source/UI audit. No reward, wallet balance, contribution, value registry item, challenge, UCRE record, ledger entry, transfer, database, backup, permission, canonical root or protected descendant was changed. No tests run.

RE-208–211 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Existing RE-062/063/064/065/125 remain unresolved and are not marked fixed.

**Next cycle:** Cycle 122 — inspect wallet issuance/debit accounting, transfer posting, treasury reconciliation, ledger retention and balance recomputation; verify that every balance change has a matched immutable journal event and that reports can be independently reconciled. No RECOIN transaction or balance change.
