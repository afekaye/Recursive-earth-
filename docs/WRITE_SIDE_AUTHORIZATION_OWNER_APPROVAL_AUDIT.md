# Recursive Earth — Write-Side Authorization and Owner Approval Boundary Audit

**Cycle:** 117  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only route/store audit. No permissions, policies, descendants, quantum hardware, RECOIN balances or transactions were changed.

## 1. Evidence inspected

- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b:
  - PATCH /api/owner/users/:id requires requireAuth and requireOwner.
  - PATCH /api/owner/policies requires requireAuth and requireOwner and constructs a server allowlist of policy fields.
  - PATCH /api/owner/recoin/policy requires requireAuth and requireOwner.
  - POST /api/descendants requires authentication and passes the authenticated user to the store; it does not take owner_id from the client.
  - PATCH /api/descendants/:id/policy requires authentication and delegates owner/creator checks to the store.
  - Reverse-engineering route requires a non-empty authorization_reference, checks the user's reverse-engineering capability and target visibility, but does not resolve the reference against a server-side Owner approval record.
  - Quantum simulation route checks can_run_quantum_sim; physical hardware path checks global allow_quantum_hardware_connectors, per-user can_connect_quantum_hardware and provider credential configuration.
  - Connection Gateway route uses server-side evaluation; non-Owner external connections require global external integration policy and can_share_external.
- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3:
  - createDescendant sets owner_id from authenticated actor, checks sector visibility, allow_new_descendants and can_create_descendant. External sharing and commercialization flags are clamped by global Owner policies for non-Owners.
  - createDescendant copies client-supplied allow_reverse_engineering directly into descendant permissions, without applying require_owner_approval_for_re.
  - updateDescendantPolicy permits the Owner or the descendant creator to edit permissions. It clamps export, commercialization and external-sharing flags to global policy, but copies allow_reverse_engineering directly.
  - Reverse-engineering route uses targetDesc.permissions.allow_reverse_engineering as the relevant permission condition when require_owner_approval_for_re is true; no distinct Owner approval record is consulted.
  - updateUserGovernance has no internal actor.role === 'owner' check, although its only inspected API route is Owner-protected.
  - updateRecoinPolicy has no internal actor.role === 'owner' check, although its only inspected API route is Owner-protected. It also calls createPreOperationBackup but ignores the verification outcome (reopens RE-135).
  - transferRecoin enforces RECOIN access, frozen-wallet checks and earned-balance limits; non-Owners can only transfer to the canonical Treasury. Peer-to-peer transfers are explicitly blocked pending Verified Loved Ones relationship verification, recipient consent and Owner authorization.
  - submitLoveContribution automatically invokes awardVerifiedRecoin and marks value_item.owner_approved true when reward is positive; this revalidates earlier RE-063/064/065/125.
  - No dedicated loan, borrowing or lending method/state machine was found in the inspected store.
- Prior audits: RECOIN policy/wallet integrity, transfer/treasury reconciliation, LOVE/ULVEES approval/atomicity and API authorization boundary.

## 2. Positive controls verified

- Owner governance API routes enforce requireOwner.
- User governance and global policy patches are allowlisted at the route.
- Descendant owner_id is derived from the authenticated actor, not a client-supplied owner_id.
- Descendant creation checks sector visibility, global descendant policy and can_create_descendant.
- Non-Owner descendant export, commercialization and external sharing are clamped by global Owner policies.
- Connection Gateway applies server-side sector/descendant visibility, global external integration policy and per-user sharing permission.
- Quantum simulation and hardware execution have distinct per-user and global policy checks.
- RECOIN peer-to-peer transfers remain fail-closed; non-Owner transfer is restricted to canonical Treasury.
- No client-supplied role/owner flag was found overriding req.authUser in the inspected critical routes.

## 3. RE-196 — Descendant creator can satisfy the global Owner reverse-engineering approval gate

### Root cause and evidence

The global policy require_owner_approval_for_re is used by the reverse-engineering route. For owner_authorized_internal scope, the route treats targetDesc.permissions.allow_reverse_engineering === true as sufficient to satisfy the Owner approval condition.

