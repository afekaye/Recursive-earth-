# Recursive Earth — Provider Reconciliation and Development Continuity
**Snapshot:** 13 December 2026, current read-only checks  
**Repository:** `afekaye/Recursive-earth-`  
**Canonical main commit inspected:** `a58535c85d0888ca79ce941eb4922bb3d4f6c868`  
**Coordination PR:** #178 — `agent2/project-wide-consolidation-2026-12-12`  
**Master issue:** #126 · **Archive issue:** #200

## 1. Purpose and authority

This addendum records current evidence gathered across GitHub, Supabase, Netlify, and the existing Google AI Studio app. It supplements the project-wide consolidation register; it does not replace the application, blueprint, source history, database, or Owner decisions.

The existing Recursive Earth project remains the only target. Preserve its identity, repository, app architecture, Owner authority, protected roots and descendants, historical records, local persistence, backups, and RECOIN safeguards. External services are replaceable operators, not project authorities.

No merge, production deployment, production database mutation, migration, grant/RLS/Auth change, protected-root/descendant change, or RECOIN transaction was performed during this reconciliation.

## 2. GitHub — code and evidence authority

### Current baseline and qualified work

- Canonical `main` commit inspected: `a58535c85d0888ca79ce941eb4922bb3d4f6c868`.
- PR #209 latest head: `57debc5b286114e700a4c2e1ef646563eb315ac4`; latest exact-head workflow state:
  - Archive outcome reconciliation v2 #49058272405: PASS.
  - Recursive Earth verification #49058272432: PASS.
  - Native Linux descriptor capability core #49058272564: IN PROGRESS at the latest check.
  - RECOIN resolver migration qualification #49058272411: IN PROGRESS at the latest check.
- The preceding head `2a1c9c50e1a01d318df08983e60065bd6f34f002` passed archive and application workflows but its native workflow failed. The new `57debc5` corrects the cross-process test model so every broker process reads the same complete consumed-nonce ledger and waits for all child workers before cleanup. The new exact-head native and resolver workflows are still running; no pass is claimed yet.
- Immediately prior identity/session integration head `6595e87756e2de227670ac0e4dd94d388c572615` passed 4/4 workflows, including 317/317 application tests and disposable PostgreSQL 16 resolver qualification.
- PR #209 remains draft/open/unmerged. Process-restart/fault-injection evidence is not VM hard-power-loss evidence; the latter remains OPEN / NOT QUALIFIED.
- PR #178 previous head `c632cb1baacb28a6698950d0433c1b5a4f2d12f3` passed both exact-head Recursive Earth verification runs #49057479910 and #49057479837. This reconciliation addendum is on new head `b536d6d37a6959d16aba987c4a8fcc36cd055216`; exact-head workflows #49058188728 and #49058188732 were in progress at the latest check. PR #178 remains draft/open/unmerged and is documentation/source-capture work only.
- PR #194 head: `38c4b870a3d94e7befc37e3238ba5c1da49e2363`; application verification #49055391288 and disposable PostgreSQL resolver qualification #49055391287 passed. It remains draft/open/unmerged and is based on a non-main parent commit. Its resolver migration has not been applied to live Supabase.
- PR #205 head: `657bf89b64e185191e56ea70cbe88e44b279b913`; Native Linux and Recursive Earth workflows #49037540607 and #49037540604 passed. It is a design document for the application-side Owner capability/signing boundary, not production integration.

Green CI is evidence only for the exact commit tested. No draft PR is treated as merged, deployed, or production-ready. Do not merge the PR stack blindly; preserve branch ancestry and integrate in dependency order.

### Existing sector and medical work

