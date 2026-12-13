# Recursive Earth — Project-Wide Consolidation and Integration Register

**Snapshot:** 12 December 2026, 14:09 WAT  
**Repository:** `afekaye/Recursive-earth-`  
**Main baseline inspected:** `a58535c85d0888ca79ce941eb4922bb3d4f6c868`  
**Live Supabase project:** `nekhagvhliunivnqyeje` (Recursive app, `eu-west-2`)  
**Netlify site:** `recursive-earth-app` (`539b7356-3083-46fc-aae7-3b4dfac42310`)  
**AI Studio app referenced by the repository README:** `1761c73c-83ae-4c41-a14a-bd651035ef07`

## 1. Purpose and authority

This document is an additive, evidence-backed consolidation of the repository, open integration work, live platform configuration, and the existing Master Blueprint. It is a coordination record, not a replacement for the Master Blueprint, source code, database, or historical project records.

The Original Owner retains final project authority. Delegated agents and connected services may inspect, research, test, propose, and make explicitly authorized review-branch changes. They may not self-expand permissions or convert recommendations into production execution.

### Preservation invariants

- Preserve the existing repository, canonical application, data, identities, permissions, backups, last-good state, quarantine evidence, and historical lineage.
- Preserve the canonical original root record (the oldest original root); keep its exact identifier in private operational records, not public documentation.
- Preserve both historical duplicate root records and all existing lineage/owner links; keep their exact identifiers in private operational records, not public documentation.
- Do not modify `re_descendants` or the three protected root records.
- No destructive replacement, bulk merge, data reset, schema migration, RLS/Auth change, production data write, production deployment, release, commercialization, or external sharing is authorized by this consolidation record.
- All new work must remain additive, reviewable, testable, and traceable. Preserve justified redundancy and specialist implementations; consolidate only after semantics and ownership are proven equivalent.

## 2. Source-of-truth map

| Domain | Current authoritative or working source | Verified state |
|---|---|---|
| Application source and review history | GitHub repository `afekaye/Recursive-earth-` | Public repository; `main` remains the canonical baseline. Numerous separate draft PRs exist. |
| Historical origin repository | `afe1olad/Recursive-earth-ecosystem` | Public, non-fork repository exists but GitHub reports it is empty (contents endpoint 404, `This repository is empty`). Preserve the repository identity/lineage; do not populate, delete, replace, or treat it as the active application source without separate Owner direction. |
| Runtime architecture | React 19 + Vite 8 client; Express 4 + TypeScript server; Bun CI | Existing app, not a replacement project. |
| AI model integration | `@google/genai`, `server/gemini.ts`, `GEMINI_API_KEY` | Code integration exists. Live AI Studio account/project sync has not yet been verified in this session. |
| Database and app registry | Supabase project `nekhagvhliunivnqyeje` | Read-only recheck: active/healthy PostgreSQL 17; 40 public tables, 2 `recursive_earth_private` tables, and 7 applied project migrations. The database also contains platform-managed `auth`, `storage`, `realtime`, and migration schemas. |
| Local persistence and offline work | `server/store.ts`, `server/backupManager.ts`, client offline sync | Local durable state remains important; the live cloud sync rollout is separately gated. |
| Deployment | Netlify site `recursive-earth-app` | Site exists, but the Netlify deployment listing returned no deploys and the project record has no published deploy ID. |
| Receipt and transaction research | Isolated test-only prototypes and dependent draft PRs | Not production-integrated or production-qualified. |

The repository README still begins with generic “Run and deploy your AI Studio app” starter text. It should be modernized only after the verified build/deployment and AI Studio source-of-truth relationship is documented; do not remove its existing bootstrap/security instructions.

## 3. Repository and application inventory

The inspected `main` tree includes:

- Core client: `src/App.tsx`, `src/main.tsx`, `src/index.css`, and `src/types/recursiveEarth.ts`.
- Desktop and sector UI: `src/components/desktop/`, including `DesktopEnvironment.tsx`, `WindowManager.tsx`, `EcosystemHubApps.tsx`, `DualEcosystemApps.tsx`, `SystemApps.tsx`, `GameSectorView.tsx`, and `RecoinEconomyView.tsx`.
- Desktop registry and state: `src/lib/desktopRegistry.ts`, `desktopWindowState.ts`, `desktopWindowActions.ts`, `useDirtySignal.ts`.
- Server: `server.ts`, `server/store.ts`, `server/backupManager.ts`, `server/security.ts`, `server/supabaseBridge.ts`, `server/supabaseSync.ts`, `server/gemini.ts`, `server/quantumEngine.ts`.
- Tests: persistence, authorization, offline sync, desktop governance, sector catalogue, Supabase contract, receipt journal/index/anchor prototypes.
- Database SQL and proposals: three root-level historical SQL files plus additive bridge/security/performance design documents under `docs/`.

The 4 December source-recovery ledger is historical. Its old desktop-module blocker was superseded by the 5 December recovery and subsequent merges; the modules are now present in `main`. Do not repeat the old missing-module finding as a current defect.

## 4. Live Supabase reconciliation

### Verified state

- Project status: `ACTIVE_HEALTHY`; PostgreSQL 17; region `eu-west-2`.
- Live schema inventory: 40 public tables and 2 tables in `recursive_earth_private`.
- RLS is enabled on the listed public and private tables. The public tables each currently have one policy in the inspected policy inventory.
- The two private RECOIN sync tables have RLS enabled but no policies; they are intentionally private/service-role-oriented and must not be given broad client policies merely to silence a linter.
- Seven migration records are present:
  - `20261205091402` — `recursive_earth_owner_auth_and_rpc_hardening_20261205`
  - `20261205091437` — `recursive_earth_child_creation_owner_scope_20261205`
  - `20261205200740` — `recursive_earth_recoin_transactional_sync_20261205`
  - `20261206130613` — `fix_child_app_delegated_access_expiry`
  - `20261206130935` — `index_child_creation_authorization_and_audit_fks`
  - `20261206131037` — `modernize_child_app_jwt_role_claim`
  - `20261206131355` — `complete_child_creation_foreign_key_indexes`
- The root registry contains exactly the canonical root and two preserved historical duplicate records described in the preservation invariants. Their recorded roles and links remain intact.
- Edge Function `recoin-private-bridge` is active at version 2 with JWT verification enabled.

### Application/cloud-sync contract

The current server contains a typed live-schema adapter in `server/supabaseBridge.ts` and `server/supabaseSync.ts`. It deliberately keeps `CLOUD_SYNC_ENABLED = false`. It expects an additive bridge contract, including `recursive_earth_sync_schema_status`, `recursive_earth_sync_records`, and `recursive_earth_sync_events`; these objects were not present in the 42-table live inventory. The current server must therefore remain fail-closed for cloud writes/hydration until the exact additive bridge migration, identity mapping, authorization, and conflict semantics are reviewed and separately approved.

The seven live migration records are not fully mirrored as versioned migration files in the inspected repository tree: the repository has three root-level historical SQL files and no conventional `supabase/migrations/` directory. Treat the live migration ledger as a separate source that must be captured and reconciled before future migration work; never recreate or reapply migration history from names alone.

Do not apply the historical `001_recursive_earth_rls.sql`, `002_recursive_earth_extensions.sql`, or `003_recursive_earth_ucre_recoin_atomic.sql` wholesale. Existing live `app_*`, `identities`, lineage, capability, resource, and governance tables must be reused where semantics match. The established direction is shared-core plus narrowly additive domain/bridge tables, not a parallel duplicate schema.

### Security and performance findings

A fresh read-only function-definition query confirms that both `is_recursive_earth_owner()` and `is_recursive_network_owner(uuid)` currently require `identities.status = 'active'`; `is_recursive_earth_owner()` is therefore already stricter than the older 4–5 December proposal text, which said the live helper lacked this predicate. `is_recursive_network_loan_owner(uuid)` delegates to the network-owner helper. This supersedes that earlier finding. The linter still flags authenticated execution of four `SECURITY DEFINER` functions, so the remaining review is about intended exposure, exact caller scope, grants, RLS dependencies, and `create_child_app` behavior—not blindly adding the already-present active-status predicate.

Current Supabase issue inspection reported:

1. Leaked-password protection is disabled.
2. Four `SECURITY DEFINER` functions are executable by `authenticated`: `create_child_app(...)`, `is_recursive_earth_owner()`, `is_recursive_network_owner(uuid)`, and `is_recursive_network_loan_owner(uuid)`. Metadata confirms empty `search_path` settings and explicit `EXECUTE` ACLs for `authenticated`. The inspected `create_child_app` body checks canonical-root membership, active parent status, autonomy limits, active owner/delegated access, and descendant-creation permission. Owner/network helper bodies also check active identities. These grants may be intentional where RLS predicates or authenticated RPC callers depend on them; inspect call paths and tests before changing grants. Do not blanket-revoke.
3. Two private RECOIN sync tables have RLS enabled and no policies. Read-only SQL confirms the schema grants `USAGE` only to `service_role` (not `anon` or `authenticated`), and both tables' relation ACLs grant access only to `service_role` plus the database owner. This supports the private/service-role design; preserve it and do not add client-facing policies merely to silence the linter.
4. 51 unindexed-foreign-key findings and 13 unused-index findings were returned by the current linter snapshot. Prioritize from measured workload and query plans; do not add or drop indexes blindly.

The active `recoin-private-bridge` Edge Function authenticates the bearer token, checks Owner status, and uses a service-role client to call the snapshot RPCs. Its current source was inspected in Supabase but is not represented under a conventional `supabase/functions/` source path in the repository tree. This is source-control drift: before modifying or redeploying it, capture the exact live source in a review branch, compare it with migrations/RPC contracts, review its wildcard CORS policy and input-size validation, and add a reproducible deployment manifest. Do not redeploy as part of this audit.

The live `commit_recursive_earth_recoin_snapshot` and `read_recursive_earth_recoin_snapshot` RPCs are `SECURITY INVOKER`, have an empty search path, and their execute ACL is limited to `service_role` (not `authenticated`). This is consistent with the Edge Function's server-side service-role call path; preserve that boundary when source-controlling or reviewing the function. The Edge Function currently passes the Supabase Auth UUID (`user.id`) as `p_actor_local_id`, while the application bridge separately resolves Auth UUIDs to internal Recursive Earth identity UUIDs. The database column is text with no FK, so confirm the intended identifier semantics before changing it or relying on it for cross-system audit joins. The function also uses wildcard CORS and checks `raw.length` rather than UTF-8 byte length for its 10,000,000-unit request cap; review origin allow-listing once the real application origin is established and use byte-accurate request-size validation in a separately reviewed update.

## 5. GitHub workstream reconciliation

The repository has a large set of parallel branches and draft PRs. Their status must not be conflated with completed or merged application functionality.

### Important integration candidates

