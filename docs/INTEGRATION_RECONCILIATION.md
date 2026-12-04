# Recursive Earth — Application / Supabase Reconciliation

Audit date: 2026-12-04  
Repository: `afekaye/Recursive-earth-`  
Baseline branch: `main`  
Audit branch: `audit/supabase-application-reconciliation`  
Supabase project: `nekhagvhliunivnqyeje` (Recursive app)

## Scope and safety

This document records a read-only reconciliation of the current GitHub source and the connected Supabase project. No database DDL, row mutations, RLS changes, auth setting changes, deployments, or production data modifications were performed.

Preservation constraints remain in force:
- Keep the canonical root `a4252bc8-47ab-423b-b391-bd22c7c06c1c` unchanged.
- Keep historical roots `85d5804d-64d8-456a-af45-faf925095bcf` and `719a93a6-6468-4847-a143-68086c88169c` unchanged.
- Do not modify `re_descendants` or perform SQL/Supabase changes without a separately explained and approved migration plan.
- Do not deploy.
- Do not fabricate missing desktop source modules or bypass their imports.

## Verified repository facts

- Current audited baseline: `main` at `c80c3ffd1fe404c41fef30a72db096eb0d8158fb`.
- `server.ts` imports the Supabase access-token verifier and exposes Supabase readiness diagnostics.
- `server/store.ts` syncs profiles, sectors, descendants, reverse-engineering cases, quantum experiments, AFEKAYE sessions, platform policies, and audit logs through `server/supabaseSync.ts`.
- `server/supabaseSync.ts` declares these eight required tables:
  - `re_profiles`
  - `re_sectors`
  - `re_descendants`
  - `re_reverse_engineering_cases`
  - `re_quantum_experiments`
  - `re_afekaye_sessions`
  - `re_platform_policies`
  - `re_audit_logs`
- Three SQL files exist at the repository root, not under a conventional `supabase/migrations/` directory:
  - `001_recursive_earth_rls.sql`
  - `002_recursive_earth_extensions.sql`
  - `003_recursive_earth_ucre_recoin_atomic.sql`
- These SQL files define the `re_*` schema family and additional creation/game/WILL/social/OS/RECOIN/UCRE structures.
- The desktop source recovery remains a separate integration blocker: `WindowManager.tsx` (354 lines) and `DesktopAppIcon.tsx` are present in `src/components/desktop/`; `DesktopEnvironment.tsx`, `EcosystemHubApps.tsx`, `DualEcosystemApps.tsx`, and `SystemApps.tsx` are not present in the current GitHub tree. The exact 1,772-line `DesktopEnvironment.tsx` was supplied in conversation history, but the verbatim body is not currently exposed to the GitHub file-writing operation. Do not fabricate a replacement or remove its import; restore the exact user-supplied source before treating the frontend as buildable.

## Verified live Supabase facts

Project status: `ACTIVE_HEALTHY`; PostgreSQL 17; region `eu-west-2`.

Public schema:
- 40 base tables.
- RLS is enabled on all 40 tables.
- 40 RLS policies are present.
- No public table has RLS disabled.
- The eight tables required by the current `server/supabaseSync.ts` are all absent.
- The live schema instead contains the `app_instances` / `identities` / `app_versions` application registry model and related tables.
- `app_instances`: 3 rows.
- `identities`: 1 row.
- `app_versions`: 3 rows.
- `recursive_earth_root_registry`: 3 rows.
- No Supabase Edge Functions are currently deployed.
- The Supabase migration listing returned no migration records. The relation `supabase_migrations.schema_migrations` does not exist in this project, so it must not be assumed that the repository SQL files were applied through Supabase migration tracking.

Root registry verification:
- Canonical root: `a4252bc8-47ab-423b-b391-bd22c7c06c1c`.
- Historical duplicates: `85d5804d-64d8-456a-af45-faf925095bcf` and `719a93a6-6468-4847-a143-68086c88169c`.
- All three registry records point to the same canonical root and retain their recorded roles.

