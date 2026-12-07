# Descendant Authorization, Lineage, Ownership and Policy-Refresh Audit

**Cycle:** 196  
**Scope:** parent/child derivation authorization, Owner-imposed descendant policy enforcement, ownership-transfer capability, and export/reverse-engineering gates.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source/test inspection.  
**Method:** inspected `server/store.ts`, `server.ts`, `src/types/recursiveEarth.ts`, `tests/descendantAccessPolicy.test.ts`, `tests/roleCapabilityAccess.test.ts`, and `game-sector-authorization.test.ts`. No descendant was created/evolved, no permission/ownership changed, no export or reverse-engineering operation was invoked, and no database/production state was accessed.

## Positive controls confirmed

- Sector-scoped descendants are filtered through current sector visibility, including archived, owner-only, allowlist, and missing-sector cases.
- Direct-ID launch and export recheck descendant visibility; bridge calls check visibility of both endpoints.
- Restricted/suspended users cannot evolve or edit descendant policies; the role-capability test verifies this.
- Non-Owner export is gated by visibility, owner-only policy, descendant export lock/permission, global protected-export policy, and per-user capability.
- Reverse-engineering route checks target visibility, self-owned scope, target permission and the owner-approval policy for the owner-authorized-internal scope.
- Malformed truthy permission values are normalized to strict booleans in create/policy mutation paths.

## Finding RE-310 — a creator can relax an Owner-imposed descendant access/export restriction

**Root cause/evidence:** `server/store.ts:updateDescendantPolicy()` authorizes either the Original Owner or `desc.owner_id === actor.id`. For a creator, the method still accepts a new `access_policy`, updates the descendant's permissions, and accepts `export_locked`. There is no separate Owner-lock/provenance field or check distinguishing an Owner-imposed restriction from a creator-selected setting. If global protected exports are enabled, a creator can set `permissions.allow_export=true` and `export_locked=false`; the method permits this after its global-policy clamp. A creator can also change `access_policy: 'owner_only'` to `'authorized_loves'`, which makes the descendant visible to all ordinary Love/Steward users under `listDescendantsForUser()`. The HTTP route uses `requireAuth` and relies on this store-level decision; it does not require Owner step-up for relaxing a restriction.

**Impact:** a creator may reverse a stricter policy set by the Original Owner and widen visibility or export rights. This conflicts with the Owner-authority requirement unless all creator changes are intentionally delegated and revocable by Owner policy. No policy was changed; the behavior is statically established from the method.

**Preferred solution:** represent Owner-imposed constraints separately from creator-editable preferences (for example, a server-controlled policy-lock/maximum-permission envelope with provenance and revision). Effective permissions must be the intersection of creator request, Owner-imposed ceiling/lock, global policy, user capability and current sector/descendant visibility. Only the Original Owner may relax or remove an Owner lock. A creator may tighten policy but cannot broaden beyond the Owner envelope. Apply the same effective-policy resolver to launch, export, bridge and reverse-engineering endpoints.

**Alternative:** until the policy model is extended, deny non-Owner changes that relax access policy, export lock, reverse-engineering, commercialization or external-sharing restrictions; permit creator-only tightening changes. This is a conservative temporary containment path.

**Dependencies/resources:** Owner approval for policy semantics and schema/source changes; migration-safe default for existing descendants (fail closed where Owner-lock provenance is unknown); centralized effective-policy resolver; Owner audit trail; tests across all affected endpoints.

**Security/data implications:** preserve existing Owner restrictions and historical policy state. Do not automatically loosen any existing descendant. No external sharing, commercialization, export or permissions were enabled.

**Verification criteria:** create an isolated descendant; have Owner impose owner-only and export locks; attempt creator relaxation through API and direct store calls; assert denial and unchanged state/seal; assert Owner can intentionally relax with audit evidence; test global policy off/on, sector-scoped access, restricted roles, bridge and reverse-engineering; restart and verify effective policy remains unchanged.

**Status:** inspected; Owner-lock bypass confirmed statically; preferred/alternative remedies designed; no code/runtime test; not independently verified; Owner approval required.

## Finding RE-311 — descendant derivation does not re-check parent visibility before forking

**Root cause/evidence:** `server/store.ts:createDescendant()` resolves `parent_descendant_id` with `getDescendantById()`. For a non-Owner actor who is not the parent owner, it rejects `owner_only` parents or parents with `allow_fork !== true`, but does not require the parent to appear in `listDescendantsForUser(actor)`. A parent can therefore be hidden from an actor by a sector-scoped policy, an archived/owner-only/missing sector, or an allowlist, yet the actor can derive a child if the raw parent record has `allow_fork=true`. The new child receives the parent's lineage path and parent ID. The inspected access-policy tests cover direct-ID listing/launch/export/bridge and sector visibility, but do not test child creation from an invisible parent.

**Impact:** a user may derive a descendant from a parent they cannot currently see, bypassing the intended visibility boundary and learning parent identity/lineage metadata through the new child. This can undermine sector isolation and Owner-controlled lineage.

