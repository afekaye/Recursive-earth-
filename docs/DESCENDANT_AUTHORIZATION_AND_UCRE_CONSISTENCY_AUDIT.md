# Descendant Authorization, Parent Lineage and Registry Consistency Audit

**Classification:** supplemental read-only audit; not a numbered progress cycle  
**Scope:** parent/child lineage authorization, ownership changes, descendant policy updates, export/reverse-engineering gates and synchronization with UCRE records.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473; read-only source review.  
**Method:** inspected createDescendant(), listDescendantsForUser(), updateDescendantPolicy(), evolveDescendantVersion(), export/launch/bridge gates, reverse-engineering route and UCRE record updates. No descendant, policy, ownership, export or reverse-engineering action was executed.

## Positive controls confirmed

- Descendant listing applies owner-only and sector-scoped visibility.
- Export checks direct-ID visibility, owner-only policy, per-descendant allow_export, export lock, global protected-export policy and actor permission.
- Reverse-engineering route checks target visibility, creator/ownership scope, per-descendant allow_reverse_engineering and actor clearance.
- Ownership transfer method/route was not found; current code sets owner_id at creation and does not expose a transfer operation. No unauthorized ownership transfer path was identified.
- Policy changes are limited to the descendant creator or Original Owner.
- These controls do not cover the parent visibility check during fork creation or all global reverse-engineering approval conditions.

## Finding SUPP-DESC-01 — a creator can relax an Original Owner-imposed descendant access/export restriction

**Root cause/evidence:** `updateDescendantPolicy()` authorizes either the Original Owner or the descendant creator. It accepts creator changes to `access_policy`, permissions and `export_locked` without a distinct server-controlled Owner-lock/provenance envelope. If global protected exports are enabled, a creator can set `allow_export=true` and `export_locked=false`; a creator can also change `owner_only` to `authorized_loves`, broadening visibility. No method-level Owner step-up or immutable Owner ceiling is applied to these relaxations.

**Impact:** a creator may reverse a stricter restriction previously imposed by the Original Owner, broadening visibility or export rights. This conflicts with the Owner-authority requirement unless the Owner explicitly delegates that relaxation. No policy was changed.

**Preferred solution:** store Owner-imposed constraints separately from creator preferences, with provenance and revision. Compute effective permissions as the intersection of creator request, Owner maximum-permission/lock envelope, global policy, user capability and current sector/descendant visibility. Only the Original Owner may relax or remove an Owner lock. Reuse one effective-policy resolver for launch, export, bridge and reverse-engineering.

**Alternative:** until the model exists, deny all non-Owner changes that relax access policy, export lock, reverse-engineering, commercialization or external-sharing restrictions; permit creator-only tightening.

**Dependencies/resources:** Owner approval; migration-safe default for unknown Owner-lock provenance; centralized resolver; audit trail; cross-endpoint tests.

**Security/data implications:** preserve current Owner restrictions and historical policy state. Do not automatically loosen existing descendants. No export, sharing or permission was enabled.

**Verification criteria:** in an isolated fixture, Owner imposes owner-only and export locks; creator attempts relaxation through API and direct store calls and is denied with unchanged state/seal; Owner can intentionally relax with an audit record; test global policy on/off, sector visibility, bridge, launch, export and reverse-engineering.

**Approval/status:** Owner approval required. Inspected; Owner-lock bypass confirmed statically; preferred and conservative alternatives designed; no runtime test or source/data change; not independently verified.

## Finding SUPP-DESC-02 — non-Owner can fork a hidden sector-scoped parent when allow_fork is true

**Root cause:** createDescendant() retrieves the parent by raw ID using getDescendantById(). For a non-Owner who does not own the parent, it checks only whether the parent is owner_only or permissions.allow_fork is not true. It does not require the parent to be present in listDescendantsForUser(actor) or verify visibility of the parent's sector. The new descendant's lineage_path copies the parent's full path and generation.

**Impact/evidence:** a user with permission to create in their own visible sector can submit the ID of a sector_scoped parent in a sector they cannot see. If that hidden parent has allow_fork=true, the server allows the fork and copies parent lineage information. This bypasses the existing sector-scoped visibility boundary and may disclose protected lineage metadata. No fork was attempted.

**Preferred solution:** before checking allow_fork, require the parent to be visible to the actor through listDescendantsForUser(actor); then separately verify explicit fork permission and any Owner exception. For non-Owner actors, fail closed if the parent sector is missing, owner-only, archived or not visible. Do not reveal whether an inaccessible parent ID exists.