- PR #15 is a one-file Medical/Hospital/Pharmaceutical/Organic Medicine blueprint; it is architecture documentation, not the operational implementation.
- PR #16 is an earlier 30-file sector/desktop consolidation proposal and remains open/draft.
- PR #178 contains `docs/MASTER_BLUEPRINT_ADDITIONS.md`; the file is present on the PR #178 branch but not in canonical `main`.
- The main branch does not currently contain `server/architectureDomain.ts`, `server/medicalDomain.ts`, `server/pharmaDomain.ts`, or `server/progressRegister.ts`. Those four files are visible in the referenced AI Studio app but are absent from both `main` and the inspected PR #178 branch. Do not claim that they are integrated into GitHub.

## 3. Google AI Studio — source provenance and clinical safety blocker

The repository README points to AI Studio app `1761c73c-83ae-4c41-a14a-bd651035ef07`, titled **Recursive Earth**.

A read-only inspection found:
- The app displays an “app from another developer” notice. The signed-in Google account is not the app owner; the available controls include view/code access and Remix/Copy. No app changes, remix, copy, export, or share operation was performed.
- The visible app history reports one completed Gemini 4 Hydrogen session that read 17 files and edited 11 files for medical, pharmaceutical, architecture, and business capability work. This is an agent/session report, not proof that the resulting code was exported, tested, or integrated.
- A later Gemini run failed with a quota-limit message.
- The app file explorer lists `server/architectureDomain.ts` (~309 lines), `server/medicalDomain.ts` (~279 lines), `server/pharmaDomain.ts` (~309 lines), and `server/progressRegister.ts` (~1,189 lines). These are not in the inspected GitHub main or PR #178 branch.
- `server/progressRegister.ts` includes GitHub evidence collection, a structured remediation register, and a historical timeline. It is not yet the canonical repository progress source.
- `docs/MASTER_BLUEPRINT_ADDITIONS.md` is present on PR #178's branch; it is not an AI Studio-only artifact, although it is not yet on main.

### Confirmed clinical credential validation defect

Read-only inspection of the AI Studio-only `server/medicalDomain.ts` showed this expiry guard:

```ts
const expiryDate = new Date(credential.expiry);
const now = new Date();
if (expiryDate.now) {
  return { ok: false, reason: 'Clinician credential has expired.' };
}
```

This accesses an instance property named `now`; it does not compare the expiry date to the current time. A normal JavaScript `Date` instance has no `now` property, so this condition is falsy and expired credentials are not rejected by this guard. The function also does not reject an invalid/missing expiry value or check revoked/suspended credential status. The type declaration was not independently retrieved in this session, and no runtime test was run.

**Disposition:** confirmed source defect; not fixed or CI-qualified. Do not use this module for real clinical operations. Before any integration, recover the exact full source and credential type, implement fail-closed expiry parsing and credential-status validation, and add regression cases for past, exact-boundary, future, invalid, missing, revoked, suspended, and timezone-offset values. Preserve the simulation/training versus live-care boundary and all qualified-clinician/regulatory gates.

Because the AI Studio app is not owned by the connected account, do not remix, copy, export, or modify it as a shortcut. Establish the rightful source owner’s authorization or obtain an owner-approved source handoff, then compare exact files and provenance before importing anything into a GitHub review branch.

## 4. Supabase — live database authority (read-only)

Project `nekhagvhliunivnqyeje` (Recursive app) is `ACTIVE_HEALTHY`, PostgreSQL 17, region `eu-west-2`.

Current read-only inventory:
- 84 listed relations across project/platform schemas.
- 40 public tables; all 40 have RLS enabled.
- Two `recursive_earth_private` RECOIN sync tables have RLS enabled and no policies. Catalog inspection confirms `anon` and `authenticated` have no USAGE on the private schema. Preserve this private boundary; do not add broad policies merely to silence the linter.
- Seven project migration records exist through `20261206131355`.
- Edge Function `recoin-private-bridge` is ACTIVE at version 2 with platform JWT verification enabled.
- The live RECOIN read and commit RPCs exist. Both are SECURITY INVOKER, have an empty search path, and their EXECUTE ACL is limited to `service_role`; the commit RPC has six arguments. No RPC was invoked.

