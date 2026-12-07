# RECOIN Reward Eligibility, Evidence Validation and Issuance Authorization Audit

**Cycle:** 186  
**Scope:** every `awardVerifiedRecoin()` call site, source/evidence binding, internal/external validation, Owner approval threshold, LOVE contribution state, NEGATIVE challenge/sandbox verification and ULVEES settlement semantics.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected the central award function and UCRE/descendant, sandbox, BALANCE, challenge and LOVE contribution call sites plus associated API routes. No reward was issued, no contribution/challenge/simulation was submitted, and no wallet, ledger, database or production state was read or changed.

## Positive controls confirmed

- RECOIN access is checked against current Owner-granted permission.
- Policy can block manufactured/duplicate disputes, enforce daily user caps and place above-threshold awards into `pending_owner_approval`.
- Peer-to-peer transfers remain blocked pending Verified Loved Ones verification, consent and Owner authorization.
- RECOIN records retain source-type/source-ID fields, and the reward function accepts a stable dedupe key.
- These controls do not by themselves validate the source evidence or prove that a test/valuation/approval actually occurred.

## Finding RE-289 — central reward issuer trusts caller-supplied “verified” source metadata without validating evidence

**Root cause:** `awardVerifiedRecoin()` accepts caller-supplied `verified_source_type`, `verified_source_id`, `reason` and `dedupeKey`. It checks recipient access, policy enabled, amount, regex/duplicate reason and daily cap, then awards automatically unless the amount exceeds the configured Owner-approval threshold. It does not resolve the source ID to an authoritative source record, verify a signed test/validation result, confirm internal/external validation status, or verify that the source belongs to the recipient. The source strings are recorded as if verified, but are not independently validated in this function.

**Impact/evidence:** any internal call site that passes a generated ID and descriptive string can create a reward without proof that the contribution or outcome met a defined verification standard. The inspected call sites include positive descendant creation, sandbox simulation, BALANCE evaluation, NEGATIVE challenge and LOVE contribution. Below-threshold awards can be issued without Owner review even where no independent evidence validator ran. This is a confirmed trust-boundary gap; no reward was issued.

**Preferred solution:** require an immutable evidence/validation record before reward issuance. The record must bind source type/ID, recipient, exact contribution/result, evidence hashes, validator identity, internal validation outcome, external validation outcome where appropriate, policy version, approval state, timestamp and idempotency key. The award engine must resolve and verify that record server-side; caller-provided strings alone are never proof. Pending/failed validation must not credit a wallet or mark value as confirmed. Owner approval must be an explicit signed decision, not inferred from a threshold or reward success.

**Alternative:** make the award engine create a pending issuance record only. A separate independent validator and Owner approval workflow promotes it to an immutable posted ledger transaction. This is safer but delays small rewards and requires review capacity.

**Dependencies/resources:** Owner-approved reward/verification policy; evidence registry; validator identity/attestation; external validation adapters where appropriate; RE-286 immutable ledger; RE-287 idempotent transaction layer; RE-288 accounting model.

**Security/data implications:** preserve all existing ledger entries and unverified statuses. Never rewrite a prior unverified reward as verified without evidence. No external financial value, commercial valuation or transfer is authorized by this audit.

**Verification criteria:** forged/nonexistent source IDs cannot earn rewards; evidence hash/source binding must match recipient and activity; validation status and Owner approval are independently verified; pending/failed evidence creates no spendable balance; duplicate event ID is rejected by durable idempotency; audit trail records validator and policy version; independent reviewer reproduces the award decision from evidence.

**Approval/status:** reward authorization and evidence schema require explicit Owner approval. Inspected; missing source/evidence verification confirmed statically; preferred/alternative solutions designed; no reward/state/source change or runtime test; not independently verified.

## Finding RE-290 — LOVE contribution status and Owner approval are inferred from reward success

**Root cause:** `submitLoveContribution()` calculates a value score from description length, creates a contribution and value-registry item, and calls `awardVerifiedRecoin()`. It sets `valueItem.owner_approved` to true when the actor is Owner **or when any positive reward was awarded**. It sets contribution status to `verified` unless the award entry is specifically `blocked_anti_gaming`; a `pending_owner_approval` award or disabled/no-award path can still produce a contribution marked `verified`.