**Alternative:** require an explicit Owner-issued, parent-specific fork grant bound to actor ID, parent ID, allowed child sector and expiry. This can support controlled cross-sector derivation without exposing the parent to general listing.

**Dependencies/resources:** Owner-approved fork policy; RE-300 actor binding for offline mutations; RE-306/307 persistent lineage seal and full digest; audit event for fork authorization.

**Security/data implications:** preserve existing parent/child records and access policies. Do not retroactively change existing descendants without an Owner-reviewed impact report. No new fork or lineage data was created.

**Verification criteria:** synthetic non-Owner with visible target sector but hidden sector-scoped parent is denied even if parent allows fork; visible parent with explicit fork permission succeeds; hidden parent existence is not disclosed; Owner-approved grant is scoped and expires; parent lineage remains verifiable; independent authorization tests cover all access policies.

**Approval/status:** authorization change requires Owner approval. Inspected; parent visibility check omission confirmed statically; preferred/alternative solutions designed; no runtime test or source/data change; not independently verified.

## Finding SUPP-DESC-03 — global Owner-approval requirement for reverse engineering can be bypassed when the target allows reverse engineering

**Root cause:** the reverse-engineering route calculates ownerApprovalPermissionMissing as true only when require_owner_approval_for_re is enabled, the scope is owner_authorized_internal, and the target descendant's allow_reverse_engineering flag is not true. If the target flag is true, this condition is false even when the requester is not the Original Owner. The route can then complete the analysis with owner_verified false.

**Impact/evidence:** when the global policy says Owner approval is required, a non-Owner who can see a descendant and whose target has allow_reverse_engineering=true can submit an owner_authorized_internal request without a separate Owner approval record. The per-descendant permission is treated as a substitute for global Owner approval, although the global policy explicitly requires the latter. No analysis was run.

**Preferred solution:** model target-owner consent and Original Owner approval as separate required records. If require_owner_approval_for_re is true, verify an explicit Owner approval record bound to the case, target descendant, actor, scope and evidence reference, regardless of the descendant's permission flag. The target flag is necessary consent, not a substitute for Owner approval.

**Alternative:** disable non-Owner owner_authorized_internal analysis entirely while the global Owner-approval workflow is incomplete; retain self-owned analysis only where explicitly permitted.

**Dependencies/resources:** Owner-approved reverse-engineering authorization workflow; signed approval record; RE-306/307 manifest integrity; SUPP-DESC-04 authorization-reference attestation.

**Security/data implications:** preserve existing anti-IP extraction controls, target visibility and actor clearance. Do not run or authorize reverse engineering as part of this audit.

**Verification criteria:** with global Owner approval required, non-Owner request is blocked even when target flag is true unless a valid Owner approval record exists; target-owner consent alone is insufficient; approval for another target/actor/case cannot be replayed; Owner requests follow explicit policy; audit records approver identity and scope; independent negative/positive tests pass.

**Approval/status:** reverse-engineering policy and approval workflow require Owner approval. Inspected; conditional logic bypass confirmed statically; preferred/disable alternatives designed; no analysis/runtime test or source change; not independently verified.

## Finding SUPP-DESC-04 — reverse-engineering authorization references are accepted as unverified text

**Root cause:** the route requires a non-empty authorization_reference string for scopes including licensed_partner, open_source_audited and owner_authorized_internal. It stores that string in the completed case but does not validate a license, source URL, partner agreement, open-source license, signature, Owner approval record or other evidence against an authoritative registry. The route can set case status to completed after analysis based on the supplied text.

**Impact/evidence:** a caller can provide arbitrary text as an authorization reference and have it recorded alongside a completed reverse-engineering case. The string is a claim, not verified authorization evidence. This weakens the authorized reverse-engineering boundary and creates misleading compliance/audit records. No reference or case was submitted.

**Preferred solution:** define scope-specific evidence requirements and verify them server-side. Licensed-partner scope must resolve to a valid, in-force agreement and permitted target/scope; open-source scope must resolve to a repository/revision and license compatibility record; Owner-authorized internal scope must reference a signed Owner approval. Store evidence hashes, source, validity period, permitted operations and revocation status. Cases remain pending_authorization until validation succeeds.

**Alternative:** restrict non-Owner requests to self-owned targets until evidence validators and an Owner approval registry are implemented.

**Dependencies/resources:** authorization evidence registry; license/partner verification; Owner approval record; expiry/revocation checks; privacy-safe audit metadata.

**Security/data implications:** do not treat user-entered text as legal authorization or external validation. Preserve existing case records and mark unverified references as claims only through an approved correction process. No external access or reverse engineering is authorized.