The following application-sync bridge objects are absent from the live catalog: `recursive_earth_sync_schema_status()`, `recursive_earth_sync_records`, `recursive_earth_sync_events`, and `resolve_recursive_earth_sync_identity(uuid)`. The application’s `CLOUD_SYNC_ENABLED = false` gate must remain in force until the exact additive bridge migration, identity mapping, authorization, and conflict semantics are reviewed and separately approved.

### Current advisor findings

- Leaked-password protection is disabled (security warning).
- Four SECURITY DEFINER functions are executable by `authenticated`. Their configured search paths are empty. The inspected `create_child_app` function checks canonical-root membership, active parent status, Owner/delegated access, and descendant limits. Do not blanket-revoke or rewrite these functions without reviewing their caller and RLS dependencies.
- 51 unindexed-foreign-key findings and 13 unused-index findings are informational performance findings. Prioritize from workload/query-plan evidence; do not add or drop indexes blindly.
- The health advisor returned no findings in this snapshot.

The active Edge Function uses wildcard CORS and a character-count request-size guard. These are review items, not permission to change the live function. Capture its exact source in a review branch, validate origin requirements and byte-accurate request limits, and add a reproducible deployment manifest before any separately approved redeployment.

## 5. Netlify — provider fallback disposition

The existing Netlify project `recursive-earth-app` exists, but the completed read-only Agent Runner inspection identifies it as an unconfigured shell:
- No GitHub repository/provider link.
- No production branch, build command, publish directory, or `netlify.toml`.
- No project/team environment variables configured for this site.
- No published deploy.

The previous Netlify Agent Runner task was interrupted with `credit_reserve`; it produced no branch, PR, or preview. Per the Owner’s provider-substitution instruction, development is continuing through GitHub and the available connected integrations rather than repeatedly retrying the blocked Netlify run. Do not link the repository or configure a deploy-triggering integration until the exact non-production scope and preview behavior are approved. Do not publish production.

## 6. Ordered remediation and integration queue

1. **AI Studio provenance:** obtain owner-approved access/source handoff for the existing app; recover exact full contents of the four missing server files and their required type/test/docs dependencies. Do not fabricate or partially reconstruct them.
2. **Clinical credential fix:** correct the broken expiry guard and add fail-closed status/expiry tests on an isolated GitHub branch after exact source and type recovery. Keep clinical workflows simulation-only until independently qualified.
3. **Domain integration:** reconcile architecture, medical, pharmaceutical, and progress-register modules against existing server/store/types/routes and current sector registry. Preserve existing module identities; remove duplication only after semantic equivalence and tests are demonstrated.
4. **Supabase bridge:** complete the PR #194 migration pre-apply evidence packet, backup/restore proof, execution-role review, independent SQL review, rollback plan, and post-apply assertions. Live migration and Edge Function deployment remain separate Owner approvals.
5. **Archive durability:** continue PR #209 hard-power-loss qualification only on a disposable VM/filesystem with a host-controlled hard reset, host-side evidence, and independent reproduction. Process-crash CI does not close this gate.
6. **Provider/deployment:** use GitHub as the active engineering path while Netlify credit reservation is blocked. Reassess Netlify after repository linkage and non-production preview safeguards are explicitly settled.

## 7. Progress and verification accounting

- Last recorded accepted independent cycles: **162 / 500 = 32.4%**. No new cycle is credited for this read-only audit, source inspection, documentation, or CI checks.
- This cycle percentage is not the overall application-completion percentage. A truthful weighted project-completion percentage is not recalculated until the full current requirement denominator and evidence register are reconciled.
- PR #209 latest head `57debc5`: archive and application workflows PASS; native descriptor and RECOIN resolver workflows IN PROGRESS. VM hard-power-loss: OPEN / NOT QUALIFIED.
- PR #178 previous head `c632cb1` had exact-head CI 2/2 PASS. The provider-reconciliation documentation branch has advanced to `3bcfdde`; its two exact-head workflows #49058298272 and #49058298286 are IN PROGRESS. PR remains unmerged.
- No merge, production deployment, live SQL/migration, permission change, protected data change, or RECOIN transaction occurred.

