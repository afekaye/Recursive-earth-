# Owner Project Progress dashboard PR #127 reconciliation (Agent 1)

Status: read-only review and reconciliation plan. PR #127 has not been rebased, retargeted, edited, merged, or closed by this review.

## 1. Live PR and branch comparison

Repository: `afekaye/Recursive-earth-`

PR #127:
- Title: `feat: add Owner Project Progress & Completion dashboard`
- State: OPEN / DRAFT / UNMERGED
- Branch: `feature/owner-project-progress-dashboard-2026-12-10`
- PR head: `6e8b1b2b2629032c576c277fea4d83c2d1f58dbf`
- PR base at creation: `b26e12c1ec15377759ac540bac60be9c15c77473`

Current main reviewed:
- `334de7caccfa906218dd23c9cd58f4ea2849d126`

GitHub compare result:
- 7 commits ahead, 75 commits behind.
- Merge base remains `b26e12c1ec15377759ac540bac60be9c15c77473`.
- Compare status is `diverged`, not a clean fast-forward.

Changed paths in PR #127 (four files):
1. `src/components/desktop/DesktopEnvironment.tsx`
2. `src/components/desktop/ProjectProgressView.tsx`
3. `src/lib/desktopRegistry.ts`
4. `tests/desktopRegistryAccess.test.ts`

## 2. Reconciliation risks identified

- The dashboard component is a hard-coded evidence snapshot dated 10 December 2026, not a live data service. It contains historical main SHA `b26e12c1...`, old PR/CI counts and old Supabase evidence. These values must not be presented as current.
- The dashboard explicitly distinguishes canonical 162/500 cycle acceptance from an overall project-completion percentage. Preserve this distinction; do not silently increase accepted cycles.
- Its workstream text and blockers are historical. They require source-by-source revalidation before refresh.
- The old PR base is 75 commits behind current main. Do not force-push a blind rebase, merge the stale branch, or assume its four-file patch is conflict-free.
- Current main's desktop registry and render dispatch must be inspected at the target commit. Preserve existing owner-only registry filtering and the server-side authentication boundary; client render checks are not authorization.
- The new component's evidence links, status labels, PR states, dates, build identifiers and Supabase facts need fresh validation and explicit source timestamps.
- Any new live evidence API would require a separate read-only design, server-side `requireAuth` + `requireOwner`, rate limiting, provenance/freshness metadata and no secrets. It is not part of the current dashboard transplant.

## 3. Safe reconciliation procedure

1. Keep PR #127 open and draft as historical source evidence.
2. Create a new reconciliation branch from the exact current main commit after confirming the branch head has not changed.
3. Transplant only the four reviewed paths; do not import unrelated commits from the stale branch.
4. Reconcile the current desktop registry and render dispatch manually, preserving owner-only app metadata and the existing component conventions.
5. Update the dashboard to show:
   - current main commit and source observation timestamp;
   - canonical cycle count and last accepted numbered cycle from the current ledger evidence;
   - PR states and exact-head CI only after live retrieval;
   - stale/unknown labels whenever a source cannot be verified;
   - provisional overall development percentage only when its audit basis is available.
6. Keep it a timestamped evidence snapshot unless a separate read-only ingestion API is approved and implemented.
7. Add tests for Owner visibility, non-Owner absence, direct render guard, stale evidence labels, missing-source handling and no false live/continuous claims.
8. Run full tests, TypeScript validation and production build on the exact new branch head.
9. Open a replacement draft PR referencing #127 and documenting the exact transplant and evidence refresh. Do not close #127 until the replacement has been independently reviewed and accepted by the Owner.

## 4. Acceptance gates

- No stale historical values are labelled current.
- No unverified cycle, CI, PR, database or deployment status is claimed.
- Non-Owner users cannot discover or render the Owner dashboard through supported UI paths; server authorization remains authoritative for any future data endpoint.
- Dashboard is read-only and has no production, database, Supabase, permission, RECOIN or protected-data mutation.
- Source timestamps and provenance are visible.
- Exact-head tests/build pass and independent review is recorded.

## 5. Current decision

- PR #127 remains OPEN / DRAFT / UNMERGED.
- Its branch is 7 ahead / 75 behind current main and is divergent.
- No rebase, force push, merge, close, file transplant or main-branch mutation has occurred.
- This document records the safe next procedure; it does not claim the dashboard is reconciled or current.