However:
- createDescendant accepts client-supplied permissions.allow_reverse_engineering and copies it directly into the new descendant;
- updateDescendantPolicy permits the descendant creator to set allow_reverse_engineering directly;
- neither path requires actor.role === 'owner' for this field when require_owner_approval_for_re is true;
- authorization_reference is checked only for non-empty text and is not validated against an Owner-issued approval record.

Thus creator consent can be mistaken for Original Owner approval.

### Impact

A creator can enable reverse engineering on their descendant, then a different user with general reverse-engineering capability can submit an owner_authorized_internal request. The route can accept the descendant flag as the Owner approval signal even though no Owner approval was recorded. The caller can also provide an arbitrary authorization reference string. This undermines the global Owner-approval policy and authorization provenance.

### Solution

Separate creator consent from Owner approval:
1. Replace the single allow_reverse_engineering flag with distinct creator_consent and owner_approval records.
2. When require_owner_approval_for_re is true, require a server-verified approval record created only by an Owner-authorized route.
3. Bind approval to target descendant ID, immutable manifest/version hash, requester or allowed requester group, scope, purpose, expiry and revocation status.
4. Require authorization_reference to resolve to that record; reject arbitrary text.
5. Make the reverse-engineering route verify the record at request time and again before any resulting artifact is persisted.
6. Creator consent remains necessary where appropriate, but cannot substitute for Owner approval.
7. Record approver identity, timestamp, scope and decision in the audit trail.

### Alternative

While global Owner approval is required, make allow_reverse_engineering Owner-set only. If policy is later changed to permit creator-only authorization, expose that as a separate explicit policy mode with its own audit record.

### Dependencies/security/data implications

Requires a versioned approval record, approval lookup, expiry/revocation logic and UI changes. Do not alter existing descendant permissions or approval history without Owner approval. Preserve reverse-engineering cases, reference attestations and protected resources.

### Verification

Test:
- non-Owner create with allow_reverse_engineering=true while Owner approval required;
- creator policy update to true;
- arbitrary authorization_reference;
- valid Owner-issued approval;
- expired, revoked, wrong-descendant, wrong-version and wrong-scope approvals;
- requester lacks can_use_reverse_engineering;
- policy disabled/enabled transitions.

No reverse-engineering operation should proceed under Owner-required policy without a valid Owner approval record and the required creator consent.

**Approval:** authorization model and policy semantics require Owner review.  
**Exact next action:** design the Owner approval record and split creator consent from Owner authorization before changing code.

## 4. RE-197 — Owner-only store mutators rely on route guards without enforcing Owner identity internally

### Root cause and evidence

updateUserGovernance and updateRecoinPolicy accept an actor/owner parameter but do not verify its role inside the store method. The inspected public API routes are currently protected by requireOwner, so no direct unauthenticated route bypass was found. The store layer itself, however, is not independently enforcing the Owner boundary.

### Impact

A future route, internal worker, test harness or module that calls either public store method without the same route middleware could mutate user governance or RECOIN policy with a non-Owner actor. This is a defense-in-depth gap, not a demonstrated current external exploit.

### Solution

Add explicit method-level checks for current actor role and immutable canonical Owner identity where required. Prefer a narrow OwnerAuthority capability object created only after server-side authorization rather than accepting a structurally compatible user object. Apply the same pattern to all Owner-reserved store mutators.

### Alternative

Make Owner-only mutators private and expose them only through a single internal service that validates Owner authority. This requires refactoring all current callers and tests.

### Dependencies/security/data implications

Requires a complete Owner-mutator inventory and tests. Do not promote/demote users or change roles as part of the fix. Preserve the Original Owner identity and current permission state.

### Verification

Call the store methods directly with Love, Steward, restricted, suspended and forged Owner-shaped objects. All non-Owner/canonical-identity failures must be rejected before any mutation, audit write or backup attempt. Confirm Owner route still succeeds under an explicitly authorized test fixture.

**Approval:** store authorization refactor requires Owner review.  
**Exact next action:** inventory every Owner-only store mutator and add a uniform method-level guard proposal.