## 8. Continuity

Continue from:
- Master issue: https://github.com/afekaye/Recursive-earth-/issues/126
- Archive issue: https://github.com/afekaye/Recursive-earth-/issues/200
- PR #178 consolidation branch: https://github.com/afekaye/Recursive-earth-/pull/178
- PR #209 archive qualification: https://github.com/afekaye/Recursive-earth-/pull/209
- AI Studio app reference: https://aistudio.google.com/apps/1761c73c-83ae-4c41-a14a-bd651035ef07

This document is an evidence snapshot. Recheck exact heads, live schema, provider state, and source provenance before any later operation.


## 9. Exact-head recheck — 13 December 2026, 03:00 UTC

This section supersedes only the older in-progress workflow statements above; the historical snapshot remains intact for provenance.

### PR #209 — archive outcome reconciliation

- Current head: `57debc5b286114e700a4c2e1ef646563eb315ac4`.
- Archive outcome reconciliation v2 run #49058272405: **PASS**.
- RECOIN resolver migration qualification run #49058272411: **PASS** (disposable qualification environment only; no live migration).
- Recursive Earth verification run #49058272432: **PASS**.
- Native Linux descriptor capability core run #49058272564: **PASS**.
- PR remains draft/open/unmerged. The disposable-VM hard-power-loss gate remains **OPEN / NOT QUALIFIED**. Production Owner-session validation, signer custody/rotation/revocation, production caller integration and deployment remain unqualified.

### PR #178 — consolidation documentation

- Current head: `725375ac39401f5a70cf49bbff2825061fafc188`.
- Recursive Earth verification run #49058342212: **PASS**.
- Recursive Earth verification run #49058342207: **PASS**.
- PR remains draft/open/unmerged at the time of this update. The change set is documentation and reference-source capture; no application runtime, live database, permission, or deployment changes are included. No review submissions or unresolved inline review threads were returned by the current review query.
- The PR contains historical snapshots whose older workflow states are preserved as history; this section is the current status authority for the two PR heads above.

### Netlify provider fallback recheck

- Existing project: `recursive-earth-app`, site ID `539b7356-3083-46fc-aae7-3b4dfac42310`.
- Recent Agent Runner runs: `6b1d82128e71b6c3d28174b4` and `6b1a9495588302a8665fa22a` are interrupted; neither produced a preview URL or PR. Read-only inspection run `6b1beb1f536523411dab4267` is complete.
- The project remains an unconfigured shell without a connected repository/build configuration or a deploy preview. Continue engineering through GitHub and available integrations; do not start a public production deploy to bypass the blocker.

### Accounting

- Accepted independent cycles remain **162/500 (32.4%)**. These CI results and documentation corrections are not counted as new cycles.
- No merge, live Supabase migration, production deployment, permission change, protected-root/descendant mutation, or RECOIN transaction has occurred in this recheck.


## 10. Post-merge authoritative correction — 13 December 2026

This section supersedes conflicting current-status statements in sections 2, 7, 8 and 9 above. Older statements are retained as historical snapshots, not as the current status.

### PR #178 consolidation merged

- PR #178 was changed from draft to ready for review only after its six-file patch, mergeability, exact-head checks and review-thread state were inspected.
- Exact PR head merged: `08800dd8205cd8304bffe4d084527c83b1fcdbc4`.
- Merge commit on canonical `main`: `873056455002ebfb509c0e1784d95b3d61625724`.
- GitHub confirms PR #178 is **CLOSED / MERGED**.
- Scope: README standardization, project-wide consolidation and provider reconciliation documents, source recovery ledger update, and a reference-only capture of the live Supabase Edge Function. The captured function remains outside the deployable `supabase/functions/` path.
- No production database, migration, Auth/RLS/grant, secret, Netlify deployment, protected-root/descendant, or RECOIN transaction was changed.

### Main-branch verification after merge