## Security findings returned by Supabase

Warning-level findings:
1. Leaked-password protection is disabled.
2. Four `SECURITY DEFINER` functions are executable by the authenticated role:
   - `create_child_app(uuid,text,text,text,jsonb)`
   - `is_recursive_earth_owner()`
   - `is_recursive_network_loan_owner(uuid)`
   - `is_recursive_network_owner(uuid)`
3. `evaluate_love_generation(uuid)` has a mutable function search path.

The three ownership helper functions currently have an empty configured search path. Their authenticated execution is flagged by the linter, but revoking execution without first reviewing RLS policy dependencies could break policies. `create_child_app` requires a separate review of its authorization checks and intended caller set. Do not blanket-revoke or rewrite these functions.

Performance and health issue checks returned no findings at the time of this audit. This does not replace schema-level index and query-plan review.


## Follow-up repairs committed on the audit branch

Since the initial inventory, the branch now also:
- distinguishes explicit missing-table errors from permission/schema/transport verification failures;
- reports verification errors separately from missing tables and does not label an unconfigured project as if every table were confirmed missing;
- links the verified Supabase Auth UUID to the local profile during successful Supabase fallback authentication;
- hardens the unapplied `re_is_owner()` helper and aligns UCRE/RECOIN identity predicates;
- removes mutating connectivity and anonymous-write probes from automatic server startup;
- makes the anonymous RLS check read-only and explicitly marks anonymous write behavior as untested;
- ensures a failed explicit write-probe read-back attempts exact cleanup and reports cleanup failure as an unsuccessful verification.

No live SQL was applied. The audit branch is still unmerged and not deployed.

## Primary integration defect

The current application sync layer expects a different schema family from the live database.

`server/supabaseSync.ts` queries and upserts `re_*` tables, while the live database contains the 40-table `app_*` / identity / resource / governance schema and none of those eight `re_*` tables. Consequently, a healthy Supabase project does not imply that Recursive Earth's current synchronization layer is ready.

The correct fix is not to blindly apply the three root-level SQL files. First determine whether the intended architecture is:
- (A) retain the live `app_*` schema and adapt the server synchronization layer to it;
- (B) add the `re_*` schema alongside the existing live schema, preserving both and defining an explicit ownership/synchronization boundary; or
- (C) a carefully staged hybrid with stable IDs and explicit mappings.

No option should be selected by inference. The chosen path must preserve the existing app registry, identity records, canonical root registry, historical duplicates, and all current data.


## Build and regression verification (latest completed run)

GitHub Actions run `47304725309` (push) completed with:
- Dependency installation: passed using the regenerated, committed `bun.lock`.
- Combined hardening and Supabase migration-contract regression suite: **14 passed, 0 failed, 2 skipped**. The new restore rollback guard and restore approval/completion audit assertions passed. The two skips are the local-only protected specification backups and signing keystore, which are intentionally not committed to GitHub. The ZIP exclusion test passed.
- TypeScript: blocked by one unresolved import, `src/components/desktop/DesktopEnvironment`.
- Production build: blocked by the same missing entry component. The Vite bundle otherwise transformed 16 modules before stopping at that import.

The TypeScript project scope now targets the actual Vite app (`src/`), Express server (`server/`), Vite config, and the existing hardening test. It no longer type-checks unrelated root-level legacy duplicate TSX files. The remaining TypeScript failure is therefore a real app integration dependency, not the former duplicate-file noise.

A safe `.env.example` template has been added with blank placeholders only; no live secrets were copied. The package's esbuild peer dependency was aligned with Vite 8, the Bun lockfile was regenerated and committed, and the Vite config was migrated from deprecated esbuild options to Oxc/Rolldown. The Oxc config and regenerated Bun lockfile were exercised by the latest run. The former Vite `__dirname` and esbuild/Oxc warnings are gone; the build now stops only at the missing desktop import.

