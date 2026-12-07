# Recursive Earth — LOVE / ULVEES Approval Semantics and Composite-Commit Audit

**Cycle:** 53  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source audit and remediation design. No records, wallets, rewards or Owner approvals changed.

## Findings

### RE-063 — A reward can set a value-registry record's Owner approval flag

**Root cause:** submitLoveContribution constructs its generated UniversalValueRegistryItem with owner_approved set to true when either the actor is Owner OR awardVerifiedRecoin returns a positive reward. A successful reward is not an Owner decision and cannot grant Owner approval.

**Evidence:** server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3, around line 8007:
owner_approved: actor.role === 'owner' || recoinOut.awardedAmount > 0.
The separate registerValueAsset path around line 8100 sets owner_approved only when actor.role === 'owner', demonstrating inconsistent semantics between the two creation paths. The type UniversalValueRegistryItem in src/types/recursiveEarth.ts blob 63d8080a99b1c85dc54f77008f1e11fa5ac2f216 line ~1111 declares owner_approved as a distinct boolean property.

**Impact:** a non-Owner contributor whose reward is granted can create a registry record represented as Owner-approved without an Owner decision. This is an approval-integrity defect, even though no downstream authorization use of this specific flag was established in this audit.

**Solution:** set owner_approved strictly from an authenticated Owner approval action, never from reward amount, contributor role other than Owner, score, or automatic heuristic. For non-Owner submissions, keep false and create an explicit pending Owner-review state or a separate review-status field. Record approver identity, timestamp and policy/version for every approval. Keep reward eligibility independent from registry approval.

**Alternative:** if the field is not intended to represent Owner authorization, rename it to an accurately scoped field such as internally_validated and add a separate owner_approved flag; migrate existing records only after an Owner-approved reconciliation plan.

**Dependencies:** field semantics review, API/UI review workflow, audit metadata and backward-compatible type/data migration plan.

**Security/data implications:** do not infer approval from a balance change; preserve current records and provenance; do not silently rewrite historical approvals. Existing entries with owner_approved=true from this path need read-only identification and Owner-directed reconciliation.

**Verification:** non-Owner contributor with reward > 0 must still produce owner_approved=false; reward blocked/pending must not change approval; Owner approval action sets true with actor/time audit; non-Owner cannot call or simulate that action; registry and reward remain separately traceable.

**Approval:** production code, schema/data migration and historical-record correction require explicit Owner approval. No change made.

**Exact next action:** inspect all consumers of owner_approved and design the explicit Owner-review transition before proposing a patch.

### RE-064 — LOVE contribution and RECOIN reward are not one atomic operation

**Root cause:** submitLoveContribution first calls awardVerifiedRecoin. That method changes wallet/pool balances, adds a reward ledger entry and calls persistToDisk. submitLoveContribution then creates and appends the value-registry item, ULVEES exchange and LOVE contribution records, and calls persistToDisk again. The reward can therefore be persisted independently before the supporting contribution/valuation/exchange records are persisted.

**Evidence:** same server/store.ts blob. awardVerifiedRecoin around line 6230 calls persistToDisk before returning. submitLoveContribution around line 7953 calls awardVerifiedRecoin, then appends value_registry, ulvees_exchanges and love_contributions, then calls persistToDisk again. persistToDisk around line 2570 swallows persistence failures and does not return a commit result (RE-060).

**Impact:** a crash or second-write failure can leave a persisted reward without the complete LOVE/ULVEES provenance chain, or can leave memory and disk disagreeing. This undermines contribution auditability and reward integrity.

**Solution:** make the entire LOVE contribution, value-registry entry, ULVEES record, reward ledger entry, and wallet/pool postings a single transaction boundary. Prepare all records in a candidate state; validate eligibility and dedupe; persist one atomic commit/journal entry; publish one receipt only after durable commit. Do not call a public persistence-performing reward method as an inner step of a larger multi-record transaction. Use a shared internal reward-planning helper that does not persist independently.

**Alternative:** use a transactional database transaction with foreign keys/unique constraints and a single commit; retain an outbox for external side effects only after commit.

**Dependencies:** RE-060 durable-commit contract; transaction wrapper; stable idempotency key for contribution submissions; cross-record IDs/constraints; isolated crash/failure tests.

**Security/data implications:** no reward may be considered verified without its supporting evidence and provenance. Preserve current wallet, reward, contribution and registry records. No automatic financial reversal or correction of live history.

**Verification:** inject crash/failure after each logical step; after restart, prove either all related records and postings exist exactly once or none are committed; verify no orphan reward, no orphan ULVEES record, no duplicate reward and balanced wallet/journal totals.

**Approval:** production financial code and data changes require explicit Owner approval. No change made.

**Exact next action:** map the complete LOVE submission transaction and define its atomic record set plus stable request idempotency contract; no live submissions.

### RE-065 — LOVE contribution status can say verified while reward remains pending Owner approval

**Root cause:** contribution status is assigned as rejected_spam only when the reward ledger status is blocked_anti_gaming; every other status becomes verified. The reward engine can return pending_owner_approval with awardedAmount zero, so the contribution can be labeled verified while the associated ULVEES record is blocked_policy and no reward has been issued.

**Evidence:** server/store.ts around line 8007 sets status based only on whether recoinOut.entry.status equals blocked_anti_gaming; awardVerifiedRecoin around line 6230 can return pending_owner_approval when the requested amount exceeds policy.require_owner_approval_above.

**Impact:** status semantics can mislead users and reporting about whether the contribution itself was verified, whether the reward was approved, and whether settlement occurred.

**Solution:** model contribution review and reward settlement as separate explicit statuses, e.g. contribution_review_status (submitted/verified/rejected/pending_review) and reward_status (not_eligible/pending_owner_approval/awarded/blocked). Do not overload one status field. Display reward pending separately from contribution validation.

**Alternative:** retain the current enum but add an explicit pending_owner_approval contribution state and define exact transition rules; less expressive than separate dimensions.

**Dependencies:** type/API/UI updates, status migration/defaulting, audit trail and reporting review.

**Security/data implications:** never present pending reward as settled or verified financial value. Preserve contribution content and evidence; no reward re-issuance during migration.

**Verification:** test every reward outcome against contribution status, ULVEES status and wallet postings; assert the UI never reports settled/awarded unless a durable receipt exists.

**Approval:** production code/type/data changes require explicit Owner approval. No change made.

**Exact next action:** define the status state machine and review all dashboards/report exports before patch proposal.

## Cycle 53 verification and acceptance

Read-only source inspection only. No tests run; no financial operation or production mutation. No SQL/Supabase/database, permissions, backup, canonical-root or protected-descendant changes.

All three findings have root cause, evidence, solution, alternative, dependencies, security/data implications, implementation and verification criteria, approval status and exact next action. None is marked fixed.

**Next cycle:** Cycle 54 — inspect every consumer of UniversalValueRegistryItem.owner_approved, contribution status, ULVEES status and financial reporting; prepare a field-consumer matrix and migration-safe patch proposal for RE-063–RE-065.