- The merge commit triggered canonical verification runs #49059206165 and #49059206155.
- At the time of this correction, run #49059206165 was **QUEUED** and run #49059206155 was **IN PROGRESS**. The merged commit is therefore integrated, but post-merge main CI is not yet fully qualified. Recheck both exact merge-commit runs before treating main as green.

### PR #209 — archive durability

- Current PR head remains `57debc5b286114e700a4c2e1ef646563eb315ac4`.
- All four exact-head workflows are **PASS**: archive outcome reconciliation v2 #49058272405; RECOIN resolver migration qualification #49058272411 (disposable environment only); Recursive Earth verification #49058272432; Native Linux descriptor capability core #49058272564.
- PR #209 remains draft/open/unmerged.
- Disposable-VM hard-power-loss qualification remains **OPEN / NOT QUALIFIED**. Production Owner-session validation, signer custody/rotation/revocation, production caller integration and deployment also remain unqualified. No process-crash result substitutes for host-observed power-loss evidence.

### Provider and source integration gates

- Netlify remains an unconfigured shell; recent Agent Runner attempts were interrupted without a preview or PR. GitHub remains the active engineering path; do not configure a public production deploy as a workaround.
- Supabase remains unchanged. Cloud-sync bridge objects are absent; keep `CLOUD_SYNC_ENABLED=false` until a separately reviewed additive migration and authorization design are approved.
- AI Studio source ownership/handoff remains unresolved. The four domain/progress modules are not yet recovered into GitHub. The clinician credential-expiry defect remains unpatched and unqualified; clinical operations must not depend on that module.

### Progress accounting

- Accepted independent cycles remain **162/500 (32.4%)**. The PR #178 documentation merge and CI runs do not count as new independent cycles.
- Overall project completion remains unquantified pending a reconciled requirements denominator and evidence ledger.


## 11. Dependency-stack and exact-head reconciliation — 13 December 2026, 03:10 UTC

This is the latest current-status section. Sections 1–10 are retained as historical snapshots; this section supersedes their current status where values differ.

### Canonical main
- Current main merge commit from the latest integration: `d8b5c48ddea34a5ad1ff32096484ba60fc4c48f3`.
- Post-merge canonical verification runs #49059490245 and #49059490285: **PASS**.
- PR #178 and PR #210 are both CLOSED / MERGED. Their merged scope is documentation/continuity standardization only.

### PR #209 — archive result reconciliation
- Exact head: `57debc5b286114e700a4c2e1ef646563eb315ac4`.
- Exact-head CI: all four workflows **PASS**:
  - Archive outcome reconciliation v2 #49058272405.
  - RECOIN resolver migration qualification #49058272411 (disposable PostgreSQL only).
  - Recursive Earth verification #49058272432.
  - Native Linux descriptor capability core #49058272564.
- PR remains draft/open/unmerged and is stacked on PR #208. The PR description contains an older exact-head value `e2f0769...`; the authoritative current head is the GitHub PR metadata SHA above, with the four current run IDs listed here.
- VM hard-power-loss remains **OPEN / NOT QUALIFIED**. The dedicated plan requires hard-resetting a disposable VM/filesystem image at controlled persistence boundaries, host-side evidence and independent reproduction. No qualifying run has been performed. The recovery-marker crash case also remains fail-closed for manual recovery.

### Archive dependency chain — PRs #203–#209
The archive work is a dependent stack, not a set of independent changes to merge out of order:
- PR #203: application backup manifest/restore compatibility tests; head `d83281e039533d713e48a898fea223daa3aad613`.
- PR #204: capability signature and durable replay tests; head `7a67920bf8a2ea76b74c08ec61522ab533105136`.
- PR #205: Owner capability signing-boundary design; head `657bf89b64e185191e56ea70cbe88e44b279b913`.
- PR #206: descriptor-backed v2 snapshot tests; head `3b5a3a1fcfa866f671c0eeb68e52e2b730c52cbb`.
- PR #207: v2 Owner capability and nonce journal; head `a69b66e27a49bdea95e917fb4b269b141ad7c949`.
- PR #208: v2 broker IPC integration; head `78911c6d697d592f5d0d958cb9a1ec378b6cbcfe`.
- PR #209: durable result reconciliation; head `57debc5b286114e700a4c2e1ef646563eb315ac4`.