## 6. Fresh source reconciliation (2026-12-16)

The following exact source observations were made after the original review:

### Current main
- `src/lib/desktopRegistry.ts` at blob `96c8d2988bbbd172346201cd196d5b638fa1c388` contains the existing `app:sector_catalogue` entry. Its keywords include medical, hospital, pharmaceutical, organic medicine and business intelligence. This is a discovery-catalogue entry, not evidence that every named domain has a completed operational application.
- `src/components/desktop/DesktopEnvironment.tsx` at blob `f499883ee8755c40cd608a318b80f74680ae262a` imports and renders `SectorDiscoveryCatalogueView`, but contains no `ProjectProgressView`, `project_progress` app ID, or project-progress render branch.
- Fetching `src/components/desktop/ProjectProgressView.tsx` from current main returned 404: the dashboard component from PR #127 is not present at that path on main.
- Therefore, PR #127 is not already integrated in current main. The existing sector catalogue must be preserved during any future transplant.

### PR #127 source
- PR branch `feature/owner-project-progress-dashboard-2026-12-10` still has head `6e8b1b2b2629032c576c277fea4d83c2d1f58dbf`.
- Its `ProjectProgressView.tsx` blob is `2ae06b008720ed80710c016288aa51d233c29c65`. It is a static evidence snapshot dated 10 Dec 2026, with hard-coded cycle, PR, CI, Supabase, main-commit and workstream values. Those values must be refreshed or explicitly labelled historical before reuse.
- Its `desktopRegistry.ts` adds `app:project_progress` as category `owner` with `ownerOnly: true`.
- Its `DesktopEnvironment.tsx` adds a direct render condition requiring `user.role === 'owner'` before rendering `ProjectProgressView`. Preserve both registry filtering and this render guard, while retaining server-side authorization for any future data endpoint.
- The PR remains OPEN / DRAFT / UNMERGED and its compare to current main remains divergent: 7 ahead / 75 behind, merge base `b26e12c1ec15377759ac540bac60be9c15c77473`.

### Decision
- Do not transplant or merge the stale branch directly.
- A replacement must be built from a new branch at exact current main, transplanting only the four reviewed files after checking their current versions and resolving the current render/registry integration deliberately.
- The first replacement should remain a static, timestamped, read-only evidence view. Live ingestion requires a separately approved read-only API and must not be smuggled into this UI transplant.
- No dashboard source file, PR #127 branch, main branch, or deployment was modified by this review.


## 7. Replacement draft PR created from current main (2026-12-16)

A separate replacement proposal was created without rebasing, closing, or modifying PR #127:

- New branch: `agent1/dashboard-reconcile-2026-12-16`
- Exact branch base: `334de7caccfa906218dd23c9cd58f4ea2849d126`
- Replacement PR: #231 — OPEN / DRAFT / UNMERGED
- Head: `bf889a32af6268f6f057b767bf22568327568350`
- Compare: 4 ahead / 0 behind; exactly the four reviewed dashboard paths.

The replacement contains a deliberately smaller static snapshot than PR #127. It:
- labels the view as a timestamped, read-only evidence snapshot;
- distinguishes 162/500 accepted cycles (32.4%) from the 45% provisional overall development estimate;
- identifies last accepted numbered cycle 219;
- labels PR #230 and PR #127 as draft/unmerged with links to the live PR records;
- lists unresolved security, adapter, worker and platform gates;
- does not claim live GitHub/Supabase polling or use unverified cloud state.

Owner-only protection is applied twice: `ownerOnly: true` in the desktop registry and an explicit `user.role === 'owner'` render condition. A registry test asserts hidden access for Love, Restricted and Suspended roles and visible access for Owner. The current Sector Discovery Catalogue path remains in place.

Exact-head CI on the refreshed PR #231 head `bf889a32af6268f6f057b767bf22568327568350` passed:
- Workflow `49896127157`: four jobs succeeded (canonical app/server TypeScript, server/test TypeScript, persistence/authorization tests, production build).
- Workflow `49896127135`: typecheck/build succeeded.
- Five jobs succeeded in total.

Visual/browser QA and independent Owner review remain outstanding. PR #231 remains draft and must not be merged or deployed without those gates. PR #127 remains OPEN / DRAFT / UNMERGED and unchanged.