**Preferred solution:** for every non-Owner fork, require current parent visibility and an explicit effective fork grant before reading or copying parent metadata. Resolve authorization through one shared server-side helper; do not rely solely on raw ID lookup or the parent's boolean flag. Return a generic denial that does not reveal whether a hidden parent exists.

**Alternative:** disable non-Owner forks from all sector-scoped or otherwise non-public parents until a complete parent authorization resolver is implemented; keep Owner-authorized forks available.

**Dependencies/resources:** Owner approval for tightening existing fork semantics if current delegation rules differ; shared access-policy resolver from RE-310; tests for allowlist exclusion, archived/owner-only/missing sector, hidden parent, visible parent with fork disabled/enabled, parent owner and Original Owner paths.

**Security/data implications:** do not mutate parent/child records or lineage. Do not expose hidden parent names, IDs, path segments or metadata in errors. Preserve valid existing lineage.

**Verification criteria:** isolated fixtures prove an invisible sector-scoped parent cannot be forked even when `allow_fork=true`; a visible and explicitly fork-enabled parent can be forked; a visible parent with fork disabled is denied; Owner path remains governed by Owner authority; denial produces no child, UCRE record, wallet, sync write or audit success event.

**Status:** inspected; missing visibility check confirmed statically; preferred/alternative remedies designed; no child creation or runtime test; not independently verified; Owner approval required before behavior changes.

## Capability gap — no descendant ownership-transfer workflow found

The inspected descendant type stores `owner_id` and `owner_name`, and creation assigns ownership to the authenticated creator. The inspected `server/store.ts` and `server.ts` contain no descendant ownership-transfer method or route. This is recorded as a capability gap, not as an authorization bypass: absence of a transfer path currently prevents an ad-hoc transfer through these inspected APIs.

**Solution if ownership transfer is an agreed requirement:** design an Owner-only, explicit-consent transfer transaction with current-owner and recipient verification, policy/lineage review, RECOIN wallet and UCRE attribution rules, revocation of old-owner mutation capabilities, versioned audit provenance, descendant seal refresh, and rollback-safe persistence. No transfer should occur by changing `owner_id` directly. Define whether the former owner retains read access, lineage attribution, or no access before implementation.

**Dependencies/approval:** Owner must approve the feature semantics and data/economic effects before any code or records change.

**Verification criteria:** test consent withdrawal, unauthorized caller, suspended/restricted recipient, descendants with children, protected exports, pending RECOIN obligations, offline queues, seal verification, and restart recovery. Ensure all historical creator/release attribution remains immutable.

**Status:** inspected; no transfer API found in inspected source; design path documented; not implemented; Owner decision required only if the capability is desired.

## Existing test coverage and limitations

- `tests/descendantAccessPolicy.test.ts` covers sector visibility, direct-ID launch/export/bridge checks and creation in a visible sector, but not forking from a hidden parent or Owner-imposed lock preservation.
- `tests/roleCapabilityAccess.test.ts` covers restricted creator mutation denial and strict boolean normalization, but not a creator attempting to relax an Owner-set access/export restriction.
- `server.ts` routes for descendant policy, export, launch and reverse engineering were inspected; no route or store method for descendant ownership transfer was found.
- No local test command was run: this audit used read-only GitHub access; test source was inspected, not executed.

## Remediation register and acceptance

- **RE-310:** creator can relax restrictions without a distinct Owner-lock envelope; preferred effective-policy/Owner-lock design and conservative deny-relaxation alternative documented; Owner approval required.
- **RE-311:** non-Owner fork path does not re-check parent visibility; shared authorization helper and conservative fork restriction alternative documented; Owner approval required before behavior changes.
- **Ownership-transfer gap:** no transfer workflow found; explicit Owner-approved consent, provenance, lineage, seal and RECOIN design required before adding capability.
- RE-306/307 lineage-seal gaps and existing RE-300/304/305 offline replay findings remain open/relevant; not duplicated or counted as new findings here.
- No descendant, identity, permission, lineage, export, reverse-engineering, RECOIN, database, Supabase or production state was changed.
- **Next task:** Cycle 197 — read-only audit of descendant policy mutation atomicity, seal refresh and persistence ordering, including whether audit writes and descendant state can partially commit or be persisted redundantly. Do not edit policies or inject persistence failures.

**Meaningful-cycle result:** two distinct static authorization findings plus one verified capability gap, each with a credible resolution path and measurable verification criteria.

**Cycle acceptance:** accepted as a read-only audit deliverable. No issue is represented as fixed; no runtime test or independent verification is claimed.


> **Cycle 196 reconciliation:** this is a preliminary/supplementary Cycle 196 report. Its RE-310 Owner-lock and RE-311 parent-visibility findings are consolidated in the canonical `docs/DESCENDANT_AUTHORIZATION_AND_UCRE_CONSISTENCY_AUDIT.md` as RE-310 and RE-311. It is not a second numbered cycle and does not add to the accepted tally.