## 5. RE-198 — RECOIN lending/borrowing and Verified Loved Ones loan state machine are not implemented

### Root cause and evidence

The inspected server/store routes and state methods include RECOIN wallet transfer, contribution, valuation and exchange functions, but no dedicated loan request, lender offer, borrower acceptance, loan agreement, repayment schedule, repayment transaction, default handling or lending/borrowing API/state type was found. The only peer-to-peer transfer path is explicitly blocked until relationship verification, recipient consent and Owner authorization are recorded.

### Impact

The agreed RECOIN lending/borrowing capability is not currently available. Enabling peer-to-peer transfer as a workaround would bypass the missing verification, consent, Owner approval, repayment and accounting controls.

### Solution

Design a separate fail-closed loan state machine:
1. Verify both parties and relationship through the privacy-preserving Verified Loved Ones process.
2. Verify eligibility/limits and current identity tier.
3. Create a loan request with amount, purpose, schedule and terms; no balance movement yet.
4. Record lender offer and explicit borrower acceptance as separate consent events.
5. Require Owner authorization and reserve/liquidity checks before funding.
6. Create immutable double-entry ledger postings and a durable loan agreement atomically.
7. Use idempotent repayment references, scheduled due-state, arrears/default workflows, dispute handling and closure.
8. Reconcile offline requests only after server-side validation; no offline client can declare a loan funded or settled.
9. Provide internal validation and optional external validation before the capability is activated.

### Alternative

Keep all user-to-user lending and borrowing disabled and continue allowing only currently supported Treasury transfers until the full verified workflow is approved and tested.

### Dependencies/security/data implications

Depends on verified identity tiers, relationship verification, explicit consent, Owner approval, liquidity/reserve governance, atomic double-entry ledger, immutable history, idempotency, anti-fraud and dispute workflows. No credit, debt or financial commitment should be created by the prototype.

### Verification

Use synthetic accounts only. Test each state transition, dual consent, Owner approval, limit breaches, relationship revocation, replay, offline duplicates, concurrent funding, repayment idempotency, default, cancellation and rollback. Prove no wallet balance changes before all required approvals and atomic ledger commit.

**Approval:** feature architecture, implementation and any financial operation require explicit Owner approval.  
**Exact next action:** prepare a design-only state machine and threat model; do not add routes or mutate RECOIN.

## 6. Revalidated RECOIN contribution approval finding

RE-063/064/065/125 remain open: submitLoveContribution automatically issues a heuristic base reward and sets owner_approved true when a positive reward is returned. A positive automatic award is not independent Owner approval or external validation. The contribution, value registry item, ULVEES record, reward ledger and audit event are not demonstrated to commit as one atomic transaction. The previously documented remediation path remains required; no reward was issued in this cycle.

## 7. Additional approval-boundary observations

- External sharing and commercialization per-descendant flags are clamped by global Owner policies for non-Owners; Connection Gateway also checks global external integration and per-user sharing permission.
- Quantum hardware requires global hardware policy, per-user capability and configured provider credential; no hardware was enabled or invoked.
- updateRecoinPolicy's pre-operation backup call still ignores whether the backup is independently verified; reopens RE-135.
- transferRecoin blocks peer-to-peer transfers and permits non-Owners only to send to canonical Treasury. It is not a substitute for lending/borrowing.
- updateUserGovernance and updateRecoinPolicy routes currently enforce requireOwner; the store-layer gap is defense-in-depth, not evidence that those routes were bypassed.

## 8. Cycle acceptance and preservation

Read-only route/store inspection. No user permissions, roles, Owner policies, descendants, reverse-engineering cases, quantum hardware, RECOIN wallets, rewards, transfers, loans, database, backup, canonical roots or protected descendants were changed. No tests run.

RE-196–198 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Existing RE-063/064/065/125/135 remain open and are not marked resolved.

**Next cycle:** Cycle 118 — inspect Owner policy update paths and pre-operation backup gating across every privileged mutation; verify no Owner policy or governance change can proceed when its required recovery checkpoint is absent or unverified. No policy change or backup operation.