**Impact/evidence:** a non-Owner can receive a value item with `owner_approved: true` merely because a reward was issued. A pending or absent reward can still lead to a contribution status of `verified`. This confuses reward eligibility with independent contribution validation and Owner consent, potentially contaminating the Universal Value Registry and downstream business/RECOIN reporting. No contribution was submitted.

**Preferred solution:** make Owner approval a separate immutable field/state set only by an authenticated Owner approval action. Introduce distinct contribution states such as `submitted`, `internally_validated`, `externally_validated`, `pending_owner_approval`, `approved`, `rejected`; never derive them from reward amount. Derive the value score from documented evidence/validation rather than description length alone. Reward posting must reference the final approved state.

**Alternative:** keep the current form but default all user-submitted contributions to `submitted` and set `owner_approved=false`; allow only an explicit Owner review workflow to transition the item to approved/verified.

**Dependencies/resources:** Owner-approved contribution lifecycle; validation rubric; audit events for each transition; downstream UCRE/ULVEES/business consumer review.

**Security/data implications:** do not modify existing Owner approval flags or valuation records without a reviewed correction plan. Preserve external-market claims as disabled until legal/Owner approval. No commercial or financial action is authorized.

**Verification criteria:** non-Owner reward success never sets Owner approval; pending/disabled/blocked reward never marks a contribution verified; only a signed Owner approval changes `owner_approved`; independent validation evidence is required for verified status; downstream reports distinguish submitted, validated and approved values.

**Approval/status:** contribution state/approval contract requires Owner approval. Inspected; false approval/status derivation confirmed statically; solution and alternative designed; no data/source change or runtime test; not independently verified.

## Finding RE-291 — NEGATIVE challenge and sandbox records claim verification without an executed validation

**Root cause and evidence:**
- `executeNegativeChallenge()` sets `manufactured_risk_check: 'verified_genuine'` whenever a user-submitted thesis passes a minimum 15-character check, a small regex denylist and a same-day duplicate-text check. It does not require evidence, independent review or a validator result before awarding `negative_challenge_reward`.
- `runNegativeSandboxSimulation()` selects a hard-coded scenario object containing predetermined scores/findings/recovery steps. It does not execute a sandbox, inject faults, run tests or verify rollback in the inspected function, yet sets `isolated_sandbox: true`, `rollback_verified: true`, records “executed” and awards `reward_per_verified_sandbox_fix`.

**Impact/evidence:** arbitrary non-matching challenge text can be labelled `verified_genuine` and rewarded; static scenario templates can be recorded as completed simulations with rollback verified and rewarded despite no test execution. This can create unverified RECOIN value and false security/resilience evidence. No challenge or simulation was run.

**Preferred solution:** for challenges, require evidence references and independent validation before changing status to genuine or awarding value. For sandbox runs, require a real isolated runner with immutable run ID, input/config hash, execution logs, test results, resource isolation proof and independently verified rollback receipt. Until those artifacts exist, label records `proposed` or `illustrative`, set `rollback_verified=false`, and issue no verification reward.

**Alternative:** disable RECOIN rewards for these two workflows until a proper evidence/validator pipeline is implemented; preserve descriptive drafts as unverified research submissions.

**Dependencies/resources:** isolated test runner and attestation; evidence registry; independent validator; anti-gaming rules; Owner approval for any reward policy change; RE-289 evidence gate.

**Security/data implications:** do not represent synthetic scenarios as executed tests or claim production isolation without evidence. Do not alter existing historical records without a transparent correction/audit entry. No destructive sandbox or production experiment is authorized.

**Verification criteria:** challenge status cannot become verified_genuine without evidence and independent validation; synthetic text cannot earn reward; sandbox reward is impossible without a signed execution receipt and passing rollback verification; static templates are clearly marked illustrative; audit/ledger entries link to evidence hashes; independent reviewer can reproduce results.