**Verification criteria:** arbitrary text, expired license, wrong target, wrong scope, revoked agreement and invalid Owner approval are rejected; valid evidence is bound to exact target/revision/actor; revoked evidence blocks subsequent work; case status remains pending until verification; independent reviewer reproduces decision from evidence.

**Approval/status:** evidence schema and external validation require Owner approval. Inspected; reference string is not validated in the route; preferred/alternative solutions designed; no case/runtime operation; not independently verified.

## Finding RE-314 — descendant evolution/policy changes leave the linked UCRE record and some revision metadata stale

**Root cause:** evolveDescendantVersion() updates the descendant's version/history and sync_revisions.descendants, but does not update the linked UCRE record's version, provenance_hash, updated_at or lifecycle evidence. updateDescendantPolicy() changes access policy, permissions, export lock and protected resources, but does not update UCRE permissions_summary/timestamp and does not increment sync_revisions.descendants. The UCRE record is created with a version and permissions summary only at descendant creation.

**Impact/evidence:** after evolution, the descendant can be at a newer version while its UCRE creation record still reports the original version/provenance hash. After policy changes, the registry summary can disagree with the actual server-enforced policy. Policy changes also do not advance the descendant sync revision, so clients relying on that revision may not detect a policy update. This weakens lineage and registry consistency. No record was changed.

**Preferred solution:** treat descendant and linked UCRE updates as one staged transaction. On evolution, append a UCRE version/provenance event tied to the descendant manifest hash; on policy change, update the registry summary and increment the descendant revision. Keep historical UCRE entries append-only; do not overwrite the prior version/permission evidence. Persist both records and the audit event atomically.

**Alternative:** keep UCRE as immutable creation-time DNA only, but make the UI and API explicitly label it as a creation snapshot and provide a separate append-only descendant lifecycle/policy history that is authoritative for current state. Do not present the original UCRE fields as current.

**Dependencies/resources:** Owner-approved UCRE semantics; RE-306/307 persistent full-manifest seals; RE-309 transaction boundary; sync revision contract; migration and reconciliation tests.

**Security/data implications:** preserve original UCRE records and provenance hashes. Do not fabricate historical versions or silently rewrite registry metadata. No state, UCRE or revision was modified.

**Verification criteria:** evolve descendant and confirm UCRE history records the new version and exact manifest hash; policy update creates append-only policy event and increments revision; failure of either record write rolls back both; stale clients receive conflict; historical creation snapshot remains intact; independent reconciliation proves descendant/UCRE lineage consistency.

**Approval/status:** UCRE lifecycle/revision contract requires Owner approval. Inspected; stale linked metadata and missing policy revision increment confirmed statically; preferred/immutable-snapshot alternatives designed; no runtime/source/state change; not independently verified.

## Ownership-transfer capability gap

No descendant ownership-transfer method or route was found. This is a capability gap, not an active bypass. Any future transfer requires Owner-approved current-owner/recipient consent, immutable historical attribution, lineage/seal refresh, UCRE/RECOIN attribution, old-owner capability revocation and rollback-safe persistence. No transfer was implemented.

## Remediation register and cycle acceptance

- SUPP-DESC-01: inspected; creator can relax Owner-imposed restrictions without a distinct Owner-lock envelope; effective-policy/Owner-lock design and conservative deny-relaxation alternative documented; Owner approval required.
- SUPP-DESC-02: inspected; parent visibility omitted from fork authorization; visible-parent check and Owner grant alternative designed; Owner approval required.
- SUPP-DESC-03: inspected; global Owner-approval requirement can be bypassed when target flag is true; separate signed Owner approval designed; Owner approval required.
- SUPP-DESC-04: inspected; authorization reference is accepted as text without validation; scope-specific evidence registry designed; Owner approval required.
- RE-314: inspected; UCRE metadata and policy revision are not synchronized with descendant evolution/policy changes; atomic append-only lifecycle solution designed; Owner approval required.
- Export gate is a positive control; reverse-engineering target permission is checked but global approval/reference evidence gaps remain.
- No descendant ownership, policy, fork, export, reverse-engineering, UCRE, source/state/database/Supabase or production operation occurred; no runtime tests were run.
- **Canonical next action:** Cycle 201, following the verified Cycle 200 checkpoint. This supplemental audit does not alter the cycle sequence.
- **Cycle tally effect:** none; supplemental audit only.
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** four distinct descendant authorization/registry weaknesses have root causes, evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Existing export and visibility controls are recorded as positive controls.
