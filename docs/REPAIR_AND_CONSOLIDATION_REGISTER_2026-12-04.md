# Recursive Earth — Repair and Consolidation Register
**Date:** 2026-12-04  
**Base:** `main` at `c80c3ffd1fe404c41fef30a72db096eb0d8158fb`  
**Purpose:** Consolidate verified source-recovery, desktop integration, offline continuity, persistence/restore, governance and validation findings. This document is an engineering control record, not an implementation claim.

## 1. Authority and preservation controls
- The Owner retains final authority. AI agents, external validators, providers and delegated operators are second operators only, within explicit delegated scope.
- Research, tests and external standards provide evidence; they do not grant execution authority.
- No autonomous code deployment, permission changes, destructive operations, financial actions, sharing or production changes.
- Preserve the existing project, identities, data, versions, audit records and lineage.
- Protected canonical root: `a4252bc8-47ab-423b-b391-bd22c7c06c1c`.
- Protected historical roots: `85d5804d-64d8-456a-af45-faf925095bcf` and `719a93a6-6468-4847-a143-68086c88169c`.
- Do not modify `re_descendants`, Supabase schema/data/policies, production secrets or deployment as part of this work.
- All repairs must be isolated, minimal, reviewable, backed up and tested before any merge.

## 2. Current source recovery inventory

| Item | Evidence | Status |
|---|---|---|
| `DesktopEnvironment.tsx` | Full 1,771-line source in the Library; imports missing desktop modules | Recovered, not integrated |
| `AtomicEarthView.tsx` | Full source in Library | Recovered, not integrated |
| `DualEcosystemApps.tsx` | Full source in Library | Recovered, not integrated |
| `clientIntegrityGuard.ts` | Library copy and root-level copy on main | Recovered; import path and API contract unresolved |
| `EcosystemHubApps.tsx` | Not found in inspected branches or Library inventory | Unavailable |
| `SystemApps.tsx` | Not found in inspected branches or Library inventory | Unavailable |
| Recursive Earth core image | Present on main | Available |
| Quantum cryostat image | Present on main | Available |
| AFEKAYE emblem image | Present on main | Available |

The three historical ZIP archives inspected are static/prototype artifacts and do not contain the missing TypeScript desktop modules. They must not be substituted for the current application.

## 3. Confirmed integration blockers
1. `src/App.tsx` imports `./components/desktop/DesktopEnvironment`, but that module is absent from main.
2. The recovered DesktopEnvironment imports `../../lib/clientIntegrityGuard`, resolving to `src/lib/clientIntegrityGuard.ts`; that path is absent. The root-level guard copy is not a drop-in replacement because its relative API import resolves differently.
3. DesktopEnvironment also depends on Atomic Earth, Dual Ecosystem apps, Ecosystem Hub apps and System Apps. The first two are recovered but not integrated; the latter two remain unavailable.
4. Do not create placeholder components or silently omit app renderers merely to make the build pass. Recover exact sources or obtain an explicit Owner-approved redesign.
5. The Game Sector view exists in main, but its complete desktop visibility depends on the missing desktop registry/rendering integration. Verify shortcut, app definition, permissions and renderer together.

## 4. Desktop reliability repair requirements
- Delay saved-window restoration until the app registry and descendant data are ready.
- Do not replace a valid saved snapshot with an empty or incomplete restoration result.
- Validate restored active-window IDs against restored, non-minimized windows.
- Apply one unsaved-work guard to close, back-navigation, application replacement, layout reset and workspace switching.
- Minimize without discarding work.
- Serialize snapshot writes or use revision ordering so stale writes cannot overwrite newer state.
- Surface IndexedDB save/load/queue errors distinctly from an empty result.
- Preserve window state across POSITIVE / NEGATIVE / BALANCE transitions.
- Verify mobile geometry, z-order, focus, multi-instance behaviour and restoration after reload.
- Keep the integrity sensor telemetry-only. Do not remove scripts, destroy user data, or automatically lock users out.

### Integrity guard discrepancy
The supplied guard source describes prototype-override detection, but the inspected implementation primarily observes added script elements. It does not perform the full prototype inspection described in its comments and does not inspect scripts nested inside newly inserted containers. Correct the contract/comments or implement a tested, narrowly scoped detector; do not overstate coverage.

## 5. Offline persistence findings
Inspected `src/lib/offlineSync.ts`:
- `saveOfflineSnapshot` catches and suppresses all errors.
- `loadOfflineSnapshot` returns `null` on storage errors, indistinguishable from a missing snapshot.
- `listOfflineMutations` returns an empty array on storage errors, indistinguishable from an empty queue.
- Queue enqueue/update/delete operations reject errors, so failure reporting is inconsistent.
- Database connections are not explicitly closed after transactions.