| PR | Scope | Current disposition |
|---:|---|---|
| #158 | Main reconciliation: persistence hardening, offline sync, UI/design changes | Draft, open, unmerged; previously passed its recorded CI run. Candidate integration base, not a release. |
| #149 | Backup publication/recovery and persistence hardening | Draft, open, unmerged; latest head `3f6c85cf101dfc614f58f76142a0a10946c7494e`, two recorded CI runs successful. W1 remains incomplete; AT-152 (replay after processed-ID eviction/current-revision behavior) remains open alongside the broader persistence caller/audit matrix. |
| #159 | Durable receipt archive, writer lock, pinned-directory and path-race prototypes | Draft, open, unmerged; latest head `3d53de7efc52c228b26b03c8972937f14f60ac19`. Run #1427 passed all four jobs; 290 tests passed, including PINNED-FS-05 after correcting its invalid dot-prefixed fixture name. |
| #179 | Trusted directory-chain traversal and pinned no-clobber publication | Draft, open, unmerged; latest head `2bc09a9f9a2c183a32d5b6667703dd06daca0272`. Run #1469 passed all four jobs and 298 tests (0 failed, 0 skipped); PINNED-CHAIN-01..05 and PINNED-FS-06..08 passed. Adds staged regular-file publication via same-filesystem hard links that fail with `EEXIST` instead of replacing existing destinations. Linux/`/proc/self/fd` test adapter only; native `openat2`/`renameat2`, ACLs, mount namespace, and Windows remain unqualified. |
| #160 | Test-only bounded receipt index v2 and schema/cache hardening | Draft, open, unmerged; head `11d0f4ca57b0f56b49af34d89c9acd7419e43cc1`. Latest run #1414 passed all five jobs. |
| #165 | Test-only streaming receipt archive compaction | Draft, open, unmerged; based on an earlier #160 commit. Its source CI passed, but its new test file was not included in the standard test script. |
| #177 | Reconciles bounded streaming receipt archive and index integrity tests onto the latest index suite | Draft, open, unmerged; head `1cc8b67353f033474b78b69d541feee8d1e43586`. Run #1422 passed all five jobs, including 10k/100k/1m RSS/heap benchmark: 288 tests, 287 passed, 0 failed, 1 skipped. BRI-24 proves corrupted index-hash bytes cannot hide a journal-authoritative receipt (miss falls back to bounded journal scan). BRSA-01..11 passed. Sampled peak RSS/heap: 146.9/47.3 MB at 10k, 174.9/53.4 MB at 100k, and 288.3/99.6 MB at 1m; structural bounds: 128 buffered records, 8 merge readers, 8 retained run paths, 64 KiB read chunks. |
| #178 | Project-wide consolidation register, README standardization, and live Edge Function reference capture | Draft, open, unmerged; latest fully verified snapshot `eeb7bbda646248be08fdbc259d85b37b42b03fae`. CI runs #1461 and #1483 passed. Documentation/reference capture only; no live platform mutations. |
| #180 | Bounded multi-segment compaction, exact external duplicate validation, and backup/restore recovery | Draft, open, unmerged; latest head `9dcb9c849b01b54962f71310c2fcaafac3436f85`. Run #1459 passed all four CI jobs: 305 tests passed, 0 failed, 0 skipped. Adds manifest v3 base/delta tracking, 8 MiB/10k-row segment limits, 20k segment-ref/4 MiB manifest caps, bounded sorted duplicate runs (full canonical identity tuples, fan-in <=8, 1 MiB chunk budget), private OS-temp scratch, staged multi-segment backup publication and retryable restore; ARCHIVE-SEG-01..06, ARCHIVE-SORT-01..04, ARCHIVE-BACKUP-01..05. |
| #181 | Pinned-directory integration for durable archive operations | Draft, open, unmerged; stacked on #180; head `ef38328db2542b4f293eb52a600a3e27b50659d1`. Run #1474 passed all four CI jobs: 306 tests passed, 0 failed, 0 skipped. ARCHIVE-PINNED-01 exercises append, lookup, compaction, export, and restore after ancestor substitution, confirming the archive root remains anchored through the Linux `/proc/self/fd` descriptor. Backup source and destination directories are not yet pinned. |
| #174 | Durable security incident, audit, isolation, and expiry transaction boundaries | Draft, open, unmerged; run #48968823174 passed four jobs and 241 tests. |
| #175 | Isolated durable receipt journal and recovery model | Draft, open, unmerged; run #48965527666 passed four jobs and 236 tests. |
| #176 | Synthetic database-authority contract tests | Draft, open, unmerged; run #48968194089 passed four jobs and 241 tests. |

Additional open work includes offline acknowledgement identity/revision hardening, partial HTTP 409 recovery, account-scoped offline queues, backup-failure gates for Owner governance/RECOIN/Creation Registry/IP protection, checkpoint reconciliation, and earlier recovery cycles.

### Integration rules

- Treat `main` as the canonical source baseline; each draft branch is a proposal, not an installed capability.
- Integrate in dependency order, preserving parent/base lineage and comparing exact changed files before copying or rebasing.
- Do not merge all open PRs or treat a green CI run on one branch as validation of another branch.
- Keep test-only prototypes outside production imports and routes until their independent qualification and a separately approved production design.
- Add every new test-only prototype to an executed CI command; a test file existing in a PR is not evidence it ran.
- Preserve each PR's known limitations and failure cases in a central remediation register.
- Keep W1 open until the complete store/route/audit/backup/recovery scope has evidence-backed exit criteria.

## 6. Receipt, archive, and transaction engineering direction

The latest receipt-index v2 prototype stores full transaction IDs alongside hashes, distinguishes true duplicate IDs from hash collisions, validates UTF-8 byte limits within the prototype only, and falls back to the authoritative journal on an index miss. This prevents a corrupted index hash from silently hiding a journal-authoritative receipt, at the cost of O(n) negative lookup fallback.

Latest CI run #1414:
- Persistence and authorization tests: passed.
- Production build: passed.
- Canonical application/server TypeScript: passed.
- Server/test TypeScript: passed.
- Bounded receipt index RSS/heap benchmark (10k, 100k, 1m): passed.
- Index suite: 34 passed, 0 failed.
- One-million-record sampled peak: approximately 291 MB RSS and 100 MB heap; structural bounds were 128 buffered records, 8 merge readers, 8 retained run paths, and 64 KiB read chunks. These are Ubuntu/Bun prototype measurements, not production capacity guarantees.

The streaming archive prototype adds bounded external duplicate validation and staged multi-segment compaction. It must be run by CI on the latest index base before being accepted. It does not yet establish OS-level parent-directory race protection, hostile lock-path protection, cross-platform durability, authenticated anti-rollback, or database atomicity.

### Production local-reconciliation vs. cloud-authority gap

A read-only source comparison on the inspected `main` baseline found these exact differences:

- `server/store.ts::reconcileOfflineMutations` uses `processed_tx_ids` as a bounded 2,000-entry recent-ID list. A retained ID is treated as idempotent without comparing a canonical actor/payload/endpoint/method/base-revision identity. Once an ID is evicted, replay may no longer be recognized by this guard. This is the open replay/eviction class tracked in the persistence hardening work; do not treat the recent-ID list as a durable receipt ledger.
- For the supported offline descendant-create/evolve mutations, the local business mutation and processed-ID update are persisted through the local store writer. The batch-level `OFFLINE_SYNC_RECONCILED` audit event is recorded afterward, as a separate operation. A local disk failure rolls back in-memory state and returns an error, but there is no atomic local business-state + durable receipt + audit transaction.
- `server/supabaseSync.ts` syncs entity projections and audit events, not a general receipt/transaction authority. `CLOUD_SYNC_ENABLED = false`; cloud writes and hydration remain fail-closed.
- `server/supabaseBridge.ts` has a revision-checked JSONB projection write and append-only audit-event helper. Its expected bridge relations and identity-resolution RPC are absent from the live schema inventory, and these helpers do not atomically commit a business mutation with a transaction receipt and audit record.
- The live `commit_recursive_earth_recoin_snapshot` RPC provides a useful domain-specific atomic snapshot/revision/idempotency boundary for RECOIN. It is not a general transaction-receipt API covering descendant/business state, receipt, audit, and outbox in one authoritative database transaction.
- The local receipt archive prototype's manifest can be authoritative for which local replica files are visible, but it cannot establish global transaction completion. Only the accepted Supabase/PostgreSQL authority path can do that once a reviewed production transaction contract is implemented.

Therefore the exact production gap is not simply “add a receipt table.” It is to define and test the transaction envelope, actor/identity mapping, canonical payload digest, durable idempotency key, business-state mutation, receipt, audit/outbox, concurrent submission behavior, acknowledgement recovery, and local replica checkpoint/rebuild as one database transaction. PR #176 is an isolated synthetic contract, not evidence that this production transaction already exists.

### Required next qualification gates

1. Run PR #177's new streaming archive tests in the normal persistence suite and resolve every failure.
2. Add explicit failure-injection tests for parent-directory substitution, destination replacement, restore interruption, compaction interruption, and directory-sync failure.
3. Keep path-race claims bounded to the actual OS primitive. The older `openPinnedDirectory` helper pins one opened directory but follows symlinked ancestors; PINNED-FS-04 demonstrates this. PR #179 adds descriptor-relative traversal from `/` with `O_DIRECTORY | O_NOFOLLOW`, owner/mode checks, and PINNED-CHAIN-01..05 threat/limit tests. It also adds `publishNoReplace` for staged regular files via same-filesystem hard-link creation, preserving an existing destination with `EEXIST`; the caller must fsync the staged file and sync the directory. This is not a directory rename primitive and does not replace native `openat2`/`renameat2(RENAME_NOREPLACE)`. Extended ACLs, mount-namespace attacks, and Windows reparse points remain unqualified. Node path checks and final-component `O_NOFOLLOW` alone do not secure ancestor directories against replacement races.
4. Qualify cross-process locking with an OS-held descriptor lock or an explicitly limited adapter; do not automatically steal stale locks.
5. PR #180 qualifies bounded multi-segment output, external sorted duplicate validation using full canonical identity tuples, private OS-temp scratch, manifest v3 base/delta behavior, staged backup publication, multi-segment restore retries, and directory-sync uncertainty. PR #181 adds a test-only pinned-root integration for append, lookup, compaction, export and restore after ancestor substitution. Remaining archive work: separately pin backup-source and backup-destination directories; qualify OS-temp orphan reclamation, cross-platform/native `openat2`/`renameat2` primitives, and production-path integration.
6. Compare the synthetic database-authority contract with the actual local receipt, server reconciliation, Supabase RPC, and live schema contracts before any production integration.
7. Preserve the Owner-approved authority decision: Supabase/PostgreSQL is authoritative for receipts; the local append-only archive is a bounded derived replica/cache. Offline receipts remain visibly pending and must never be presented as globally committed until the authoritative database transaction is confirmed. This is an accepted architecture decision; production schema changes, sync activation, and deployment remain separately gated.

### Accepted receipt-authority decision

The Owner selected option 2 on 12 December 2026: Supabase/PostgreSQL is the authoritative receipt and transaction-commit authority; the local append-only archive is a bounded derived replica/cache. A local offline receipt is pending only and must not appear as globally completed. The synthetic database-authority contract tests are intended to qualify atomic receipt/audit/business-state commits, idempotent recovery after ambiguous acknowledgements, concurrent duplicate submissions, checkpoint rebuild, and offline pending fencing. The architecture choice is accepted; production integration is not yet implemented or approved for activation.

## 7. Netlify and Google AI Studio coordination

### Netlify

- The existing site is `recursive-earth-app`; a fresh Netlify project lookup confirms the site exists but has no published deploy ID, and the deployment listing returns no deploys or active deployment. Its current site record has no SSO/password access gate configured. Do not create a preview or production deploy until the Owner explicitly authorizes a non-production preview and the app's server/storage architecture is qualified.
- A prior read-only Netlify Agent Runner inspection confirmed the site is an unconfigured shell: no GitHub repository/provider link, no production branch/build command/publish directory, no `netlify.toml`, and no project/team environment variables configured for it. Its Netlify working copy contains only an empty initial commit. No other Netlify project on the account is linked to this GitHub repository.
- The current Express server starts itself with `app.listen(...)` and serves the Vite build, so Netlify's long-lived Netlify Server (Early Access) is a plausible hosting adapter to evaluate; a static-only `dist` deployment would omit the API. Netlify Server requires Node.js 24+ and the required CLI, while the current project has not been qualified on that runtime.
- The server also depends on local durable state and backup files. A serverless/hosted deployment must not assume ephemeral instance storage is durable or globally shared. Establish a durable storage and single-authority model first; do not add Netlify Blobs/Database as a second authority or enable Supabase writes without an approved migration/adapter plan.
- Do not create a replacement site, publish, or change environment variables as a substitute for missing repository linkage.
- A prior Netlify Agent Runner task, “Implement durable autonomous completion agent for Recursive Earth app,” is waiting for its separate GitHub OAuth authorization in the Netlify dashboard (`await_input`). No branch, PR, or preview has been created by that run yet. The ChatGPT GitHub connection does not automatically authorize Netlify's own service connection.
- Its task brief is bounded to read-only discovery first and a review branch/draft PR; production Supabase remains read-only, no merge or production deployment is allowed, and protected roots/`re_descendants` are off-limits.
- Because the standing project boundary prohibits deployment, do not let the run create a Netlify preview until the Owner explicitly authorizes a non-production preview. Production deployment remains prohibited. If/when authorized, connect GitHub through the run dashboard and verify its resulting branch/PR against this register; do not assume the agent is running while its state is `await_input`.

### Google AI Studio

- The repository README references existing AI Studio app `1761c73c-83ae-4c41-a14a-bd651035ef07`.
- A Google sign-in connection has been initiated for the owner; it is not yet confirmed complete in this snapshot.
- After connection, compare the AI Studio app's source/import relationship with GitHub `main`, inspect its configured model/provider and secret references without exposing secret values, and document the authoritative source direction. Do not create a second app or overwrite either source tree.
- If AI Studio cannot provide a supported automated sync, use a documented, reviewable GitHub import/export process and show provider status as unverified until proven.

## 8. Master Blueprint consolidation

The following approved architecture additions remain part of the Master Blueprint and must not be dropped during technical consolidation:

- Universal Architecture and Systems Coordination Office: function-first capability registry, inventory, dependency/impact mapping, duplication controls, justified redundancy, and traceable decisions.
- Universal Data Governance and Interoperability Authority: authoritative data sources, stable IDs, provenance, lineage, versioning, reconciliation, and cross-sector interoperability.
- Owner Command and Oversight Centre: unified view of identities, authority, sectors, descendants, AI, integrations, businesses, security, audit, health, and releases.
- Dual Validation Framework: separate internal validation and independent external validation with scope, evidence, date, limitations, validator, and status.
- Global Business Intelligence and Ecosystem Engine.
- Universal Business Ecosystem and Sustainability Sector with consolidated ecosystem profit/loss, separate liquidity monitoring, connected business cycles, and self-management intelligence.
- Offline-first durable local storage, queued writes, reconnect synchronization, conflict handling, and clear pending/committed states.
- RECOIN governance, verified-loved-one workflows, consent, Owner authorization, auditable accounting, and rewards only for independently validated value/outcomes.
- Worldwide multilingual operation and sector-wide internal validation with external validation where appropriate.
- Personal verification tiers Basic, Standard, Enhanced; WILL/AFEKAYE Novice, Amateur, Professional modes; and the broader Medical/Hospital/Pharmaceutical/Organic Medicine architecture.

### Original ecosystem architecture and retained requirements

The original project vision remains a unified ecosystem, not a collection of unrelated replacement apps:

- A unified **POSITIVE / NEGATIVE / BALANCE** functional model, universal OS intelligence, and a contained alternate desktop environment.
- Non-destructive, authorized OS reverse engineering and interoperability across desktop, mobile, server/cloud, embedded, virtualized, and hardware environments. Clearance, reference attestation, and Owner authorization remain mandatory; no unauthorized access or destructive testing.
- A Social Intelligence & Connectivity Hub; Owner Creation Registry; modular billing; a curated sector catalogue and global “world/universe buyable” discovery experience; and a future VOTE app. The sponsorship-intelligence component is intended to sunset rather than expand.
- Owner Authority over users/loves, permissions, sectors, descendants, AIs, integrations, commercialization, sharing, exports, architecture, releases, and security. Enforce permissions server-side. External sharing and commercialization remain off by default.
- Existing module history includes Owner Authority (Love/Steward/Restricted governance and policy controls), Descendant Forge (identity, owner, lineage, generation, access, version, and export restrictions), Quantum sector (1–6 qubit state-vector simulation and Qiskit export strategies), Reverse Engineering (clearance/reference attestation), AFEKAYE owner-only AI workflows, and offline synchronization. These modules are present in the project history/repository; this consolidation did not requalify every UI path or permission edge.
- Physical QPU connectors such as IBM Runtime and Amazon Braket remain disabled unless both global and per-user Owner capabilities explicitly permit them. Simulators and export strategies do not imply hardware execution.
- AFEKAYE remains Owner-only. Earlier project configuration referenced `gemini-4-hydrogen` at high thinking level; reverify the model ID and current Google AI Studio/API availability before any production release.
- Global multilingual and country operation, with language/culture accessibility and local context across all sectors.
- Personal Verification has exactly three tiers—Basic, Standard, Enhanced—with transaction limits at each tier; Owner authorization and consent are separate controls.
- WILL/AFEKAYE modes are Novice, Amateur, and Professional. The intended persistent sun-like human avatar must support hide, undo, mute, and explanatory motion without disrupting core work.
- RECOIN includes ecosystem transfers, borrowing/lending, consolidated accounting and limits, and a Verified Loved Ones Network only after privacy-preserving verification, explicit consent, and Owner authorization. Rewards require verified defensive value/outcomes.
- The Universal Positive Values Framework is a constitutional layer: dignity and rights, fairness, accessibility, language/culture, transparency, accountability, and responsible governance.
- The Medical Sector is global: Hospital flagship with all departments and patient-care pathways (qualified external clinician or Recursive-qualified clinician), advanced simulation/research, Pharmaceutical and Organic Medicine, local ingredients, and a translation unit. Do not restrict this architecture to Nigeria or Africa.
- Global Business Intelligence & Ecosystem Engine and the Universal Business Ecosystem & Sustainability Sector include connected business cycles, consolidated ecosystem profit/loss, separate liquidity monitoring, self-management intelligence, and quantum experiments.
- Every sector supports internal validation and an external-validation option where appropriate, with the dual-validation evidence model described above.
- Intended release channel remains `2.4.0-sovereign`; release readiness must be proven rather than inferred from a version label.
- The Game sector component exists in the repository, but an earlier UI review reported it was not visible in the desktop. Its current visibility and launch path remain an explicit re-verification item.

These are blueprint requirements, not claims that all corresponding modules are currently implemented or externally certified. Real-world medical, financial, legal, and safety functions must retain qualified professional review and applicable regulatory requirements.

## 9. Consolidated status vocabulary

Use one status model in future reports and dashboards:

- **Implemented — verified:** present in the canonical branch/runtime and supported by reproducible tests or platform evidence.
- **Implemented — partial:** some paths work; explicit gaps remain.
- **Prototype — isolated:** test-only, not imported into production.
- **Design approved:** architecture/requirements accepted, implementation not yet established.
- **Blocked:** a named dependency, approval, source artifact, platform connection, or failed test prevents progress.
- **Unverified:** evidence is missing, stale, or insufficient.
- **Not started:** no implementation evidence found.

Every finding must include evidence, root cause, a safe fix if authorized or a technically actionable alternative, dependencies/approval gates, acceptance criteria, and next action. Do not report completion percentages without measured denominator and evidence.

## 10. Immediate execution order

1. Finish and review PR #177 CI; correct the test harness if it exposes failures.
2. Complete the streaming receipt/archive and parent-directory race qualification as isolated prototypes.
3. Reconcile PR #149/#158 persistence and integration work against current `main`, then map dependent PRs by exact base/head ancestry.
4. Complete the local receipt, offline queue, and synthetic database-authority comparison against the live Supabase schema and RPCs.
5. Prepare a minimal additive Supabase bridge migration and security remediation plan for review only; keep cloud writes disabled until separately approved.
6. Capture the live Edge Function source and add a controlled source/deployment manifest to GitHub after exact comparison.
7. Complete Netlify GitHub authorization, verify repository linkage/build settings, and produce review previews only after a safe branch is selected.
8. Complete Google AI Studio connection and source-of-truth reconciliation. No dedicated Google AI Studio connector is currently available in this workspace; the repository has a Gemini server integration, but live API-key validity, model availability, quotas, and deployed environment settings must be verified through the Owner's Google AI Studio account before release.
9. Maintain one consolidated project register and update it after every verified integration; retain historical records and superseded findings with clear supersession notes.

**Current release posture:** no production deploy, no database mutation, no PR merge, and no W1 completion claim. The next safe implementation focus is the isolated streaming archive test integration and its full CI qualification.

---

## 11. Supplemental Agent 2 re-read — 12 December 2026, 16:00 WAT

This section supersedes earlier status statements where this checkpoint has newer evidence. It is additive; it does not erase the historical snapshots above.

### Agent 2 / Netlify execution state
- Re-fetched Agent Runner run `6b1a9495588302a8665fa22a`: state **interrupted**, activity idle, `interruptReason=credit_reserve`; last task was a Bun install/test command. No result, PR, or preview URL was produced. Earlier wording that this same run was waiting for GitHub OAuth authorization is stale and superseded.
- Netlify project `recursive-earth-app` exists (site ID `539b7356-3083-46fc-aae7-3b4dfac42310`), but the latest read-only deployment listing returns no deploys and no active deployment. Do not describe the app as deployed or the Agent 2 worker as active.
- No new Agent Runner run was started in this checkpoint. A fresh/follow-up Agent Runner execution consumes Netlify AI credits and is separately gated; do not retry an exhausted credit path or alter billing/credentials to bypass it.

### GitHub current baseline and open work
- Latest commit search confirms `main` remains at `a58535c85d0888ca79ce941eb4922bb3d4f6c868` (11 December 2026), with sector-catalogue and EARTH Heritage theme work present on main.
- PR #127 remains an open Draft evidence snapshot, not a live dashboard. PR #136 (Agent 2 offline-acknowledgement validation) remains open Draft. PR #158 remains an open Draft integration candidate (304 commits, 15 files) and must be reviewed as a combined candidate, not treated as merged.
- PR #178 remains open Draft; its consolidation document is a coordination artifact, not production integration. PRs #180/#181 remain open Draft test prototypes. PRs #190/#191 remain open Draft descriptor-lifecycle/syscall-fault prototypes.
- The repository search returned 100 open PR results at the configured result limit; this is a lower bound, not a verified total. The large draft inventory requires dependency/base/head ancestry mapping before any integration.
- PR #191 latest head after its second commit is `53798fcdcc715918a23349cd46941c31702c89c0`. No GitHub Actions workflow run was returned for that exact head in the checked push/pull-request event lookups. The local test assertions recorded in its PR body must not be represented as repository CI evidence.

### Supabase read-only recheck
- Project `nekhagvhliunivnqyeje` is `ACTIVE_HEALTHY`, PostgreSQL 17, region `eu-west-2`.
- Schema inventory: 40 public tables and 2 `recursive_earth_private` RECOIN tables; RLS is enabled on all 42 inspected tables. The two private tables have no RLS policies, and their comments/ACL review identify them as server-only. Preserve that boundary; do not add client policies just to silence a linter.
- Seven applied migrations remain present, latest `20261206131355` (`complete_child_creation_foreign_key_indexes`).
- Current `get_issues` security check reports: leaked-password protection disabled; four authenticated-executable `SECURITY DEFINER` functions (`create_child_app`, `is_recursive_earth_owner`, `is_recursive_network_owner`, `is_recursive_network_loan_owner`); and two private tables with RLS enabled/no policies. These are review findings, not authorization to change grants, functions, Auth settings, or RLS.
- Current `get_issues` performance and health checks returned no findings. Earlier 51-unindexed-FK and 13-unused-index counts were not reproduced by this current check; retain those earlier counts as historical/stale observations, not as confirmed current findings and not as proven resolved.
- No SQL, migration, Auth/RLS, database, or production-data changes were made.

### Google AI Studio / Gemini connection status
- Main contains a server-side `@google/genai` integration in `server/gemini.ts`, reading `GEMINI_API_KEY` from server environment and requesting model `gemini-4-hydrogen` at `ThinkingLevel.HIGH`. This verifies source-code integration only.
- The repository README references AI Studio app `1761c73c-83ae-4c41-a14a-bd651035ef07`. This workspace exposes no Google AI Studio connector; live account sign-in, project import/sync, key validity, model availability, quota, and deployed environment configuration remain unverified. Do not claim AI Studio synchronization or successful live model invocation.

### Standardization findings still open on main
- Main README still contains generic “Run and deploy your AI Studio app” starter wording and npm instructions. PR #178 proposes a project-specific README, but remains Draft/unmerged.
- Main `package.json` still identifies the package as `react-example` version `0.0.0`; treat package metadata and operational documentation as standardization candidates, not proof of application failure. Review package naming, runtime/lockfile commands, Netlify hosting requirements, and secret configuration together before changing them.

### Revised immediate queue
1. Keep the Netlify Agent 2 run marked interrupted/credit-blocked; continue independent read-only and GitHub-based verification without retrying exhausted credits.
2. Finish dependency mapping and exact-head CI review for the open integration candidates, especially #136, #149, #158, #177, #180, #181, #190 and #191. Do not bulk-merge.
3. Keep PR #191 test-only and add it to an executed CI workflow before claiming CI qualification; first harden bounded waits and thread-creation cleanup.
4. Continue the archive-source/export-destination pinning gap and cross-platform limitations as explicit test-only work.
5. Review the current Supabase security findings against exact function definitions, ACLs, callers and role tests; retain production read-only until a separately approved remediation plan exists.
6. Verify the Google AI Studio account/import path through an available owner-authorized Google session or documented manual export/import; do not invent connector access.
7. Update the Owner dashboard only from timestamped evidence with source freshness. Keep the overall project percentage unquantified until a complete launch-scope denominator and evidence model are established.

**Checkpoint boundary:** no merge, production deployment, SQL/migration/Auth/RLS changes, production data writes, secret changes, protected-root changes, or `re_descendants` modifications.

## 12. CI and probe follow-up — 12 December 2026, 16:05 WAT

This follow-up supersedes the provisional CI statements in Section 11 where newer run evidence is available.

### Consolidation PR #178
- Updated document head: `152a52d8a32852122b8816a13d6997383d0a9ddc`.
- Exact-head workflow runs #1489 (`48994877886`) and #1496 (`48994877895`) are now **completed successfully**.
- Run #1489 passed its typecheck/build job, including existing hardening regression tests, TypeScript validation, focused server/registry validation, and production build.
- Run #1496 passed server/test TypeScript, canonical application/server TypeScript, persistence/authorization tests, and production build.
- This verifies the documentation branch at that exact commit only; PR #178 remains Draft/unmerged and no platform mutation occurred.