The original user-supplied `DesktopEnvironment.tsx` and `SystemApps.tsx` bodies are not available in the current GitHub tree or the file-retrieval results. Their prior supply is acknowledged; they must be recovered from the original conversation source before integration. No substitute component or placeholder has been created.


## Additional live-schema and performance review

- Added `docs/SUPABASE_LIVE_SCHEMA_MAPPING.md` after inspecting live identity, app ownership/access, instance, lineage, version, experiment, intelligence-session, and governance columns. It recommends reusing the live core and adding only genuinely missing domain structures, rather than applying a duplicate `re_*` schema wholesale.
- Added `docs/SUPABASE_PERFORMANCE_REVIEW.md`. The database advisor reports 61 unindexed foreign-key warnings and 2 unused indexes. A separate strict public-schema coverage scan produced a smaller candidate set, so advisor methodology must be reconciled before any index changes. Current affected tables are mostly tiny/empty; no bulk index creation or index deletion is justified without workload evidence.
- The proposed production Owner-helper patch remains separate and unapplied. It adds active-identity checks to the live Owner/network Owner helpers and pins the search path on the invoker evaluation function.

## Required next implementation sequence

1. Recover exact historical source for the four missing desktop components; do not ask the Owner to resend files already supplied.
2. Produce a column-level contract matrix for every `server/supabaseSync.ts` operation against the live schema and migration definitions.
3. Trace every identity and Owner permission from Supabase Auth through server verification and database RLS.
4. Inspect the complete bodies and grants of the four flagged privileged functions and the dependent RLS policies.
5. Choose and document the schema reconciliation strategy (A/B/C above) with a non-destructive migration plan and rollback plan.
6. Only after explicit approval, apply migrations to a development environment first; verify data preservation, RLS, sync read/write, and rollback before production.
7. Reconnect desktop modules to the single app registry and shared window manager; then run TypeScript, production build, and integration tests.
8. Commit verified code and migration artifacts together with exact test results. Do not deploy until separately authorized.

## Audit result

The repository and Supabase project are now being treated as one coordinated system. The most important confirmed blocker is schema-contract drift between the current server sync layer and the live Supabase database. The next engineering task is to complete the column-level mapping and privilege review, then prepare the approved non-destructive correction path.


## Additional repair committed on this branch

Commit `618b51fde912ff28e54e202d8da13e412c67d482` hardens encrypted restore failure handling in `server/store.ts`:
- snapshots the exact primary and `.last-good` file bytes and SHA-256 values before restore writes;
- restores the original bytes independently on failure instead of serializing mutable in-memory state;
- verifies both restored file hashes;
- never promotes a failed restore candidate into `.last-good`;
- fails closed by blocking persistence if either rollback cannot be verified.

Follow-up commit `1b47283098f2670784d704d92ec830186e920194` removes the obsolete mutation flag after the rollback redesign. The existing regression suite passes in CI (13 passed, 0 failed, 2 intentional skips); however, the overall CI job remains failed because the exact `DesktopEnvironment` module is absent, blocking both TypeScript and Vite build. No successful build is claimed.

The new `docs/SECTOR_RELATIONSHIP_CONTRACT.md` records the seven currently seeded runtime sectors, common cross-sector capabilities, canonical identity/ownership/lineage/connection/ledger/audit/sync relationships, the additive Supabase mapping direction, and the distinction between current runtime sectors and approved future architecture.

## Latest audit continuation — 4 December 2026

The source recovery and access-control review continued after the earlier 14-test run.