**Approval/status:** validation workflow and reward gating require Owner approval. Inspected; false verification claims confirmed statically; preferred/alternative solutions designed; no sandbox/challenge/reward/source operation; no runtime tests; not independently verified.

## Finding RE-292 — ULVEES marks a Treasury-to-user exchange settled without debiting Treasury

**Root cause:** `submitLoveContribution()` creates an `UlveesExchangeRecord` with `from_wallet_id: 'wallet-treasury'`, `to_wallet_id: userWallet.id` and status `settled` whenever `recoinOut.awardedAmount > 0`. The actual reward path in `awardVerifiedRecoin()` credits the user wallet directly (and may credit an intelligence pool); it does not debit the Treasury wallet or create a balanced transfer journal entry for the claimed ULVEES source/destination.

**Impact/evidence:** the ULVEES record states a Treasury-to-user transfer settled, but the source Treasury balance is not reduced and the RECOIN ledger entry is an issuance credit to the recipient. This misstates the economic event and breaks source/destination reconciliation. No wallet or ULVEES record was read or changed.

**Preferred solution:** distinguish issuance from transfer. If the reward is new issuance, record an authorized issuance from a defined issuance account and do not label it a Treasury transfer. If it is a Treasury-funded transfer, debit Treasury and credit the user in one atomic double-entry transaction with matching ledger legs. ULVEES status becomes settled only after both legs and durable commit are verified.

**Alternative:** store ULVEES as a non-monetary attribution record with `from_wallet_id=null` and an explicit `funding_type='issuance'`; do not claim settlement or Treasury funding unless a real transaction exists.

**Dependencies/resources:** Owner-approved RECOIN chart of accounts and issuance-vs-transfer semantics; double-entry ledger; RE-286 immutable history; RE-287 idempotency; RE-288 pool accounting.

**Security/data implications:** do not debit or credit any live wallet as part of this audit. Preserve existing records; corrections must be append-only and independently reconciled. No external financial commitment is authorized.

**Verification criteria:** for issuance, total supply changes exactly once and no Treasury debit is claimed; for Treasury transfer, Treasury debit equals recipient credit and ledger legs balance; ULVEES status is settled only after durable commit; replay cannot duplicate either leg; independent wallet/ledger/ULVEES reconciliation shows zero unexplained difference.

**Approval/status:** accounting semantics and any correction require explicit Owner approval. Inspected; false settled-source/destination mapping confirmed statically; preferred/alternative solutions designed; no wallet/ledger/production operation or runtime test; not independently verified.

## Revalidation — existing findings, not new IDs

- **RE-286:** authoritative ledger truncation to 300 still undermines evidence retention and reward deduplication.
- **RE-288:** intelligence pool balance increments still lack a matching ledger leg.
- **RE-284/285:** wallet auto-seeding and unbacked genesis balances remain open.
- **RE-289 is the shared reward-verification boundary;** RE-290/291/292 describe separate concrete workflow/accounting defects, not duplicate labels.

## Remediation register and cycle acceptance

- RE-289: inspected; reward engine trusts caller-supplied verification metadata; evidence-bound issuance gate designed; Owner approval required.
- RE-290: inspected; LOVE contribution Owner approval/status derived from reward success; separate approval lifecycle designed; Owner approval required.
- RE-291: inspected; NEGATIVE challenge heuristic and static sandbox can claim verified results/rewards without execution/evidence; disable-until-verified alternative designed; Owner approval required.
- RE-292: inspected; ULVEES settled Treasury transfer has no matching Treasury debit/transfer ledger; issuance-vs-transfer accounting alternatives designed; Owner approval required.
- No reward, contribution, challenge, sandbox, transfer, wallet, ledger, database/Supabase or production operation occurred.
- **Exact next action:** Cycle 187 — audit RECOIN wallet initialization/ensureWallet behavior, balance component invariants, frozen state, non-negative constraints, integer precision and direct balance mutation paths. Read-only; do not create wallets or alter balances.
- **Meaningful cycles completed:** 127
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** four distinct reward verification, governance and settlement defects have root causes, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. No unverified reward or test is represented as complete.