Exact-head CI currently rechecked:
- PR #206: native + Recursive Earth verification **2/2 PASS** (runs #49044872419, #49044872441).
- PR #207: native + Recursive Earth verification **2/2 PASS** (runs #49045420328, #49045420324).
- PR #208: native + Recursive Earth verification **2/2 PASS** (runs #49047495585, #49047495555).
- PR #209: four workflows **4/4 PASS** as above.

PRs #203–#209 remain open/draft in a stacked ancestry. PR #206's base branch is a prerequisite branch, and the chain must be reconciled to canonical main in dependency order. Green CI on each child does not prove that the whole stack is mergeable against current main or production-ready. PR #205 is design-only. Production Owner-session authentication, signing-key custody/rotation/revocation, production caller integration, deployment and target-filesystem durability remain separate gates.

### Main integration stack — PRs #158 and #194
- PR #158 remains open/draft and GitHub reports `mergeable=false`.
- Comparing current main (`d8b5c48...`) with PR #158 head branch `agent2/main-reconciliation-2026-12-11` reports **diverged**, 304 commits ahead and 66 behind, with merge base `a58535c85d0888ca79ce941eb4922bb3d4f6c868`.
- The 15-file change set includes large edits to `server.ts`, `server/store.ts`, `server/backupManager.ts`, offline sync, and persistence/authorization tests. There are no submitted PR reviews or inline review threads in the current query.
- Because the branch is 66 commits behind and has substantial canonical persistence/auth changes, do not force merge or blindly rebase. The next safe route is a fresh integration branch from current main, porting the reviewed changes in dependency-sized slices with file-level diffs and exact-head tests. Preserve PR #158 as historical evidence until each slice is reconciled.
- PR #194 remains draft/open and is based on PR #158's branch, not main. Current head metadata: `38c4b870a3d94e7befc37e3238ba5c1da49e2363`; exact-head Recursive Earth verification #49055391288 and disposable PostgreSQL resolver qualification #49055391287: **2/2 PASS**. Its body includes earlier head references; use current PR metadata and current workflow runs as authority.
- PR #194's SQL resolver migration remains unapplied to live Supabase. Live catalog still lacks the resolver; cloud sync remains disabled.

### Provider and source gates
- Netlify `recursive-earth-app` remains an unconfigured shell. Recent Agent Runner attempts did not yield a preview or PR; GitHub remains active engineering route.
- Supabase project `nekhagvhliunivnqyeje` remains unchanged. No migration, RPC, Edge Function, Auth/RLS/grant, secret or production data mutation.
- AI Studio app `1761c73c-83ae-4c41-a14a-bd651035ef07` is still shown as developed by another user. A read-only TinyFish inspection retrieved `server/architectureDomain.ts` only; it was not imported. No remix, copy, export, edit or sharing action occurred. Owner-authorized source handoff is required for the medical, pharma and progress modules.
- The clinician expiry guard defect remains confirmed but unpatched and unqualified. Do not use the source for real clinical operations.

### Progress accounting and next actions
- Accepted independent cycles remain **162/500 = 32.4%**. No new cycle is credited for PR metadata review, documentation, or CI-only results.
- Overall application completion remains unquantified until the full requirements denominator and evidence register are reconciled.
- Next actions: (1) reconcile PR #158's 66-commit divergence by file-level porting onto a fresh current-main branch; (2) maintain archive PR dependency order and arrange a real disposable-VM hard-power-loss run; (3) obtain owner-authorized AI Studio source handoff and fix the clinician validation defect in an isolated review branch; (4) keep Supabase and Netlify production gates closed until their separate preconditions are satisfied.