### Current verified changes
- Desktop registry catalogue entries for GAME-SECTOR, RECOIN, and Atomic Earth now fail closed for non-Owners unless their specific permission flag is explicitly true.
- sector_scoped descendants inherit the actual visible-sector set, including archived status, Owner-only policy, and allowed_user_ids. Non-Owner creation is blocked unless the target sector is visible.
- Direct-ID launch/compute, export, inter-descendant bridge, and integrity-verification paths now enforce descendant visibility; supplying a known UUID does not bypass list filtering.
- Reverse Engineering validates a supplied target descendant, requires visibility, checks self_owned scope against the actual creator, and enforces the descendant's reverse-engineering permission.
- Added dedicated runtime/source-contract regression tests for these paths.
- Added a runtime restore fault-injection test: it throws after primary candidate write and before .last-good promotion, then verifies exact original primary and .last-good bytes, in-memory state retention, and restoration of the prior persistence-blocked flag.
- Added tsconfig.validation.json and bun run lint:server; the focused server/registry typecheck passes independently of the missing desktop entry component.
- Verification workflow permissions are read-only (contents: read).

### Latest completed CI
Run 47310159557, commit 362baf3bc632a376dfaaf54f438970f315430e6d:
- Regression tests: 23 passed, 0 failed, 2 intentional local-only skips.
- Focused server/registry TypeScript validation: passed.
- Full application TypeScript validation: blocked by src/App.tsx importing missing src/components/desktop/DesktopEnvironment.
- Vite production build: blocked by that same unresolved import.
- No full build or release readiness is claimed.

The latest source inventory and per-file provenance are maintained in docs/SOURCE_RECOVERY_LEDGER.md. Exact user-supplied desktop modules remain unrecovered; no placeholder or substitute was created. The audit branch remains draft/unmerged, 113 commits ahead of main; review the full branch diff before any merge decision.

No production Supabase SQL/DDL, data, RLS, grants, Auth configuration, permissions, or root registry records were changed. Proposed live database fixes remain documentation-only and require separate Owner approval.
### Connection channel scope follow-up
- Governed channel probes now enforce Owner-configured allowed sector IDs, descendant IDs, and action names as well as the existing user allowlist and read/write/rate/quota/expiry controls.
- The runtime test confirms explicitly permitted reads pass while mismatched descendant, sector, and action allowlists deny the probe.
- Latest completed run 47310953066: 24 passed, 0 failed, 2 intentional local-only skips; focused server/registry TypeScript validation passed.
### Connection channel listing confidentiality follow-up
- Channel listings are now filtered by actor user, sector, and descendant allowlists before returning channel metadata. This closes a metadata-disclosure path where a user could previously see channel details despite not being eligible to invoke the channel.
- Runtime tests verify the permitted listing and that mismatched user, sector, or descendant allowlists hide the channel.
- Latest completed run 47311142742: 24 passed, 0 failed, 2 intentional local-only skips; focused server/registry TypeScript validation passed.
### RECOIN and Atomic Earth access boundary
- Server-side access predicates now require explicit true permission flags for non-Owners and deny Restricted/Suspended accounts.
- RECOIN APIs and store mutations enforce access; unauthorized users receive empty private wallet/ledger/economy collections.
- Atomic Earth overviews are creator-scoped for non-Owners, while Owner retains full visibility. Project creation, lifecycle changes, and reinvestments enforce explicit permission and creator boundaries.
- Run 47312663015: 27 passed, 0 failed, 2 intentional local-only skips; focused server/registry TypeScript validation passed.
### Latest permission-gate route contract
- Route-level assertions now cover the RECOIN and Atomic Earth access predicates and confirm the initial ecosystem snapshot passes the actor to Atomic Earth filtering.
- Latest run 47312982400: 28 passed, 0 failed, 2 intentional local-only skips; focused server/registry TypeScript validation passed. Full app TypeScript/build remain blocked by the missing DesktopEnvironment source.
### Role-capability and restricted-account follow-up
- OS Intelligence, Quantum Advisor/simulation, physical QPU, and external sharing now enforce explicit per-user capability flags alongside the applicable global Owner policy.
- Restricted/Suspended accounts cannot regain privileged workflows by carrying stale true permission flags; WILL, OS, social, sponsorship, UCRE, and NEGATIVE challenge boundaries are enforced server-side.
- System Monitor and telemetry are Owner-only.
- Latest PR run 47313773933: 35 passed, 0 failed, 2 intentional local-only skips; focused server/registry TypeScript validation passed. Full application typecheck/build remain blocked by missing DesktopEnvironment.

