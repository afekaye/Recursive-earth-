# Recursive Earth — RECOIN and LOVE Transaction State Machine / Durable Receipt Contract

**Cycle:** 55  
**Status:** Proposed backward-compatible design only. No production code, API, database or financial data changed.

## 1. Design goals

1. A contribution being reviewed, a reward being approved, a reward being durably committed, and an ULVEES exchange being settled are separate facts.
2. Owner approval is an explicit authenticated decision, never inferred from reward eligibility or amount.
3. A client must never receive a committed receipt before the authoritative primary commit is durable and verified.
4. One LOVE submission and all of its financial/provenance records commit atomically or not at all.
5. Retries after timeouts/restarts are idempotent; same key/different payload is rejected.
6. Existing records and fields remain readable during a controlled compatibility period; no silent historical rewriting.

## 2. Proposed independent state dimensions

### Contribution review
- `submitted`: received, not yet evaluated.
- `internally_validated`: internal checks passed; does not imply Owner approval or reward.
- `external_validation_pending`: external evidence/review required where policy calls for it.
- `owner_review_required`: explicit Owner decision required for this category/value/risk.
- `rejected`: review failed with a reason and evidence reference.
- `legacy_unreconciled`: historical record whose old status cannot be mapped with certainty.

### Owner approval
- `not_required`: policy says no Owner approval for this particular record.
- `pending`: awaiting explicit Owner decision.
- `approved`: authenticated Owner decision recorded with approver ID, timestamp, policy version and audit event.
- `rejected`: Owner declined.
- `revoked`: prior approval revoked by an authenticated Owner action.
- `legacy_unverified`: historical boolean exists but no reliable approval event was found.

### Reward lifecycle
- `not_eligible`: policy says no reward.
- `pending_owner_approval`: threshold or policy requires Owner approval.
- `approved_for_issue`: approval granted but no financial commit yet.
- `committed`: wallet postings and immutable journal entry durably committed; receipt exists.
- `blocked_policy`: rejected by anti-farming, cap, freeze or policy.
- `failed`: no durable commit occurred.
- `needs_reconciliation`: outcome uncertain after a crash/timeout; block duplicate issuance until reconciled.

### ULVEES exchange lifecycle
- `not_started`
- `prepared`
- `settled`: all required ledger postings and linked records committed atomically.
- `blocked_policy`
- `needs_reconciliation`

No state in one dimension automatically sets another dimension to approved/settled/committed.

## 3. Transition rules

- Submission creates a durable pending record with a stable request ID and payload hash.
- Internal validation may move contribution review to internally_validated; it cannot set Owner approval.
- If Owner approval is required, reward remains pending_owner_approval and ULVEES remains prepared or blocked pending policy.
- An Owner approval action must be authenticated and audited; approval permits a later commit but does not itself create RECOIN.
- The financial transaction commits reward ledger entry, debit/credit postings, contribution record, value-registry record, ULVEES record and idempotency receipt in one transaction boundary.
- Only after durable commit does reward status become committed and ULVEES status become settled.
- On a known pre-commit failure, all candidate changes are discarded and reward status is failed.
- On an ambiguous outcome (e.g. crash after storage commit but before response), retry with the same idempotency key returns the original receipt; if commit state cannot be proven, mark needs_reconciliation and block a second posting.
- Rejection or revocation does not erase historical records. Any reversal is a separate immutable compensating transaction, subject to Owner policy.

## 4. Durable receipt schema (conceptual)

A receipt should contain:
- operation_id and idempotency_key;
- authenticated actor_id and session/audit correlation ID;
- operation_type;
- canonical payload_hash;
- source and destination wallet IDs where relevant;
- related contribution, value-registry, ULVEES and ledger entry IDs;
- exact integer amount and currency/unit type;
- final reward, approval and settlement statuses;
- committed_at and authoritative journal sequence/version;
- committed_state_hash or equivalent storage commit reference;
- persistence redundancy status (healthy/degraded);
- policy/version reference and validation provenance.

Never include passwords, bearer tokens, secret material or unnecessary personal data. A receipt is not proof of external monetary value; RECOIN remains an internal ecosystem unit unless a separately approved legal/financial framework says otherwise.

## 5. Persistence contract and commit boundary

- Build a candidate state or database transaction without publishing it as authoritative.
- Validate actor authorization, Owner approval, frozen state, balance constraints, limits and idempotency key.
- Write the immutable journal event and unique idempotency record in the same atomic transaction as all wallet postings and related records.
- Commit through the authoritative durable store and verify the commit/version.
- Only then update in-memory projections and return the committed receipt.
- If the authoritative commit fails, return a failure and leave no authoritative in-memory mutation.
- If the primary commit succeeds but a secondary last-good replica/checkpoint fails, retain the committed result, mark redundancy degraded, alert, and apply a separately defined safety policy. Do not tell the client the financial operation failed if it is already durably committed; do not retry as a new operation.
- If outcome is uncertain, return a non-success pending-reconciliation result and resolve by querying the same operation ID.

## 6. Backward compatibility and migration safety

- Add new state dimensions as optional fields first; preserve current status and boolean fields during read compatibility.
- Do not infer historical Owner approval from old owner_approved=true alone until its producer path and audit evidence are reconciled.
- Map legacy contribution status 'verified' to a legacy-unreconciled/internal-validation interpretation only after policy review; do not claim historic reward settlement from that field.
- Keep old API response fields temporarily, but add explicit new fields and deprecation telemetry.
- Do not rewrite, delete or compact current ledger entries. Preserve backups and generate a verified reconciliation report before any migration.
- Any migration must be additive, reversible and tested against a copied fixture; production rollout requires explicit Owner approval.

## 7. Acceptance test matrix

1. Non-Owner submits contribution: owner approval remains pending/not required according to policy; never auto-approved by reward.
2. Positive reward eligibility without Owner approval: reward remains pending; no wallet posting; ULVEES not settled.
3. Owner approval recorded: audit actor/time/policy version present; still no reward until durable commit.
4. Successful composite transaction: all related records appear exactly once with one receipt and balanced wallet/journal totals.
5. Failure before commit: no related record or balance mutation becomes authoritative.
6. Crash after commit before HTTP response: same key returns original receipt; no duplicate.
7. Same idempotency key with different payload: reject.
8. Last-good replication failure after primary commit: receipt shows committed/degraded, not a false failure or duplicate retry.
9. Corruption-blocked persistence: no committed receipt and no in-memory authoritative mutation.
10. Legacy records: preserve exact original bytes/values; new fields are marked legacy_unreconciled/legacy_unverified where provenance is insufficient.
11. Role-based views: only authorized users see their records; Owner can inspect governance metadata.
12. UI displays contribution review, Owner approval, reward status and ULVEES settlement independently.

## 8. Approval and next action

- **Design:** proposed for Owner review; not implemented.
- **Production source/API/type/database changes:** explicit Owner approval required.
- **Financial operations:** no real RECOIN transfer, issuance or reversal may be used as a test.
- **Next action:** build an isolated fixture-based model and API contract tests for the state transitions and receipt invariants; do not modify main or live data.