### Descriptor fault-injection PR #191
- Commit `53798fcdcc715918a23349cd46941c31702c89c0` had three successful Actions workflows: Linux descriptor-relative syscall probe, Linux directory descriptor lifecycle probe, and the full Recursive Earth verification suite. Those workflows did **not** compile or execute the newly added `dirfd_syscall_fault_probe.c` file; the green run was not sufficient to claim that new source was CI-tested.
- Follow-up changes on PR #191 add five-second bounded condition-variable waits, explicit initialization/thread-creation failure cleanup, and CI steps to compile and run the new probe plus AddressSanitizer/UndefinedBehaviorSanitizer execution.
- Latest PR #191 head is `1ac6b137eb17d3fcd167cab2f0a9b949f8510db2`; it now changes the native probe and `.github/workflows/linux-dirfd-lifecycle-probe.yml`.
- Local strict compile/run, 300 lifecycle cycles, AddressSanitizer/UndefinedBehaviorSanitizer, and ThreadSanitizer passed in the isolated development container. The workflow for the new exact head has not yet been returned by GitHub Actions; mark the new CI wiring as **awaiting exact-head CI**, not complete.
- The test shim returns deterministic EIO/EBADF at the syscall-wrapper boundary. This does not prove that the kernel itself generated those errors. The successful case calls real `fstatat`.

No production integration is implied by these test-only probes. PR #190/#191 remain Draft/unmerged, and all protected-data and production boundaries remain in force.

## 13. Exact-head CI closure — 12 December 2026, 16:06 WAT

The previously pending CI checks have now completed successfully.

### PR #191 latest head
Exact head `1ac6b137eb17d3fcd167cab2f0a9b949f8510db2`:
- Run #1498 (`48995127775`): Recursive Earth verification — passed persistence/authorization tests, server/test TypeScript, canonical application/server TypeScript, and production build.
- Run #8 (`48995127780`): Linux directory descriptor lifecycle — passed. Job steps explicitly compiled the new `dirfd_syscall_fault_probe.c`, exercised its bounded fault-injection cycles, compiled the ASan/UBSan variant, and ran the sanitized probe.
- Run #11 (`48995127803`): Linux descriptor-relative syscall probe — passed.
- Local ThreadSanitizer also passed. TSan is a local result, not a GitHub Actions step.
- This closes the exact-head CI gap for the isolated probe. It does not convert the test harness into production archive integration or prove arbitrary kernel-originated EIO behavior.

### PR #178 latest head
Exact head `4d6f2d6333253450c1e57de0c4a1ee316257f104`:
- Run #1490 (`48995182709`) and run #1499 (`48995182984`) completed successfully.
- The runs cover documentation/hardening regression tests, TypeScript validation, persistence/authorization tests, and production build.
- PR #178 remains Draft/unmerged; successful CI is branch evidence, not production integration.

**Current state:** PR #178 and PR #191 have successful exact-head CI at the SHAs above, remain Draft/open/unmerged, and require review. No deployment, database mutation, or protected-data change occurred.

## 14. Latest consolidation-head CI closure — 12 December 2026, 16:07 WAT

Latest document head `a35748228c0fc93e2df444397ecfffaa3f2cb5d5` is now verified:
- Run #1491 (`48995283170`): typecheck-and-build job passed, including hardening regression tests, TypeScript validation, focused server/registry validation and production build.
- Run #1500 (`48995283146`): persistence/authorization tests, canonical application/server TypeScript, server/test TypeScript and production build all passed.
- PR #178 remains Draft/open/unmerged. These checks qualify the documentation/consolidation branch only; no merge, deploy or live platform mutation occurred.

## 15. Backup directory-fsync classification review — 12 December 2026, 16:10 WAT

Independent review of PR #158's backup/persistence diff found that both `server/backupManager.ts::atomicWriteFile` and the `server/store.ts` rollback helper treated `EBADF` and `EISDIR` as unsupported directory-fsync errors. These codes can signal descriptor misuse or unexpected filesystem conditions and should not silently bypass the durability check.

- Stacked Draft PR #192: https://github.com/afekaye/Recursive-earth-/pull/192
- Base: PR #158 head `20cfe775081f5cb80da7beb2705c0d6b03fc2d2e`.
- Proposed fix: tolerate only `EINVAL`, `ENOTSUP`, and `EOPNOTSUPP`; propagate `EBADF`/`EISDIR` so the caller fails closed and attempts the existing exact-file rollback.
- Added regression cases inject EBADF/EISDIR at the directory-fsync boundary and assert primary/last-good bytes and in-memory preference state remain unchanged; a separate EINVAL case records the explicit portability exception.
- PR #192 head `c6d83f68fe758a4eb8eb876046b614643d3eb5f9`; exact-head CI has not yet been returned. Do not mark this fix verified until CI passes.

### Adjacent backup-memory limitation
The inspected `createBackupBundle` serializes the full state and compresses it in memory before checking the 128 MiB plaintext and 64 MiB compressed limits. The limits reject oversized artifacts after allocation; they do not bound peak serialization/compression memory. Keep this as a separate open finding requiring bounded streaming serialization/compression and failure-injection tests. It is not included in PR #192.

## 16. Canonical progress ledger and Google sign-in handoff — 12 December 2026, 16:10 WAT

- Re-read the durable 500-cycle ledger branch `docs/recursive-earth-500-cycle-ledger-2026-12-06`, blob `8d828ca0efa705434e76dbaeb6ff6cfc5d3621aa` (937,285 characters).
- Canonical accepted count remains **162/500**; last accepted numbered cycle remains **219**. Later Cycles 220–295 are supplemental/prototype records pending sequential historical reconciliation and are not automatically accepted because a branch or CI run exists. Do not add or renumber cycles to inflate progress.
- This ledger ratio is a count of accepted historical records, not an overall Recursive Earth development-completion percentage.
- A Google sign-in handoff card has been initiated for the Owner to connect Google in the browser. It is not yet saved/connected. Once the user completes and saves the sign-in, inspect the referenced AI Studio app through that browser session. This does not itself verify the API key, model availability, quota, or deployed integration.
- No Google credentials or secrets were requested or stored in source control.

## 17. Supabase JWT integration reconciliation — 12 December 2026, 16:14 WAT

Independent review of PR #158 found its direct Supabase JWT fallback still used email-based local account selection (`getUserByEmail`) and a hash of the complete access token as the revocation key. This differs from the reviewed PR #118 design and leaves two important gaps: canonical identity binding and stable revocation across access-token refreshes.

- Stacked Draft PR #193 ports the PR #118 design onto PR #158's current integration head: verified `getUser` + `getClaims`, matching `sub`/non-empty `session_id`, a stable hash of Auth UUID + session ID, canonical internal identity resolution through `resolve_recursive_earth_sync_identity`, and local user lookup by internal ID in both API auth and Owner archive paths.
- PR #193 head: `ab94d4730a1d32e1b4d3cc8fdf70d3a37a3b231c`; Actions run #1504 is queued at this checkpoint. No CI pass is claimed yet.
- The live Supabase project does not currently expose the required identity resolver RPC. PR #193 therefore fails closed for direct Supabase JWT authentication until a separate least-privilege migration and real database integration test are reviewed and Owner-approved. No migration is included or applied.
- The primary React AuthGate currently uses local `/api/auth/login`; this finding applies to direct Supabase JWT clients and the Owner project-archive fallback.
- PR #192's exact-head run #1502 (`48995724544`) passed all four application test/typecheck/build jobs for the directory-fsync classification fix. PR #192 remains Draft/unmerged.

### Current branch-verification status
- PR #178 head `bad3d35cbe6a716a82a2cf91515eb25af0b5f470`: runs #1493 (`48995809248`) and #1503 (`48995809249`) passed. A subsequent documentation-only commit may still require a new exact-head run.
- PR #191 head `1ac6b137eb17d3fcd167cab2f0a9b949f8510db2`: exact-head CI passed, including compilation/execution of the new fault-injection probe and ASan/UBSan.
- PR #192 head `c6d83f68fe758a4eb8eb876046b614643d3eb5f9`: exact-head CI passed.
- PR #193: queued; pending.

All four remain Draft/open/unmerged. CI evidence is branch evidence only; no production integration, deployment, database mutation, or protected-data change is implied.

## 18. PR #193 CI failure analysis and correction — 12 December 2026, 16:15 WAT

The first exact-head CI run for PR #193 (`48996149845`, run #1504) failed. The failure was traced to an existing hardening test that still imported the removed `getSupabaseSessionRevocationId` helper from `server/security.ts`. The new implementation moved revocation identity to the stable Auth UUID + verified Supabase `session_id` helper in `server/supabaseSync.ts`.

- Updated `ws1_ws2_hardening.test.ts` to import `createSupabaseSessionId` and test that refreshes in one session share a key while different sessions/users do not.
- The first failed run's application build passed; TypeScript validation and test execution failed on the stale import. The new direct-auth tests themselves passed before the legacy test module failed to load.
- Corrected head: `b640b50aa1d1fc3c5d81d7b13bd33e42b0495ce8`.
- Exact-head Actions for the corrected SHA have not yet been returned; do not claim the correction is verified until a fresh run passes.

This is an example of why the integration lane checks the complete combined test suite rather than relying only on the newly added test file.

## 19. PR #193 corrected-head verification — 12 December 2026, 16:16 WAT

The corrected PR #193 head `b640b50aa1d1fc3c5d81d7b13bd33e42b0495ce8` passed exact-head Actions run #1506 (`48996311889`):
- Persistence and authorization tests — passed.
- Server/test TypeScript validation — passed.
- Canonical application/server TypeScript validation — passed.
- Production build — passed.

The preceding run #1504 failure remains recorded as a real failed attempt caused by the stale legacy test import; it is not counted as a pass. The corrected head now uses the stable Auth UUID + verified `session_id` key in both implementation and regression tests.

PR #193 remains Draft/open/unmerged. The live canonical identity resolver RPC remains absent; this branch deliberately fails closed for direct Supabase JWT auth until that separate server-only migration and integration test is approved. No SQL or live Supabase change was made.

## 20. Correction: identify the actual Agent 2 Netlify run — 12 December 2026, 16:18 WAT

A fresh listing of all Netlify Agent Runner sessions revealed that Section 11 misidentified the interrupted run as Agent 2. Corrected source-of-truth mapping:

### Actual Agent 2 read-only run
- Run ID: `6b1beb1f536523411dab4267`
- Title: **Inspect Netlify project for GitHub link and configuration details**
- Created: 11 December 2026, 12:22 UTC
- State: **done**, mode `ask`, no code/config/environment/database/deployment changes.
- Result: `recursive-earth-app` is an **unconfigured shell**, not the established Recursive Earth application. No GitHub repository is linked; no Git provider/App installation/deploy key; no production branch, build command or publish directory; no `netlify.toml`; no deploy history or published deploy; no site-level or team-level environment variables. The Agent 2 run also reported that none of the other Netlify projects on the account is linked to `afekaye/Recursive-earth-`.
- Independent recheck: project site-level environment-variable list is empty; team-level environment-variable list is empty; deployment listing has no deploy records. Project is on the Free team plan.

### Separate interrupted run (not Agent 2)
- Run ID: `6b1a9495588302a8665fa22a`
- Title: **Implement durable autonomous completion agent for Recursive Earth app**
- State: **interrupted**, `credit_reserve`; this is a separate development-agent attempt, not the Agent 2 read-only inspection.
- Keep its interruption as a separate credit-blocked item. Do not attribute its failure to Agent 2.

This section corrects the run attribution in Section 11. It does not change the finding that the Netlify project is not configured or deployed. No repository linking, build-setting change, environment-variable write, deployment, or billing action was performed.

### Netlify integration decision still open
To make the existing shell serve the established application, a future Owner-approved configuration would need to link the existing GitHub repository and explicitly set the production branch, build command and publish directory, then add only verified required secrets. The likely source values are `main`, `bun run build`, and `dist`, but these are proposals, not settings already applied. No deploy should occur until a separate release check confirms durable runtime persistence, environment secrets, health checks and rollback.

## 21. Corrected Agent 2 consolidation head CI — 12 December 2026, 16:19 WAT

Latest documentation head `21714612a7a854f417bd76b6a46cf390073f6c01` passed both exact-head workflow runs:
- Run #1497 (`48996550922`): source revision/template check, locked dependency install, existing hardening regression tests, TypeScript validation, focused server/registry checks and production build — passed.
- Run #1509 (`48996550972`): server/test TypeScript, canonical application/server TypeScript, persistence/authorization tests and production build — passed.

PR #178 remains Draft/open/unmerged. The Agent 2 attribution correction, Netlify unconfigured-shell finding, PR #192/#193 review findings, and canonical ledger status are now included in a CI-verified documentation head. This is a review artifact, not a merge or deployment.

## 22. Final current-head CI confirmation — 12 December 2026, 16:20 WAT

The latest documentation head `647b9a655a3c38e8ad6d62e96efe765051213daa` passed both exact-head workflows:
- Run #1498 (`48996626952`): existing hardening regression tests, TypeScript validation, focused server/registry checks and production build — passed.
- Run #1510 (`48996626903`): persistence/authorization tests, server/test TypeScript, canonical application/server TypeScript and production build — passed.