## Latest implementation checkpoint — 4 December 2026

### Application hardening completed on the audit branch
- Restricted/Suspended role boundaries now cover descendant mutation and action flags, social/sponsorship/UCRE/NEGATIVE/BALANCE/RECOIN/Atomic Earth/Game/OS/WILL/Quantum/Reverse Engineering surfaces, and privileged desktop-app visibility.
- Desktop app registry now makes Security and System Monitor Owner-only, requires explicit Quantum and Reverse Engineering capabilities, preserves Love connection requests for Owner review, and prevents Restricted/Suspended roles from seeing privileged apps even with stale permission flags.
- RECOIN reward issuance requires explicit access. Non-Owner wallet rows and personal records are scoped to the actor; global treasury/circulation figures remain aggregate-only. Non-Owner transfers may target only the canonical Treasury; Owner may move funds to system wallets; peer-to-peer transfers remain paused pending the Verified Loved Ones consent/verification/Owner-authorization workflow.
- Empty RECOIN wallet state now seeds the default system and user wallets. This restores the existing Treasury contribution workflow in fresh local stores.
- First-run Owner claim requires a server-side 32+ character secret; failed login/claim attempts feed the anomaly limiter. IP and secure-cookie decisions trust Express's configured proxy chain, never raw forwarded headers.
- Project archive download object URLs are revoked after a short delay rather than synchronously; descendant export UI follows server-derived authorization flags.
- Encrypted restore rollback has a runtime-injected failure test verifying exact primary/last-good restoration after the primary write and before last-good promotion.

### Latest verification
- PR check 47318643188: 46 passed, 0 failed, 2 intentional local-only skips.
- Focused server/registry TypeScript validation passed.
- Full application typecheck and Vite production build remain blocked by missing exact desktop source files. Current repository trees (main and audit) do not contain DesktopEnvironment.tsx, EcosystemHubApps.tsx, DualEcosystemApps.tsx, or SystemApps.tsx. WindowManager.tsx and DesktopAppIcon.tsx are present. The missing 1,772-line DesktopEnvironment.tsx was pasted in conversation, but its complete body is not retrievable from current history/library/repository sources; no replacement was fabricated.
- Five Library ZIP archives were inspected and contain older HTML prototypes, not the missing TSX sources.

### Live Supabase recheck (read-only)
- 40/40 public tables have RLS enabled; no public re_ tables exist, so the current sync adapter's expected re_ table set remains absent.
- The root registry still has the same canonical root and two historical duplicates; all three app_owners rows remain Owner-level, one linked identity remains active, and app_access has zero rows.
- Security advisor still reports four authenticated-executable SECURITY DEFINER functions, the mutable search_path warning on evaluate_love_generation, and leaked-password protection disabled. The known create_child_app ownership-level check and active-identity checks remain proposed fixes.
- Performance advisor still reports 61 foreign keys without suitable leading-column indexes and two unused indexes; health advisor reports no findings.
- No SQL/DDL, data, RLS, grants, Auth settings, deployment, canonical-root, historical-root, or re_descendants changes were made.


### Latest verification update
- PR run 47320336703 on commit d2a1fa07f02306444c14c53415820c01b946d522: 48 passed, 0 failed, 2 intentional local-only skips.
- Supabase sync now refuses writes and snapshot hydration unless every required table is verified. Repository SQL migrations are identical to main; the PR has no SQL file diffs.
- RECOIN default wallets are seeded only when both wallet records and ledger history are empty; missing wallet records with existing ledger history fail closed.