Required correction:
- Distinguish “not found” from “storage unavailable/corrupt”.
- Report persistence failure to callers/UI; never represent failed queue reads as a confirmed empty queue.
- Close database connections after transaction completion/failure.
- Add deterministic tests for unavailable IndexedDB, quota errors, aborted transactions, duplicate mutation IDs, retry and concurrent snapshot writes.
- Before changing error semantics, update and test all callers to avoid unhandled promise rejections.

## 6. Encrypted restore / rollback finding
Inspected current `server/store.ts` restore sequence:
- Candidate primary is written with `skipLastGood: true`.
- Candidate is independently checked for SHA-256, structure and record counts.
- Verified candidate is promoted to `.last-good` and in-memory state.
- On failure after primary mutation, catch restores `this.state` in memory and calls `persistToDisk(previousState, { skipLastGood: true })`.
- `persistToDisk` records write failures internally and returns rather than throwing. The catch path therefore cannot assume that a requested rollback reached disk.
- Existing catch logic may then copy the current primary to `.last-good` if no error was recorded; this must not promote an unverified candidate or overwrite the trusted last-good copy.

Required correction proposal:
1. Before candidate mutation, capture and validate exact prior primary bytes and prior last-good bytes (if present), including hashes.
2. On failure, restore the exact prior primary bytes atomically and independently verify the restored bytes and parsed state.
3. Never overwrite the prior last-good file during a failed restore.
4. If primary rollback itself fails, preserve/quarantine the candidate without deleting it, retain the trusted last-good bytes untouched, and ensure startup recovery selects only a verified trusted state.
5. Make persistence operations report success/failure explicitly for this critical path; do not infer success from a cleared error field alone.
6. Add failure-injection tests at every write, rename, fsync, parse, hash and promotion boundary, followed by a fresh-process restart test.
7. Verify the previous in-memory state, primary, last-good and protected lineage remain unchanged after every failed restore.

No rollback repair is claimed by this document.

## 7. Existing atomic lifecycle change
- Isolated branch: `repair/atomic-lifecycle-monotonicity`.
- Commit: `e06cd52bea586d6182f6947135fa0dd804dd165f`.
- Draft PR: https://github.com/afekaye/Recursive-earth-/pull/2
- It rejects backward/same-stage lifecycle transitions and invalid persisted stages; Owner-only gate remains for validated/production.
- No TypeScript/build/runtime test result was established in the prior audit. Keep unmerged until tests pass.

## 8. Validation gates
Before integration can be accepted:
- TypeScript: `npm run lint`.
- Production build: `npm run build`.
- Add focused automated tests for offline persistence, window restoration/dirty state, rollback failure injection, lifecycle transitions and authorization boundaries.
- Verify Owner and non-Owner access, expired/revoked sessions, unauthorized direct requests and server-side permission enforcement.
- Verify backup restore in an isolated environment; compare hashes, schemas and record counts.
- Confirm canonical roots and all protected lineage records remain unchanged.
- Verify the deployed artifact corresponds to the reviewed commit before any release.
- Report exact command, environment, exit status, test count and unresolved failures. A source review is not a runtime test.

## 9. Consolidated repair order
| Priority | Work | Acceptance evidence |
|---|---|---|
| P0 | Recover missing desktop modules and reconcile imports | Complete import graph; no placeholders; TypeScript/build pass |
| P0 | Repair encrypted restore rollback | Failure-injection + restart tests; last-good preserved |
| P0 | Verify Owner authentication/authorization | Owner/non-Owner negative and positive tests |
| P1 | Repair offline storage error semantics | UI distinguishes missing data from storage failure |
| P1 | Repair window restoration and unsaved-work handling | Regression tests for race, dirty state and reset |
| P1 | Verify app registry/renderers including Game Sector | Every visible app ID maps to a valid authorized renderer |
| P1 | Verify backup and restore | Independent isolated restore drill |
| P2 | Complete capability/dependency register | Every sector, app, AI, provider and shared service inventoried |
| P2 | Add continuous verification and sustainability measures | Auditable evidence, lifecycle cost and dependency reporting |

## 10. Change boundary and status
This commit adds only this documentation record. It does not modify application code, SQL, Supabase, permissions, secrets, canonical roots, `re_descendants`, Netlify configuration or deployments. All implementation items above remain open until separately repaired and verified.