PR #178 remains Draft/open/unmerged. This verifies the current Agent 2 consolidation artifact and its Netlify run-attribution correction; it does not link or deploy the Netlify shell.

## 23. Combined durability + identity integration candidate — 12 December 2026, 16:22 WAT

To verify that the independent PR #192 and PR #193 fixes coexist, created Draft PR #194 stacked on PR #158:
- PR: https://github.com/afekaye/Recursive-earth-/pull/194
- Head: `cfd41602552d293310ca30bb526453b1742d4e88`
- Combined scope: backup/store directory-fsync error classification and rollback tests; verified Supabase subject/session claims, stable session revocation, canonical internal identity lookup, Owner archive-path enforcement, and regression suites.
- Exact-head Actions run #1513 (`48996931804`) passed: full `bun run test`, server/test TypeScript validation, canonical application/server TypeScript validation, and production build.
- The preceding combined commit failed because the legacy hardening test update had not yet been copied; the corrected head above is the one that passed. Keep the failure in historical evidence.

This is a combined integration candidate, not a production integration. The live `resolve_recursive_earth_sync_identity` RPC is still absent; direct Supabase JWT authentication remains fail-closed until its separate migration is approved and tested against the live project. No SQL/Supabase change, deployment, merge, or protected-data modification occurred.


## 24. Cross-provider re-read: current GitHub baseline and AI Studio divergence — 13 December 2026

### Canonical GitHub main — current source and CI

- Current inspected main head: `a58535c85d0888ca79ce941eb4922bb3d4f6c868`.
- Exact-head Actions runs `48782475636` and `48782475674` completed successfully. The checks include locked dependency installation, hardening regression tests, TypeScript validation, focused server/registry validation, server/test TypeScript, canonical application/server TypeScript, persistence/authorization tests, and the Vite production build.
- The four desktop files historically listed as missing are present on current main:
  - `src/components/desktop/DesktopEnvironment.tsx` — blob `f499883ee8755c40cd608a318b80f74680ae262a`, 74,836 bytes.
  - `src/components/desktop/EcosystemHubApps.tsx` — blob `8f770e463974d95426ea43d146edb44494a996d0`, 43,328 bytes.
  - `src/components/desktop/DualEcosystemApps.tsx` — blob `894c5b1ac1915dace9df6687f8a08a8b8c15e413`, 40,104 bytes.
  - `src/components/desktop/SystemApps.tsx` — blob `e25337addfc722591ef784af9b945224162ca476`, 33,515 bytes.
- The December 4 missing-desktop-source finding remains valid historical evidence but is obsolete as a current build blocker. The current main exact-head CI proves the desktop import/typecheck/build path is now passing.
- Main package metadata still has boilerplate `name: react-example` and `version: 0.0.0`. This is a standardization candidate; do not change the lockfile/package identity without checking the Bun lock contract and release/version policy.

### Google AI Studio — current workspace inspection

- Existing app identity confirmed: `Recursive Earth`, app ID `1761c73c-83ae-4c41-a14a-bd651035ef07`; preview identifies the Sovereign Research Ecosystem and the workspace shows Gemini 4 Hydrogen.
- No GitHub repository connection, import state, sync indicator, source commit, or explicit saved version was visible. The AI Studio app and GitHub main must therefore be treated as separate snapshots until a verified source comparison is completed.
- The AI Studio activity panel reports a completed six-step task, 104/104 active tests passed, and live endpoints returned 200. Its final verification step also displays a quota-limits-exceeded error. No raw test logs, endpoint evidence, or exact source SHA was available. These are recorded as AI Studio-reported results, not independently verified CI.
- AI Studio Code view lists files not present on GitHub main: `server/medicalDomain.ts` (~279 lines), `server/pharmaDomain.ts` (~308), `server/architectureDomain.ts` (~309), `server/progressRegister.ts` (~1,189), `docs/SUPABASE_MEDICAL_PHARMA_ARCHITECTURE.proposed.sql`, and test files including `tests/masterSectorsAndSafety.test.ts` and `tests/projectProgressAccess.test.ts`.
- Direct GitHub main checks returned 404 for those AI Studio-only files; main `src/types/recursiveEarth.ts`, `server/store.ts`, `server.ts`, and `src/App.tsx` contain no corresponding medical/pharma/architecture/progress domain types or integration references. Main's sector catalogue currently classifies Medical, Healthcare, Hospital, Pharmaceutical, Organic Medicine, and related entries as `approved_planned`, not operational runtime sectors.
- The visible AI Studio medical-domain excerpt contains a clinician expiry condition `if (!Number.isFinite(expMs) || expMs >= Date.now())` that returns an “expired” rejection. As written, the comparison appears inverted: it would reject a future expiry and allow a past expiry to pass that check. Treat this as a critical candidate defect requiring exact-source confirmation and a regression test before any port or clinical workflow use.
- The visible medical boundary notice separates simulation/training from live patient care and requires verified clinician credentials, patient consent, and regulatory authorization. The pharma safety mandate requires evidence grading and prohibits presenting Grade D unverified remedies as proven treatments. Preserve these boundaries; no clinical deployment or prescribing authority is implied.
- The AI Studio Monaco editor exposes only virtualized viewport text to browser automation. Only excerpts and type summaries were recoverable; full verbatim source for the medical/pharma modules and all imported types was not retrieved.
- A private `Export → Download as .zip file` option exists and its download action was triggered. The browser run did not expose the resulting ZIP bytes or a path accessible to the GitHub/working environment. No app edit, share, remix, GitHub connection, publish, or deployment was performed.

### Supabase — current read-only baseline

- Project `nekhagvhliunivnqyeje` remains active/healthy.
- The table inventory returned 84 tables across managed schemas; 40 public tables all have RLS enabled. The two `recursive_earth_private` RECOIN sync tables also have RLS enabled and no policies; their comments specify server-only restricted-RPC access. No public `re_*` tables were found.
- Seven migrations are recorded, through `20261206131355_complete_child_creation_foreign_key_indexes`.
- Current security warnings: leaked-password protection disabled; four authenticated-executable SECURITY DEFINER functions (`create_child_app`, `is_recursive_earth_owner`, `is_recursive_network_loan_owner`, `is_recursive_network_owner`). Two private RECOIN tables have informational RLS-without-policy findings. Current performance and health warning queries returned no warnings.
- No live DDL, data, grants, RLS, Auth settings, secrets, or RECOIN state were changed. Cloud sync and the proposed additive medical/pharma DDL remain gated.

### Netlify and provider substitution

- The existing `recursive-earth-app` project remains an unconfigured shell: no GitHub repository link, deploy history, build settings, or site/team environment variables were established in the prior read-only Agent 2 inspection.
- The separate Netlify Agent Runner development attempt `6b1a9495588302a8665fa22a` is recorded as interrupted with `credit_reserve`; it is not the completed read-only Agent 2 inspection. Per the Owner's provider-substitution instruction, continue safe development through GitHub and other available connectors rather than claiming Netlify execution.
- No Netlify settings, secrets, billing, or deployments were changed.

### Open-work inventory and progress semantics

- The current GitHub open-PR search returned 100 records and all 100 were Draft. This is a lower bound from the connector's 100-result window, not a claim that the repository has exactly 100 open PRs. The PR graph contains many stacked dependency branches; do not bulk-merge, cherry-pick, or close them without dependency and evidence review.
- The existing project-wide consolidation PR #178 remains open/draft/unmerged. The project-progress dashboard PR #127 also remains open/draft/unmerged and is a static evidence snapshot, not live polling.
- Canonical 500-cycle acceptance remains **162/500 (32.4%)**, last accepted numbered cycle 219. This is a cycle-ledger ratio, not overall application completion. No cycle is added by this re-read.
- The next integration gate is to obtain the complete AI Studio ZIP in an accessible workspace, verify its contents and provenance, compare it file-by-file with current main, then port only complete compatible modules into a dedicated GitHub feature branch with exact tests. Do not copy partial excerpts, replace current files wholesale, or apply the proposed Supabase SQL.
- After source retrieval, resolve the medical credential-expiry defect first, add clinical/pharma/architecture/progress types and tests, then wire server store/routes and Owner-gated UI. Review the progress collector's filesystem, GitHub, Supabase, caching and authorization boundaries before enabling it.
- Until the AI Studio source archive is accessible, continue the independent native archive/backup hardening and PR dependency review already in progress.

**Disposition:** current GitHub main is buildable; AI Studio contains additional unintegrated domain work; Supabase remains read-only and gated; Netlify Agent Runner is credit-blocked; no provider is treated as a substitute source of truth for another. This addendum is an evidence update, not a merge, deployment, clinical release, or database migration.


## 25. Native IPC acceptor and systemd qualification — 13 December 2026

### Native acceptor priority — implemented in the review branch

The previously requested replacement for Node's private `socket._handle.fd` dependency is now present in the PR #201 stack:

- `tests/native/native_archive_acceptor_napi.c` creates a private AF_UNIX listener for the disposable CI harness or adopts a validated systemd socket-activation listener.
- Accept and peer-credential capture run in a Node-API asynchronous worker. `SO_PEERCRED` supplies PID/UID/GID before the accepted descriptor is handed to JavaScript.
- The service wraps the accepted descriptor with the documented public `net.Socket({ fd })` API. The service helper contains no `socket._handle.fd` access and no longer uses the separate peer-credential addon.
- The systemd example uses a dedicated non-login static service UID/GID, a systemd-owned socket with mode 0660, no ambient capabilities, `NoNewPrivileges=yes`, `ProtectSystem=strict`, `PrivateTmp=yes`, and an explicit filesystem syscall allowlist. `DynamicUser=yes` was replaced with a dedicated static service identity because the tested systemd/seccomp profile made `openat2` unavailable under the implied `RestrictSUIDSGID=yes`.

### Exact-head evidence

PR #201 head `c1288010eb7cbbfe5defcd89e361ccd928bbf594` remains Draft/open/unmerged. Both exact-head workflows passed:

- Native Linux descriptor workflow [49031158842](https://github.com/afekaye/Recursive-earth-/actions/runs/49031158842): `native-dirfd-core` and `systemd-isolation` both succeeded.
- Application verification workflow [49031158819](https://github.com/afekaye/Recursive-earth-/actions/runs/49031158819): persistence/authorization tests, server/test TypeScript, canonical application/server TypeScript, and production build all succeeded.

This qualifies the stable native acceptor and real-systemd isolation in a disposable CI environment. It is not a production-host deployment or a live archive migration.

### Scope still test/development-only

- The broker remains a test/development runtime with a health-only IPC allowlist. It does not expose append, backup, restore, quarantine, cleanup, arbitrary path access, or execution.
- The native archive service has not replaced the production application backup, restore, audit, checkpoint, quarantine, or state persistence callers. The existing `server/backupManager.ts` and `server/store.ts` still require a staged migration plan and adapter integration tests.
- The native addon is Linux-specific. Unsupported platforms must fail closed; Android/Termux, macOS and Windows support remain separate qualification gates.
- The systemd qualification uses disposable service/client identities and temporary state. It does not establish that a production host has been configured.

### Native capability review note

A read-only review examined the root/child directory trust checks. The low-level open operation can return a directory capability before the caller separately invokes `assertPrivate()`; the actual `NativeReceiptArchive.open` path requires `root.assertPrivate()`, and the service also asserts private mode on its quarantine and journal child directories. Mutation/publication helpers independently enforce private-directory checks. The observed `trusted_mode` allowance for a root-owned sticky ancestor therefore was not confirmed as a bypass in the current archive-service call path. Keep the call-site assertion contract explicit and add focused regression coverage before broadening the native API to new callers; do not report this review as an exploit or as proof that every possible caller is safe.

### AI Studio ownership and source-export caveat

The AI Studio page displayed a notice that the app is from another developer. The existing app ID and read-only Code view are accessible, but the account's ownership/edit authority is not independently established. The private ZIP export action was triggered, yet no archive bytes or working-environment path were returned. Do not edit, replace, or connect that workspace until the Owner's write authority is confirmed and the exact archive is available for review.

**Next engineering priority:** begin the staged production-caller migration only after the native adapter contract is independently reviewed: first a read-only application adapter, then backup verification/export, then staged restore/recovery, followed by audit/checkpoint/quarantine. Keep each storage domain's format and validation semantics distinct. Do not merge PR #201 or deploy the service as a shortcut.


---

## 11. Agent 2 provider and qualification checkpoint — 13 December 2026

This section supersedes older provider/run status where the evidence below is newer. It is an additive update; it does not change the preservation or approval boundaries above.

### GitHub archive qualification

- PR #209 remains draft/open/unmerged at exact head `e2f0769f623841408a3d71730f026f6757c79968`.
- Exact-head workflows remain recorded as PASS: native descriptor/systemd `49051156739`, outcome reconciliation `49051156735`, and full application verification `49051156749`.
- The power-loss procedure is committed at `docs/ARCHIVE_OUTCOME_POWER_LOSS_QUALIFICATION_PLAN_2026-12-13.md`. No VM hard-reset has been executed; power-loss durability remains NOT QUALIFIED.
- PRs #206–#209 remain review candidates, not merged production functionality. No merge or deployment is authorized by this checkpoint.
- The default branch remains `main`; its tree at this inspection corresponds to `a58535c85d0888ca79ce941eb4922bb3d4f6c868`. The project-wide consolidation itself remains a separate draft PR #178.

### Current Supabase read-only verification

Project `nekhagvhliunivnqyeje` is still `ACTIVE_HEALTHY`. The live migration listing contains seven entries, ending at `20261206131355`. The current advisor snapshot reports:
- Leaked-password protection disabled.
- Four authenticated-executable `SECURITY DEFINER` functions.
- Two RLS-enabled private RECOIN sync tables with no policies.
- 51 unindexed foreign-key findings and 13 unused-index findings.

A direct live definition/ACL review refined these warnings:
- The four functions have an empty `search_path`; none grants EXECUTE to `anon`.
- `create_child_app(...)` checks canonical-root membership, active parent, owner-level ownership or the separate explicit delegated-access path, active identity, and configured generation/child ceilings.
- `is_recursive_earth_owner()` and `is_recursive_network_owner(uuid)` check the active identity; `is_recursive_network_loan_owner(uuid)` delegates to the network-owner helper.
- Therefore the authenticated EXECUTE findings require caller/RLS dependency review, not blanket revocation or an assumption of exploitability.
- The `recursive_earth_private` schema grants USAGE to `service_role`, not `anon` or `authenticated`; both private RECOIN tables grant table access to `service_role` and the database owner only. Their no-policy state is consistent with a private server-side boundary. Verify server/Edge Function callers and keep the schema inaccessible to client roles.
- No Supabase SQL, migration, grant, policy, Auth setting, table, row, or index was changed.

### Netlify provider state and credit fallback

- The existing site `recursive-earth-app` exists, but the completed read-only Agent Runner inspection `6b1beb1f536523411dab4267` identified it as an unconfigured shell: no GitHub repository link, build settings, deploy history, published deployment, or project/team environment variables.
- Two previous coding runs, `6b1d82128e71b6c3d28174b4` and `6b1a9495588302a8665fa22a`, ended in `interrupted` with `credit_reserve`; neither produced a code change, PR, or deploy preview.
- Netlify Agent Runner cannot be treated as an available execution path until its project is correctly linked and the plan credit reserve permits a run. No workaround or new project was created. Per the Owner's provider-substitution instruction, development continues through GitHub and other available connected tools.

### Google AI Studio

The repository references an AI Studio app ID, and the application has a Google GenAI code integration. A live AI Studio project/session/export sync was not available through the connected tools in this checkpoint. Do not claim the private AI Studio project has been reread or synchronized. Continue only after a verifiable export or supported authenticated project access is available.

### Next ordered engineering work

1. Continue GitHub-side consolidation of the open PR dependency stack. Keep PR #158/#194 application integration distinct from #206–#209 native archive qualification; do not bulk-merge.
2. Preserve PR #209's VM hard-power-loss gate until disposable VM/controller evidence and independent reproduction exist.
3. Reconcile the live Supabase Edge Function source and all seven live migration definitions with repository-controlled artifacts before proposing source or grant changes. Production SQL/Auth/RLS remains approval-gated.
4. Review the private RECOIN bridge caller and service-role boundary; do not add client policies to the private schema.
5. Keep the Netlify site as a provider shell until its existing-project GitHub link and configuration can be safely established; no new site or production deploy.
6. Recover and verify the AI Studio export/session through an available owner-authorized path; no false sync status.

No production deployment, database/schema/Auth/RLS/grant change, protected-root/descendant mutation, or RECOIN financial operation was performed in this checkpoint.


## 12. Agent 2 — exact-head stack and live RECOIN bridge reconciliation — 13 December 2026

### Exact-head CI recheck

The current PR heads were re-read and their pull-request workflow runs checked against those exact SHAs:

| PR | Exact head | Recorded workflow result |
|---|---|---|
| #158 | `20cfe775081f5cb80da7beb2705c0d6b03fc2d2e` | PASS — runs `48852671152`, `48852671197` |
| #193 | `b640b50aa1d1fc3c5d81d7b13bd33e42b0495ce8` | PASS — run `48996311889` |
| #194 | `cfd41602552d293310ca30bb526453b1742d4e88` | PASS — run `48996931804` |
| #204 | `7a67920bf8a2ea76b74c08ec61522ab533105136` | PASS — runs `49035514047`, `49035514032` |
| #205 | `657bf89b64e185191e56ea70cbe88e44b279b913` | PASS — runs `49037540607`, `49037540604` |
| #206 | `3b5a3a1fcfa866f671c0eeb68e52e2b730c52cbb` | PASS — runs `49044872419`, `49044872441` |
| #207 | `a69b66e27a49bdea95e917fb4b269b141ad7c949` | PASS — runs `49045420324`, `49045420328` |
| #208 | `78911c6d697d592f5d0d958cb9a1ec378b6cbcfe` | PASS — runs `49047495555`, `49047495585` |
| #209 | `e2f0769f623841408a3d71730f026f6757c79968` | PASS — runs `49051156749`, `49051156735`, `49051156739` |
| #178 | `c983c1b3d789f66701f0d06fb2b4261d4cfdb7f8` | PASS — runs `49052733592`, `49052733519` |

These results qualify only the listed exact heads and CI environments. All listed PRs remain open/draft unless their live GitHub state is separately changed; no merge is performed by this record.

### Stack disposition

- #158 is the application integration candidate against `main`; it includes backup durability, offline sync and main UI reconciliation. Its documented offline receipt archive/compaction limitation remains open.
- #193 is a focused canonical Auth UUID/session-to-internal-identity correction stacked on #158. It explicitly fails closed while the live identity resolver RPC is absent.
- #194 combines #192 directory-fsync correction and #193 identity/session correction on the same #158 integration base. It is the broader combined review candidate; do not separately bulk-merge #192/#193 into a conflicting stack.
- #204–#209 are a separate test/development archive qualification sequence. #209 depends on the previous archive broker stack; it is not production application integration.
- #205 is design-only and describes the production signer boundary. The application-side Owner signer, key custody and real session-to-capability binding remain unimplemented/unqualified.

### Live RECOIN Edge Function — source and identity boundary

Read-only Supabase inspection found one active Edge Function, `recoin-private-bridge`, version 2, with JWT verification enabled. Its deployed source was inspected without printing or retrieving secrets.

Observed flow:
- The function validates the bearer token with `auth.getUser(accessToken)`.
- It calls `is_recursive_earth_owner` using the user-scoped client before any service-role operation.
- It then uses the service-role client to call `read_recursive_earth_recoin_snapshot` or `commit_recursive_earth_recoin_snapshot`.
- The read and commit RPCs are granted to `service_role`, not `authenticated`; the commit RPC is not SECURITY DEFINER. The Owner predicate is SECURITY DEFINER, has an empty search path, and is granted to `authenticated`, not `anon`.
- The Edge Function currently passes Supabase Auth `user.id` as `p_actor_local_id`. The database column is named/documented `actor_local_id`, while PR #193's intended canonical model resolves Auth UUID to a distinct internal identity ID through `resolve_recursive_earth_sync_identity(uuid)`.
- Direct read-only catalog check confirms that `public.resolve_recursive_earth_sync_identity(uuid)` does not currently exist in the live project. The seven live migrations do not include that resolver.
- The deployed Edge Function source was not found as a tracked file in the inspected repository main tree. The deployment therefore has a source-of-truth/reproducibility gap until its exact source is committed and compared against the deployed digest.

### Required RECOIN remediation before any live integration

1. Add the exact deployed Edge Function source to the existing repository under its canonical Supabase function path; record deployed version/digest and test the source against the live behavior. Do not redeploy merely to make repository and deployment match.
2. Resolve the Auth UUID to the canonical internal identity through the separately reviewed resolver contract, or explicitly rename/document the audit field as an Auth UUID if that is the intended immutable actor key. Do not silently store Auth UUIDs under a field whose contract says local identity ID.
3. Add tests for non-Owner rejection, invalid/expired JWT rejection, identity mapping missing/ambiguous/inactive, read-only service-role boundary, revision mismatch, duplicate mutation ID, idempotent replay and actor attribution.
4. Confirm exact CORS/origin policy and request-size policy against the app's real origin and deployment topology. The current wildcard origin is not itself an authentication bypass, but it is broader than a single-origin policy.
5. Keep all migration, Edge Function deployment, Auth/RLS/grant, and RECOIN snapshot mutation changes separately approval-gated.

No live Edge Function, SQL, migration, Auth setting, grant, policy, data, deployment, or RECOIN balance was modified. The identity/source reconciliation is now an explicit open remediation, not a claimed fix.


## 13. Agent 2 — RECOIN bridge source recovery and canonical actor remediation — 13 December 2026

### Deployed source recovery — verified

- Retrieved deployed Supabase Edge Function `recoin-private-bridge`, version 2, from project `nekhagvhliunivnqyeje`.
- Deployed source digest: `401e1f1ec8c339f92ce56c637a4bb5da2ddb4eb604c1d428c339c8d8ec5ba574`.
- Committed the unmodified deployed source byte-for-byte to `supabase/functions/recoin-private-bridge/index.ts` in PR #194 branch `integration/dirfd-supabase-auth-durability-2026-12-12`.
- Source recovery commit: `e0bbe1489c0e718710c67ec36407145a53eaa7cc`.
- Exact source comparison returned true before implementation changes. No deployed function update or secret retrieval occurred.

### Canonical identity and actor attribution — implementation in PR #194

Live read-only evidence:
- `public.identities` has `id uuid`, `external_auth_id uuid`, and `status text`.
- A unique index `identities_external_auth_id_key` exists; no duplicate non-null external Auth UUID mappings were found.
- One active identity was present at inspection; no row-level values or secrets are included in this record.
- The existing RECOIN commit RPC accepts `p_actor_local_id text`; its mutation ledger stores that value as actor attribution. The deployed Edge Function previously passed Supabase Auth `user.id`, which did not satisfy the documented internal-identity contract.
- The canonical resolver RPC was absent from live production at inspection.

Changes committed only to the existing PR #194 source branch:
1. `supabase/migrations/20261213020000_resolve_recursive_earth_sync_identity.sql`: additive resolver with schema/index preflight, SECURITY DEFINER, empty search_path, active-only mapping and EXECUTE grant to service_role only. It does not mutate identities, wallets, RECOIN state, protected roots or descendants.
2. Edge Function commit path now resolves the verified Auth UUID through the service-role RPC and passes the returned internal identity UUID to `p_actor_local_id`. Missing/error/malformed mapping returns 503 fail-closed. The read path remains available independently.
3. `tests/recoinPrivateBridgeIdentityContract.test.ts`: static contract tests for authentication/Owner ordering, resolver use, actor attribution, grants and fail-closed behavior.
4. Added the new test file to the existing package test script.

Latest PR #194 head: `7e0a942700050b89a05a6ae2b057871dc7766aa5`.
Exact-head workflow run `49053223030` — PASS:
- Server and test TypeScript validation — PASS.
- Canonical application and server TypeScript validation — PASS.
- Persistence and authorization tests — PASS (includes the new RECOIN bridge contract suite).
- Production build — PASS.

PR #194 remains draft/open/unmerged. No migration was applied and no Edge Function redeployment occurred. The current live Edge Function remains version 2 with the original source/digest until a separately approved migration + deployment gate is completed.

### PR #193 / #194 dependency reconciliation

Compared the PR #193 and PR #194 branch blob SHAs for `server.ts`, `server/security.ts`, `server/supabaseSync.ts`, `server/supabaseBridge.ts`, and `tests/supabaseDirectAuthSecurity.test.ts`: all five are byte-identical. PR #194 therefore carries the same canonical Auth/session identity implementation as PR #193, plus the backup durability and RECOIN bridge work. `package.json` differs only with the new RECOIN contract test appended to the test command. PR #194 is the broader combined candidate; avoid separately merging PR #193 into the same base.

### Remaining RECOIN gates

- Migration application remains Owner-approval gated; the resolver is not yet present in live production.
- Edge Function deployment remains Owner-approval gated and must follow migration application plus live positive/negative RPC tests.
- Confirm that the deployed service-role key is available only to the Edge Function runtime; no secret values were read.
- Existing wildcard CORS and fully buffered request-body size check remain review items. Tighten CORS only after confirming the real app origins; consider streaming byte-bounded request parsing. They were not silently changed in this source-preservation/identity task.
- No RECOIN financial transaction, balance, wallet, or snapshot data was changed.

### Archive and project status

- PR #209 remains open at `e2f0769f623841408a3d71730f026f6757c79968`; hard-power-loss qualification remains OPEN because no host-controlled VM hard reset evidence exists.
- No additional accepted cycle is claimed for source recovery, code commits or CI alone. Preserve the last recorded count of 162/500 until a genuine independent cycle is completed.
- No production DB/Auth/RLS/grant, Edge Function deployment, Netlify deployment, canonical root, descendant or RECOIN state was modified.


## 14. Agent 2 — RECOIN resolver migration qualification review — 13 December 2026

### Migration review and hardening

Reviewed `supabase/migrations/20261213020000_resolve_recursive_earth_sync_identity.sql` in PR #194 against the live read-only catalog.

Live catalog evidence reconfirmed:
- `public.identities.id`: UUID, NOT NULL.
- `public.identities.external_auth_id`: UUID, nullable.
- `public.identities.status`: text, NOT NULL.
- `identities_external_auth_id_key`: valid unique index on `external_auth_id`.
- `public.resolve_recursive_earth_sync_identity(uuid)`: absent in live production.
- RECOIN snapshot commit RPC accepts `p_actor_local_id text`, is not SECURITY DEFINER, and EXECUTE is granted to service_role only.
- Owner predicate remains SECURITY DEFINER and authenticated-only; snapshot read/commit remain service_role-only.

Hardened the migration preflight:
- Checks exact column types and nullability.
- Requires a valid, non-partial, single-key unique index on exactly `external_auth_id`, using `pg_index`/catalog joins rather than parsing formatted `pg_indexes.indexdef`.
- Resolver remains SQL STABLE, SECURITY DEFINER, empty search_path, fully qualified table reference, active-only, and returns only the internal identity UUID.
- Revokes execution from PUBLIC, anon and authenticated; grants EXECUTE only to service_role.
- No direct SELECT grant on `public.identities`.

Migration hardening commit: `d8463196e7497bedaeb06de3cb3a5db3e9aa6eaa`.
Static migration contract test commit: `c09bea1feee5b3c497aa0211ae5c37038cc954cc`.

### Exact-head CI — PASS

PR #194 exact head `c09bea1feee5b3c497aa0211ae5c37038cc954cc`.
Workflow `49053566445`: completed success. All four jobs passed:
- Canonical application/server TypeScript validation.
- Server/test TypeScript validation.
- Persistence and authorization tests (including the new migration preflight and resolver grant assertions).
- Production build.

This is static source/test qualification only. The migration has not been applied to production, and no live positive/negative RPC invocation has been performed because the resolver is not deployed.

### Remaining migration gates

Before production application:
1. Independent SQL review of the catalog preflight and function ownership under the actual migration executor role.
2. Disposable/non-production database execution against a schema clone, including active mapping, missing mapping, inactive mapping, duplicate-index absence, invalid/partial index and wrong-column-type cases.
3. Verify the resulting function owner and effective ACL in that test database; prove anon/authenticated cannot execute and service_role can.
4. Backup and rollback plan, then separate explicit Owner authorization for production migration.
5. After migration approval and application, test the Edge Function's positive and fail-closed paths before separate Owner approval for Edge Function deployment.

### Additional Edge Function review item

The preserved source currently calls `await req.text()` before checking `raw.length`. This buffers the complete request before enforcing the 10,000,000-character limit, and the limit counts UTF-16 code units rather than received bytes. Treat this as an open resource-boundary remediation: implement a streaming byte-bounded reader with an early Content-Length rejection and regression tests before production redeployment. Wildcard CORS remains an origin-policy review item; do not narrow it until actual application origins and supported clients are confirmed.

### Safety and status

No production migration, RPC, Edge Function deployment, secrets, Auth/RLS/grants, RECOIN wallet/balance/snapshot, canonical root, or descendant record was modified. PR #194 remains draft/open/unmerged. VM hard-power-loss qualification on PR #209 remains OPEN. Accepted-cycle count remains 162/500; no cycle is claimed for this review or CI run.


## 15. Agent 2 — streaming byte-bound RECOIN request parser — 13 December 2026

Addressed the resource-boundary finding from section 14 in PR #194:
- Added `readBoundedRequestBody(req, 10_000_000)`.
- Rejects a valid declared Content-Length above the limit before reading.
- Streams request chunks and counts actual `Uint8Array.byteLength`; cancels the reader as soon as the byte limit is exceeded.
- Decodes UTF-8 with fatal validation only after the bounded read completes.
- Maps the explicit size exception to HTTP 413; malformed JSON/invalid UTF-8 remains HTTP 400.
- Removes the previous unbounded `req.text()` and post-buffer character-count check.
- Added static contract assertions for early length rejection, streaming byte accounting, cancellation, UTF-8 decoding and size-error handling.

Implementation commit: `79a6abeb934a8d7d425005173b1a6d7a73738c44`.
Regression test commit: `bbdd24a1b396812004df1bf1906fa991e4ea422e`.

PR #194 exact-head workflow `49053696644` on `bbdd24a1b396812004df1bf1906fa991e4ea422e`: completed SUCCESS. All four jobs passed:
- Canonical application/server TypeScript validation.
- Server/test TypeScript validation.
- Persistence and authorization tests.
- Production build.

This remains source/CI qualification, not a deployed-function runtime test. No production Edge Function redeployment occurred. Wildcard CORS remains open pending confirmation of actual app origins and supported clients.


## 16. Agent 2 — disposable PostgreSQL migration execution — 13 December 2026

Added a dedicated GitHub Actions workflow `.github/workflows/recoin-resolver-migration.yml` and isolated harness `tests/sql/recoin-resolver-migration.test.sh`. The workflow provisions only an ephemeral PostgreSQL 16 service container inside GitHub Actions; it does not connect to the Recursive Earth Supabase project.

The harness:
- Creates a minimal disposable `public.identities` table and the exact unique mapping index.
- Executes the actual resolver migration file.
- Verifies SECURITY DEFINER and the intended function execution ACL: service_role allowed; anon and authenticated denied.
- Verifies service_role has no direct SELECT grant on `public.identities`.
- Executes the resolver as service_role and confirms active mapping returns the canonical internal UUID; inactive and missing mappings return NULL.
- Replaces the exact unique index with a partial unique index and confirms migration preflight rejects it.
- Restores the exact required index and confirms the migration is repeatable.

The first harness attempt exposed two test-script defects (a missing shell command-substitution terminator and then a damaged dollar-quote delimiter). Both were corrected; no migration change was made to suppress the failure.

Final exact-head PR #194 commit: `4826d4b9049b36d1c841467f1d75975a89ee6096`.
- Dedicated PostgreSQL migration workflow `49053960496`: PASS.
- Main Recursive Earth verification workflow `49053960495`: PASS.
- The disposable harness emitted: `PASS: resolver migration, ACL boundary, active/inactive/missing mappings, and partial-index rejection`.

This materially qualifies SQL execution, ACLs, resolver behavior and fail-closed mapping semantics on PostgreSQL 16. It is not a clone of the live Supabase project and does not prove the live migration can be applied without a separate preflight/backup/Owner approval. Production resolver remains absent; no live migration or Edge Function deployment occurred.


## 17. Agent 2 — exact-head continuation and qualification update — 13 December 2026

This section supersedes earlier PR-head/status references above where they differ.

### PR #194 — application and RECOIN integration

Latest exact head: `6a5a3328e15c321b3dcde2b73db2a3c30bf97cae`.

The streaming request parser's Content-Length digit regex was corrected in commit `9c812f8e35f624b505653034bad4ecbb45ab771c`; the regression assertion checks numeric oversized values and rejects non-numeric values. The bounded streaming byte counter remains the authoritative body-size limit.

The disposable PostgreSQL 16 migration harness was strengthened to assert that the resolver's SECURITY DEFINER owner is not service_role, that the function owner has SELECT access to canonical `public.identities`, and that the stored function configuration pins an empty `search_path`. Existing caller ACL, no-direct-SELECT, active/inactive/missing mapping, partial-index rejection and repeatability checks remain.

Exact-head CI:
- Recursive Earth verification #49054968256: PASS.
- RECOIN resolver migration qualification #49054968258: PASS.

The live resolver migration remains unapplied. No live RPC invocation, Edge Function deployment, production secrets, Auth/RLS/grants, RECOIN state or wallet data changed. Production application still requires independent review under the actual migration executor role, a verified backup/rollback plan and separate explicit Owner approval. Edge Function deployment remains a separate approval gate. Wildcard CORS remains an origin-policy review item.

### PR #209 — archive / Issue #200

Latest exact head: `e60086b5e22f80dbfc91d0050887fe596bdbf44c`.

Added adapter-level manifest-bound restore coverage to `tests/native/native_manifest_bound_quarantine_test.cjs`:
- Successful restore returns exact original bytes and keeps reclamation disabled.
- A changed manifest generation blocks restore while retaining the quarantined object.
- Existing tests reject manifest-referenced candidates and preserve source bytes on injected pre-move failure.

Exact-head CI:
- Native Linux descriptor capability core #49055086290: PASS.
- Recursive Earth verification #49055086250: PASS.
- Archive outcome reconciliation v2 #49055086257: PASS.

The broader archive tests also retain cross-process writer/reader fencing, journal replay, outcome reconciliation, snapshot and systemd isolation evidence. Hard-power-loss remains OPEN / NOT QUALIFIED: no host-controlled VM hard reset or host-observed power-loss evidence has been produced. Production archive caller integration remains unqualified; quarantine cleanup/reclamation remains disabled.

### Consolidation and governance

PR #178 remains at `5cd674654d4cae5d915d5e57cc6176b1cfa8dfe2` with exact-head CI PASS (2/2) before this documentation update.

All three PRs remain draft/open/unmerged. No bulk merges, production migration, Edge Function deployment, permission changes, protected-root or descendant changes, or RECOIN financial transactions were performed.

Accepted verification cycles remain 162/500 (32.4%). No cycle is credited for documentation, commits, test additions or CI runs.


## 18. Agent 2 — live resolver-boundary review and RLS-aware qualification — 13 December 2026

Latest PR #194 head: `38c4b870a3d94e7befc37e3238ba5c1da49e2363`.

### Read-only live catalog evidence

A read-only catalog query against the existing Supabase project confirmed:
- Migration connection role: `postgres`.
- Canonical `public.identities` table owner: `postgres`.
- RLS enabled; FORCE ROW LEVEL SECURITY disabled.
- The migration connection role has `BYPASSRLS` and table SELECT.
- Existing `identities_owner_access` policy is Owner-scoped for authenticated users.
- `resolve_recursive_earth_sync_identity(uuid)` remains absent.

No DDL or migration was run. This evidence supports the intended SECURITY DEFINER owner boundary but does not substitute for the required production backup and Owner authorization.

### Disposable PostgreSQL 16 test enhancement

The resolver migration harness now enables RLS on the fixture `public.identities` table and verifies:
- The resolver owner is not `service_role`.
- The resolver owner can SELECT the canonical identity table.
- The function pins an empty `search_path`.
- The fixture actually has RLS enabled.
- The function owner either has BYPASSRLS or owns a table without FORCE ROW LEVEL SECURITY.
- Existing caller ACL, active/inactive/missing mapping, partial-index rejection and repeatability tests continue to pass.

Exact-head CI:
- Recursive Earth verification #49055391288: PASS.
- RECOIN resolver migration qualification #49055391287: PASS.

### CORS boundary

Repository configuration does not establish the authoritative deployed application origins or the full supported-client origin set. Wildcard CORS remains a review item and was not narrowed based on inferred origins. Before deployment, confirm all supported origins and test allowed and denied preflight/request behavior.

### Safety

The live resolver remains absent. No production migration, RPC invocation, Edge Function deployment, secrets, Auth/RLS/grants, RECOIN state or wallet changes occurred. Production migration remains gated by independent review, verified backup/rollback and separate explicit Owner approval. Edge Function deployment is a separate approval gate. Accepted cycles remain 162/500; no cycle is credited for this review, code/test update or CI.

## 19. Agent 2 — inception-to-current integration re-read — 13 December 2026

This addendum supersedes older “latest head” statements above where the same PR has advanced. Earlier evidence remains historical and is not silently rewritten.

### Exact review-branch checkpoints

| Workstream | Current head at this checkpoint | Evidence | Disposition |
|---|---|---|---|
| Project-wide consolidation, PR #178 | `0e852f3ef7983f34ed08fd02c2a4c84422a97e8a` | Recursive Earth verification #49055485352 and #49055485351 — PASS (2/2) | Open, draft, unmerged |
| Backup/auth integration, PR #194 | `38c4b870a3d94e7befc37e3238ba5c1da49e2363` | Recursive Earth verification #49055391288 and disposable PostgreSQL 16 resolver qualification #49055391287 — PASS (2/2) | Open, draft, unmerged; live resolver migration NOT APPLIED |
| Native archive/outcome work, PR #209 | `394b836698c7c8eb6ce9cc108cb9cd935f3486c7` | Archive outcome reconciliation #49057371718 — PASS; Recursive Earth verification #49057371694 — PASS; Native Linux descriptor capability #49057371704 — IN PROGRESS at this checkpoint | Open, draft, unmerged; do not claim exact-head 3/3 yet |

PR #209's latest test/design update adds coverage for bounded reuse of the same signed status authorization, read-only behavior (no nonce-ledger mutation), stable terminal receipt on replay, cross-ledger generation mismatch failing as `unresolved`, and expired status authorization rejection. The design now states the current bounded read-only replay policy (maximum 30 seconds) and explicitly retains independent security review as a production gate.

### Branch reconciliation finding — preserve the newer identity boundary

PR #194 and PR #209 are parallel review branches, not one integrated branch. A source comparison found a material difference in `server.ts`:

- PR #194's Supabase-authenticated archive path checks `sbIdentity.sessionId` and resolves the canonical internal user with `store.getUserById(sbIdentity.internalUserId)`.
- PR #209's archive branch still contains the older token-derived revocation identifier and email-based lookup (`getSupabaseSessionRevocationId(token)`, legacy `sb_<authUserId>` check, and `store.getUserByEmail(sbIdentity.email)`).

This is a branch-integration dependency, not proof that the canonical deployed application has regressed. Any future combined branch must preserve PR #194's verified session-ID and canonical internal-identity behavior in every direct authentication path, including the project-archive route. Do not merge or cherry-pick either branch blindly; reconcile the exact diff and rerun the complete application/security suite on the combined head.

### Production archive boundary — still not integrated

The native outcome/quarantine broker work in PR #209 remains under test/native helpers and qualification scripts. The existing application still uses the separate `server/projectArchive.ts` ZIP path and path-based backup/store operations in `server/backupManager.ts` and `server/store.ts`. No production caller has been connected to the native outcome ledger or native archive service.

Therefore:
- PR #209 CI verifies the tested native/test adapter paths, not production archive integration.
- The production archive/backup integration requires a separate design and acceptance review after the test-only archive contract is complete.
- No live backup, production caller, protected root, descendant, deployment, or database was changed.
- Cleanup/reclamation remains disabled where specified.
- Hard-power-loss qualification remains OPEN / NOT QUALIFIED until disposable-VM hard-reset evidence is host-observed and independently reproduced.

### Provider reconciliation

- **GitHub:** remains the code, PR, CI and evidence-ledger authority. Exact branch heads above are not merged into the canonical baseline.
- **Supabase:** live project remains read-only for this work. The proposed resolver migration is still absent/unapplied; no migration, RPC invocation, permission, Auth/RLS, secret, or RECOIN change occurred.
- **Netlify:** existing project `recursive-earth-app` (`539b7356-3083-46fc-aae7-3b4dfac42310`) was located. The current project record did not expose a published deploy ID. Recent Agent Runner history includes interrupted tasks; no new billable run was started in this checkpoint. Any new Agent Runner task must be a bounded review-branch task with no production deployment, and its credit use requires a separate explicit confirmation before starting.
- **Google AI Studio:** the repository's prior register references app `1761c73c-83ae-4c41-a14a-bd651035ef07`. No dedicated Google AI Studio connector is available in this workspace, and live source sync/export status has not been verified. Treat the app ID as a reference only; do not claim synchronization or import unverified generated output.

### Current completion and next gates

- Accepted programme cycles remain **162/500 (32.4%)**. No cycle is credited for commits, tests, CI, documentation, or agent activity.
- First: finish and inspect all exact-head PR #209 workflows for `394b836...`; fix any failure against the exact failing job.
- Second: complete the adversarial outcome-ledger matrix and independent review of status replay semantics.
- Third: reconcile PR #194 identity/session changes into the eventual combined integration candidate without altering protected history.
- Fourth: keep production archive caller integration, VM hard-power-loss qualification, live Supabase migration, Edge Function deployment, and Netlify production deployment as separately gated work.
- Continue independent repository work while any external approval or infrastructure gate is blocked. Never convert a proposal, preview, CI result, or test-only prototype into a production-completion claim.

## 20. Agent 2 — PR #194 identity/session reconciliation into archive review branch — 13 December 2026

### Reconciled candidate

PR #209 now advances to exact head `6595e87756e2de227670ac0e4dd94d388c572615`. The identity/session contract previously qualified on PR #194 has been ported into the PR #209 review branch without merging either PR or changing the canonical default branch.

The candidate now:
- Derives a stable local revocation identifier from the verified Supabase Auth UUID and verified `session_id` claim; raw access tokens and raw session IDs are not persisted as revocation keys.
- Requires both `auth.getUser(token)` and `auth.getClaims(token)` to succeed and requires the verified `sub` to match the Auth user UUID.
- Resolves the Auth UUID to the active canonical Recursive Earth internal identity through `resolve_recursive_earth_sync_identity`; email is descriptive only and no longer authorizes identity selection.
- Uses the same verified `sessionId` and `internalUserId` in both `requireAuth` and the direct project-archive route.
- Includes regression tests for stable session derivation, mismatched/missing claims, missing/failed/malformed canonical mappings, durable revocation across store restart, logout persistence failure, and both direct Supabase authentication paths.
- Carries the additive resolver migration candidate plus a disposable PostgreSQL 16 qualification workflow.

### Exact-head CI

All four required PR #209 workflows passed on exact head `6595e87756e2de227670ac0e4dd94d388c572615`:
- Archive outcome reconciliation v2 #49057970407 — PASS.
- Recursive Earth verification #49057970455 — PASS. The persistence/authorization suite reports 317 tests, 317 passed, 0 failed, 0 skipped; production build, canonical lint and server/test typecheck passed.
- RECOIN resolver migration qualification #49057970451 — PASS in disposable PostgreSQL 16.
- Native Linux descriptor capability core #49057970422 — PASS, including native descriptor and systemd-isolation jobs.

PR #209 remains open, draft and unmerged. These are review-branch CI results only.

### Deployment and identity-migration gate

The resolver migration is a candidate in GitHub and has been tested only against disposable PostgreSQL 16. The live Supabase project still has no applied resolver migration. Because the new direct Supabase authentication path fails closed without the canonical mapping RPC, deploying this candidate before the separately approved live migration would prevent direct Supabase-token authentication from resolving. Therefore keep the application deployment and live migration blocked until the production migration packet, independent SQL review, verified restorable backup/rollback, actual executor privileges and explicit Owner approval are satisfied. Edge Function deployment remains a separate gate.

### Production archive-caller review

The repository's production server directory contains `backupManager.ts`, `projectArchive.ts`, `store.ts`, `supabaseBridge.ts` and `supabaseSync.ts`; the native receipt archive, archive service and outcome ledger implementations remain under `tests/helpers`. A direct scan of `server/store.ts` found no references to `NativeReceiptArchive`, `nativeArchiveService`, or the v2 outcome ledger.

The existing `/api/owner/project-archive` endpoint is a source-code ZIP export using `buildRecursiveEarthProjectZip()`; it is not a caller of the native transaction-receipt archive. Do not replace or conflate these distinct archive functions. The next production integration design must first identify the authoritative production transaction/receipt persistence caller and define a bounded migration/rollback path. No caller was added in this checkpoint.

### Safety

No live Supabase migration/RPC, Edge Function deployment, production deployment, production backup/restore, permission/Auth/RLS/grant change, protected-root/descendant mutation or RECOIN financial transaction occurred. Accepted programme cycles remain 162/500 (32.4%); no cycle is credited for this integration commit, tests or CI.

## 21. Agent 2 — cross-ledger append guard and production receipt integration plan — 13 December 2026

### Latest archive branch and exact-head qualification

PR #209 latest head: `57debc5b286114e700a4c2e1ef646563eb315ac4`.

Exact-head CI PASS 4/4:
- Recursive Earth verification #49058272432 — PASS.
- Archive outcome reconciliation v2 #49058272405 — PASS.
- RECOIN resolver migration qualification #49058272411 — PASS in disposable PostgreSQL 16.
- Native Linux descriptor capability core #49058272564 — PASS, including native-dirfd and real systemd-isolation jobs.

The application test suite, canonical lint, server/test typecheck and production build passed. Native evidence includes the eight-process shared nonce-ledger outcome append, contiguous hash chain, no staging artifacts, native descriptor fault tests, archive broker restart/replay, and systemd DynamicUser/socket activation/peer-credential/restart qualification.

### Outcome-ledger cross-ledger consistency hardening

Added an append-time guard in `tests/helpers/nativeArchiveOutcomeV2.cjs`: before appending a new terminal outcome, every existing hash-chain record must map to exactly one authoritative consumed nonce record and all binding fields must match. A drifted, missing or duplicated prior nonce binding now fails closed with `outcome_cross_ledger_binding_mismatch`; the helper will not extend an internally hash-valid but externally inconsistent outcome chain.

Added a regression test that mutates a previously consumed record after a terminal outcome exists, then attempts another append. The new append must be rejected before publication.

Updated the cross-process fixture so every independent broker process sees the same complete consumed-nonce ledger. The previous fixture supplied each worker only its own record, which no longer modeled the production ledger contract once append-time reconciliation was enforced. The test now waits for every worker to exit before cleanup, preventing a failing child from racing temporary-directory removal. The latest exact-head native workflow passed this matrix.

### Production receipt caller — authoritative finding

The current production idempotency receipt path is `RecursiveEarthStore.reconcileOfflineMutations()` in `server/store.ts`:
- `offline_tx_receipts` is stored in the same durable JSON state as the mutation; each receipt records `actor_id`, `request_fingerprint`, `base_revision`, `endpoint`, `method`, and `committed_at`.
- The fingerprint is computed from the actor, endpoint, method, base revision and canonicalized payload.
- The state mutation and receipt are committed through the existing `persistToDisk()` transaction/rollback boundary.
- `processed_tx_ids` is a bounded legacy window (2000 IDs); the durable `offline_tx_receipts` dictionary is explicitly not truncated.
- The separate RECOIN display ledger `recoin_ledger` is capped at 300 entries and is not the same structure as the offline request-idempotency receipt store.

The native receipt schema (`txId`, `actorId`, `fingerprint`, `endpoint`, `method`, `baseRevision`, `committedAt`, `outcome`) maps closely to this production receipt contract. However, the native archive implementation and broker currently reside under `tests/helpers` and `tests/native`; no production `server/` caller or runtime adapter uses them. The existing `/api/owner/project-archive` route remains a separate project-source ZIP export and must not be confused with transaction-receipt archiving.

### Required production integration design — not yet implemented

Do not add an uncoordinated second write after `persistToDisk()`: a crash between the JSON commit and native archive append would create a missing archive receipt, while a crash after append but before acknowledgement could create ambiguous completion.

The safe integration sequence is:
1. Extract and independently review the native archive API as a production server module, with an explicit Linux capability/addon build and service lifecycle. Do not import test fixtures into production.
2. Add a bounded durable receipt-outbox record to the same atomic store commit as the mutation and its current `offline_tx_receipts` receipt. The outbox entry carries the canonical receipt identity and a versioned state.
3. After the store commit, append the receipt to the native archive under its cross-process writer lock. Append must remain idempotent by transaction ID and reject actor/fingerprint conflicts.
4. Read back and verify the archived receipt against the outbox binding before acknowledging the outbox entry as archived.
5. On every startup, replay pending outbox entries. Repeated replay must either confirm the identical existing receipt or append it once; conflicting receipt identity fails closed and is retained for Owner review.
6. Keep `offline_tx_receipts` as the authoritative compatibility record during the initial integration. Do not truncate, delete or migrate existing receipts until a complete backfill, exact count/hash reconciliation, backup/restore qualification and separate Owner approval.

Required acceptance matrix: interruption after atomic store commit but before archive append; after archive append but before outbox acknowledgement; staged segment write/fsync; segment publication; manifest publication/directory sync; process restart at each boundary; same transaction ID/same fingerprint replay; same ID/different fingerprint conflict; actor mismatch; concurrent processes; archive unavailable; corrupted outbox; backup/restore and backfill reconciliation. Demonstrate no lost receipt, no duplicate mutation, exact bytes/hash preservation, bounded resource use and fail-closed recovery.

This is the next production integration workstream, not a claim of implementation. The current native service remains test/development-only until this gate is complete.

### Safety and progress

No live Supabase migration/RPC, Edge Function deployment, production deployment, production archive caller, production backup/restore, permission/Auth/RLS/grant, protected-root/descendant or RECOIN financial change occurred. The resolver migration remains absent from live Supabase.

Accepted programme cycles remain **162/500 (32.4%)**. No cycle is credited for test code, CI, docs or integration commits. Hard-power-loss remains OPEN / NOT QUALIFIED pending host-observed disposable-VM hard reset evidence and independent reproduction.
