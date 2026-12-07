# Recursive Earth — RECOIN Approval and Settlement Field-Consumer Matrix

**Cycle:** 54  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only consumer inventory; no production code or records changed.

## 1. Consumer matrix

| Field / record | Declared contract | Producer observed | Consumer observed | Gap |
|---|---|---|---|---|
| UniversalValueRegistryItem.owner_approved | Boolean in recursiveEarth.ts around line 1111 | Default seed; LOVE path; direct registerValueAsset | No consumer in RecoinEconomyView; no downstream enforcement use found in inspected store/view/routes | Flag can be incorrectly set by reward issuance and is not surfaced to the user in the inspected UI |
| LoveContributionRecord.status | verified / pending_review / rejected_spam in recursiveEarth.ts around line 1101 | submitLoveContribution around store.ts line 8045 | RecoinEconomyView lists contribution details but does not render status | Current enum cannot express reward pending Owner approval; UI hides status |
| RecoinLedgerEntry.status | awarded / blocked_anti_gaming / pending_owner_approval in recursiveEarth.ts around line 859 | awardVerifiedRecoin | Ledger view displays awarded amount or status | Reward status is visible in ledger but is not mapped to the LOVE contribution status |
| UlveesExchangeRecord.status | settled / blocked_policy in recursiveEarth.ts around line 1117 | submitLoveContribution | No explicit status display found in RecoinEconomyView | User cannot readily distinguish a settled exchange from policy-blocked exchange in the contribution list |
| LoveContributionRecord.recoin_awarded | Numeric awarded amount | submitLoveContribution from award result | Displayed as a contribution value in the LOVE list | Numeric amount alone does not explain pending, blocked, or not-yet-settled states |

## 2. Evidence and scope

- `src/types/recursiveEarth.ts`, blob `63d8080a99b1c85dc54f77008f1e11fa5ac2f216`: status and approval field contracts.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`: approval flag producer around line 8007; contribution status producer around line 8045; direct registry producer around line 8100.
- `src/components/desktop/RecoinEconomyView.tsx`, blob `0f6d16cdcbd5d0da52a48eece3613b4e290c9aa8`: LOVE contribution list around lines 580–600 and registry list around lines 606 onward; no explicit owner_approved, contribution status or ULVEES settlement status rendering found in this view.
- `tests/economyAndAtomicAccess.test.ts`, blob `b3fb9c13159eaddf4f742736a7dcfe7d6f20ae9a`: tests exercise access isolation and allowed/blocked transfer rules; inspected file does not cover Owner approval semantics or all LOVE settlement states.

## 3. Refined severity and remediation

### RE-063 — Owner approval metadata is incorrectly assigned
The field was found as a produced metadata property, but no use as an authorization gate was established in the inspected store/routes/UI. Therefore classify it as an approval-integrity and reporting defect, not a demonstrated privilege escalation. The correction remains: only an authenticated Owner approval action can set owner_approved=true. Non-Owner submissions remain false/pending. Do not retroactively rewrite records without Owner-approved reconciliation.

### RE-065 — LOVE status and settlement status are conflated and hidden
The type has only verified/pending_review/rejected_spam for contributions, while the reward ledger and ULVEES have separate statuses. The UI does not show these statuses in the contribution list. Add separate contribution-review and reward-settlement states, expose them accurately, and never display settled/awarded unless a durable commit receipt exists.

### RE-066 — Approval and settlement status are not visible in the LOVE contribution UI
**Root cause:** RecoinEconomyView renders title, description, contributor, score and ULVEES ID but omits contribution.status, reward state and ULVEES status. This prevents a user from distinguishing submitted, reviewed, pending Owner approval, blocked, and settled outcomes.

**Solution:** add explicit, separately labelled status indicators sourced from the authoritative API response: contribution review, Owner approval, reward authorization/settlement and ULVEES exchange. Do not derive one from another. Keep internal-only valuation clearly labelled and never imply external monetary value.

**Alternative:** provide a detailed transaction receipt page with the same authoritative state if a compact list is unsuitable.

**Dependencies:** RE-063–RE-065 state model and durable commit receipt contract; UI type/API updates; accessibility and multilingual labels.

**Security/data implications:** display only records the actor is authorized to see; do not expose other users' financial or contribution details. No changes to access control.

**Verification:** test every combination of contribution review, reward approval and ULVEES status; verify correct text and no false settlement; test role-based personal/Owner views and multilingual/accessibility behavior.

**Approval:** production UI/API/type changes require explicit Owner approval. No change made.

**Exact next action:** propose a backward-compatible status model and UI presentation using isolated fixtures before production edits.

## 4. Cycle acceptance

This cycle resolves uncertainty about whether owner_approved is currently an enforcement gate: no downstream use was found in the inspected files. It narrows RE-063 to metadata integrity/reporting and records RE-066 as a user-visible status gap. No tests were run and no code/data was changed.

All findings have documented solutions, alternatives where appropriate, dependencies, security/data implications, implementation and verification criteria, approval status and next actions.

**Next cycle:** Cycle 55 — design a backward-compatible RECOIN/LOVE status state machine and transaction receipt contract; do not change production code or data.
