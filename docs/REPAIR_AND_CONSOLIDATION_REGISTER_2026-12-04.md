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


---

## 11. Verified continuation update — 2026-12-05

This section supersedes earlier status statements where newer repository/CI evidence exists. It does not imply that any branch has been merged or deployed.

### 11.1 Repository and branch reconciliation

- Default branch observed: `main`, base commit `c80c3ffd1fe404c41fef30a72db096eb0d8158fb`.
- The branch `audit/supabase-application-reconciliation` compares as **297 commits ahead, 0 behind** main. It is not a small repair branch and must not be merged wholesale.
- The audit branch contains a broad set of application/server changes, new documentation, and tests across authentication, authorization, backup/restore, Supabase reconciliation, offline sync and sector access.
- Its changed-file set includes `server.ts`, `server/store.ts`, `server/backupManager.ts`, `server/supabaseSync.ts`, `src/App.tsx`, auth/sector components, desktop registry, offline sync, build configuration and multiple tests.
- Because this branch changes production-adjacent server and Supabase integration code, every functional change must be reviewed and isolated into small, independently testable PRs. No Supabase/SQL operation or deployment was performed as part of this review.

### 11.2 Exact CI evidence for the audit branch

Workflow: **Recursive Earth verification**  
Run: `47327061921`  
Commit: `d0cbf4d905906d018a1f432fe9d67c4afe2416bb`

| Gate | Result | Evidence |
|---|---|---|
| Dependency installation | Pass | Frozen Bun lockfile install completed |
| Regression tests | Pass | 55 total; 53 passed, 0 failed, 2 intentionally skipped |
| Focused server/registry TypeScript validation | Pass | `tsc --noEmit -p tsconfig.validation.json` |
| Full TypeScript validation | Fail | `src/App.tsx` cannot resolve `./components/desktop/DesktopEnvironment` |
| Production build | Fail | Vite cannot resolve the same missing desktop module |

The two skipped tests concern protected local-only artifacts intentionally absent from CI. The passing test suite does not override the failed full TypeScript and production-build gates.

### 11.3 Offline persistence delta

The audit branch changes `src/lib/offlineSync.ts` so storage failures can be distinguished from an empty queue:
- snapshot save returns an explicit failure result instead of silently claiming success;
- unavailable snapshot reads remain distinguishable from a valid cached object at the API boundary;
- an unreadable mutation queue returns a failure sentinel rather than an empty list;
- caller handling in `src/App.tsx` recognizes the unreadable-queue condition and sets a retry-required warning while preserving existing queued changes.

A new test, `tests/offlineSyncPersistence.test.ts`, verifies unavailable IndexedDB does not report successful save or fabricate an empty queue. CI passed this test. This is useful progress, not complete offline-system verification: quota exhaustion, transaction aborts, multi-tab races, concurrent snapshot ordering, durable browser restart and full caller-path tests remain required.

### 11.4 Encrypted restore and startup recovery — additional risks

The audit branch adds restore tests and exact-byte rollback coverage. The CI suite reports passing tests for:
- restoring exact original file bytes and verifying hashes;
- restoring exact pre-restore bytes after an injected last-good promotion failure;
- encrypted backup round-trip and malformed KDF/nonce rejection.

However, source review still identifies startup and transaction cases that must be closed before production acceptance:
1. A durable restore transaction journal/marker must be written and resolved before startup trusts the primary file.
2. Startup currently accepts a structurally valid primary before reconciling whether it belongs to an interrupted restore transaction.
3. If the primary file is missing and no valid recovery source is found, startup must not silently seed and persist fresh state over an unresolved recovery situation.
4. The failure path must never replace a trusted prior `.last-good` with an unverified candidate or with a state whose provenance has not been independently verified.
5. Failure injection must cover every write/rename/fsync/parse/hash/promotion boundary and be followed by fresh-process restart tests.

The passing rollback tests cover important cases but do not establish all of these startup guarantees. Treat restore as **improved but not production-cleared** until the full matrix passes.

### 11.5 Desktop source recovery remains the release blocker

The audit branch's CI independently confirms the principal blocker: `src/App.tsx` imports `src/components/desktop/DesktopEnvironment.tsx`, but that file is absent from the branch under test. The recovered source copies in the Library are not yet integrated and verified as a complete dependency set.

Still required:
- recover and hash-verify the exact original `DesktopEnvironment.tsx`;
- recover the exact `EcosystemHubApps.tsx` and `SystemApps.tsx` dependencies or obtain Owner approval for a documented redesign;
- reconcile the `clientIntegrityGuard` import path and API contract without substituting an incompatible root-level file;
- recover/reconcile all imports and app registry entries, including Game Sector;
- add desktop restoration, unsaved-work, focus, multi-instance, mobile layout and offline-resume tests;
- pass full TypeScript and production build on the exact proposed integration commit.

Do not add empty placeholders, hide missing sectors, or weaken TypeScript/build gates to manufacture a green result.

### 11.6 Consolidated decision and release gates

**Permitted now:** source recovery, read-only audits, isolated documentation, isolated small repair PRs, deterministic tests and CI verification.

**Not cleared:** merge of the 297-commit audit branch; deployment; Supabase schema/data/policy changes; production restore; broad authentication or permission changes; changes to protected roots or `re_descendants`.

Release acceptance requires all of the following:
1. Complete desktop source/dependency recovery and no unresolved imports.
2. Full TypeScript validation and production build pass.
3. Restore journal, rollback and startup recovery failure matrix pass in isolated fresh-process tests.
4. Offline persistence failure modes and all callers pass deterministic tests.
5. Server-side Owner/non-Owner authorization and session lifecycle tests pass.
6. Backup/restore drill succeeds on an isolated copy with independently checked hashes and record counts.
7. Protected roots, historical records and `re_descendants` are demonstrably unchanged.
8. Every accepted code change is in a small reviewed PR; no broad branch merge by assumption.
9. The deployed artifact, if later Owner-authorized, is proven to correspond to the reviewed commit.

**Current overall state:** documentation and selected hardening tests have advanced; the application is not release-ready. No deployment, SQL/Supabase mutation, merge, or protected-data change is claimed by this update.


## 12. Cross-document consolidation map and conflict controls

The audit branch contains related records that must be read as one evidence set, not merged blindly. The following exact documents were fetched and reviewed on `audit/supabase-application-reconciliation` on 2026-12-05:

| Document | Role in the consolidated record | Handling |
|---|---|---|
| `docs/CONTINUATION_CONSOLIDATION_2026-12-04.md` | Owner sovereignty, delegation boundaries, current repository status and continuation findings | Governing authority statement; reconcile its older branch-head references against current GitHub state |
| `docs/MASTER_BLUEPRINT_ADDITIONS.md` | Architecture-only additions: Systems Coordination Office and Data Governance/Interoperability Authority | Preserve as approved/proposed blueprint additions; not implementation authorization |
| `docs/SECTOR_RELATIONSHIP_CONTRACT.md` | Shared identity/authorization/provenance/audit/sync relationship model and sector inventory | Use as the cross-sector contract; reconcile the seven code-seeded sectors with the eight-sector local snapshot before any normalization |
| `docs/SOURCE_RECOVERY_LEDGER.md` | Exact desktop module recovery inventory and acceptance requirements | Use alongside the Library recovery evidence below; do not treat branch absence as proof that a user-supplied Library artifact never existed |
| `docs/INTEGRATION_RECONCILIATION.md` | Read-only application-to-live-Supabase reconciliation | Design evidence only; no schema/data changes authorized |
| `docs/SUPABASE_LIVE_SCHEMA_MAPPING.md` | Shared-core, additive-domain schema strategy | Reuse existing canonical data where semantics match; do not duplicate concepts wholesale |
| `docs/SUPABASE_MIGRATION_CONTRACT_RISKS.md` | Unapplied `re_*` migration identity/RLS contract defects | Treat proposed migrations as blocked pending a separately reviewed identity mapping and policy redesign |
| `docs/SUPABASE_PERFORMANCE_REVIEW.md` | Read-only index/advisor findings and workload-based priorities | No index changes until measured workload justifies them |

### 12.1 Reconciled architecture principles

All sectors, applications, descendants, AIs, experiments, transactions, integrations and resources belong to one governed ecosystem. They must use consistent identity, capability authorization, lineage, provenance, audit and synchronization contracts. Client-side visibility is not authorization; sensitive actions must be enforced server-side.

The two universal coordination functions are complementary:
- **Systems Coordination:** inventories capabilities, applications, services, dependencies, duplication, justified redundancy, lifecycle and impact.
- **Data Governance/Interoperability:** defines authoritative data ownership, stable identifiers, provenance, lineage, versioning, reconciliation, access boundaries and interoperable contracts.

Neither function outranks the Owner. Both reduce duplication and supervision burden while preserving specialist separation and resilience where justified.

### 12.2 Live Supabase reconciliation — stop conditions

The read-only mapping indicates the live database already has canonical identity, ownership, access, app-instance, version and lineage concepts. The proposed `re_*` migrations must not be applied wholesale.

Specific contract risks recorded in the audit documents:
- proposed `re_profiles.auth_user_id` is the Owner identity field used by the proposed `re_is_owner()`, but the current sync payload does not populate a trusted Auth-to-profile mapping;
- some proposed UCRE/RECOIN policies compare generated profile IDs with `auth.uid()` even though the schema distinguishes `id` from `auth_user_id`;
- the proposed Owner helper requires review of pinned `search_path`, active identity status and cross-migration helper dependencies;
- migration 002 depends on the existing live `is_recursive_earth_owner()` helper, not the newly proposed `re_is_owner()` helper.

These are proposed-migration contract defects, not a claim that the unapplied `re_*` tables are active in production. No SQL, RLS, index, Auth setting or data change is authorized by this register. Preserve all three root registry records and all lineage.

The performance review recorded 61 of 74 foreign keys without a matching leading-column index at the observed schema snapshot, plus two unused-index warnings. Given the very small observed row counts, do not mass-create indexes. Prioritize with query plans and measured workload before changes.

### 12.3 Desktop source inventory reconciliation

Two evidence scopes must remain distinct:
- The audit branch tree did not contain `DesktopEnvironment.tsx`, `EcosystemHubApps.tsx`, `DualEcosystemApps.tsx` or `SystemApps.tsx`.
- The user's Library/conversation supplied recoverable source for `DesktopEnvironment.tsx`, `AtomicEarthView.tsx`, and `DualEcosystemApps.tsx`; historical `EcosystemHubApps.tsx` source was also supplied in the conversation. These artifacts are recovered evidence, not yet integrated into the repository.
- `SystemApps.tsx` remains genuinely unavailable in the reviewed sources.

Therefore, do not state that all four files are absent from every source. The correct status is: several exact files are recovered outside the branch but not integrated; SystemApps remains unavailable; full dependency closure is not yet established.

### 12.4 Unified lifecycle and acceptance vocabulary

Use these statuses consistently across every register, sector and release:
- **Discovered:** identified, not yet assessed.
- **Researching:** evidence gathering underway.
- **Proposed:** design documented; no execution authority implied.
- **Owner-approved:** explicit approval for a defined scope only.
- **In progress:** authorized work underway in its stated boundary.
- **Implemented:** change exists in a named version/commit.
- **Verified:** defined tests passed with recorded evidence.
- **Accepted:** Owner accepts the verified result for its stated purpose.
- **Released:** authorized deployment/release with artifact-to-commit traceability.
- **Blocked:** a dependency, safety, authority or verification gate prevents progress.
- **Deferred:** intentionally postponed with reason and review trigger.
- **Retired:** superseded/disabled through an approved, non-destructive lifecycle process with history retained.

Never collapse “implemented”, “verified”, “accepted” and “released” into one status.

### 12.5 Single source-of-truth policy

This register is the engineering closeout index for current blockers and release gates. The architecture additions, sector relationship contract, source recovery ledger and Supabase-specific analyses remain specialized supporting records. When evidence changes, update the specialized record and this index with the exact commit, test, owner decision and date. Do not create competing copies of root identity, lineage, permissions or authoritative records merely to simplify documentation.


## 13. Sovereign AI, quantum, and self-sustaining ecosystem consolidation

This section consolidates the previously established Owner requirements and the cross-cutting AI/quantum research direction. It is architecture and governance direction only unless a specific implementation is independently evidenced and accepted.

### 13.1 Sovereign AI operating model

Recursive Earth should remain model/provider neutral. No external AI provider, model, API, agent framework, or cloud platform becomes a controlling dependency or a higher authority than the Owner.

The intended layered architecture is:
1. **Owner policy and capability gateway:** central policy decisions, scoped delegation, consent, budget, data classification and audit.
2. **Model/provider adapters:** interchangeable hosted, self-hosted, open-weight and specialist models behind stable interfaces.
3. **Orchestration and task planning:** routes work to suitable models/tools based on capability, cost, privacy, latency, reliability and availability.
4. **Isolated specialist agents:** sector-scoped agents with least privilege, bounded memory, explicit tool allowlists and independent resource budgets.
5. **Evidence and evaluation:** tests factuality, security, policy compliance, output quality, reproducibility and uncertainty.
6. **Human/Owner decision boundary:** recommendations remain proposals; protected execution requires the appropriate Owner authorization.
7. **Continuity layer:** graceful degradation to local models, deterministic software, cached knowledge and manual operation when providers or networks are unavailable.

Required controls:
- separate planning, approval and execution; an agent must not approve its own sensitive action;
- no implicit privilege inheritance between agents or descendants;
- validate tool arguments, external content, structured outputs and inter-agent messages;
- limit tokens, time, retries, concurrency, tool calls and financial spend;
- isolate secrets and sensitive data; do not expose provider credentials to clients or untrusted agents;
- log actor, model/version, prompt or task provenance as policy permits, tool actions, evidence, approvals, result and cost;
- support revocation, emergency stop, replay-safe operations and independent review;
- evaluate models on representative sector tasks before assigning authority or production duties.

Open-weight models, including the previously researched GPT-OSS family, are candidates for controlled evaluation rather than presumed production selections. Benchmark actual hardware, memory, throughput, energy, operational cost, security and quality. A hosted model may be used as a secondary operator, never as the sole irreplaceable source of intelligence or authority.

### 13.2 AI independence and ecosystem continuity

Self-sufficiency means control over essential data, identity, policy, source code, recovery, operational knowledge and the ability to continue core services. It does not mean pretending every external dependency can immediately be eliminated.

Track each critical capability against:
- internal ownership and source availability;
- documented interfaces and exportability;
- provider substitution and portability;
- offline/local fallback;
- data and key custody;
- recovery time and recovery point objectives;
- tested restoration and continuity;
- cost and resource sustainability;
- legal, safety and specialist dependencies that cannot responsibly be self-certified.

Use a staged maturity model: awareness → internally operable → continuity during provider/network outage → independently verifiable → self-improving → sustainable ecosystem contribution. A capability advances only on evidence and a recorded test.

### 13.3 Quantum and quantum-inspired research architecture

Maintain a provider-neutral research architecture with classical computing as the mandatory reference baseline. Distinguish:
- classical high-performance computing;
- quantum-inspired algorithms running on classical hardware;
- quantum simulation/statevector and noisy simulation;
- physical quantum processing unit execution;
- post-quantum cryptography, which is a separate cryptographic transition discipline.

The existing Quantum Sector's 1–6 qubit statevector capability remains preserved. Hardware remains disabled unless the Owner enables both the global integration and the specific user capability.

Research lifecycle:
1. Register the problem, objective, owner, data classification and expected measurable benefit.
2. Establish a reproducible classical baseline.
3. Compare classical, quantum-inspired and simulated quantum approaches.
4. Document algorithm, assumptions, circuit depth, connectivity, shots, noise model, resource estimate and limitations.
5. If hardware is justified, compare eligible providers through an adapter layer; IBM Quantum, Amazon Braket and Azure Quantum are candidates, not exclusive dependencies.
6. Require explicit Owner authorization, scoped credentials, budget and data approval before any physical QPU submission.
7. Verify outputs independently, repeat experiments and compare quality, runtime, cost and energy against the baseline.
8. Record whether a genuine advantage was demonstrated; never infer quantum advantage from novelty, a single run or vendor claims.
9. Retain experiment artifacts, versions, provenance, failures and reproducibility details.

The AI–Quantum Research and Discovery Engine may discover problems, review literature, generate candidate algorithms, run local simulation, design experiments and prepare reports. It cannot silently enable hardware, spend funds, transmit protected data, alter cryptography or authorize its own experiments.

### 13.4 Post-quantum cryptographic readiness

Treat post-quantum cryptography as a separate security workstream, coordinated with the existing identity, key-management and crypto-agility architecture.

The research baseline includes NIST FIPS 203 (ML-KEM), FIPS 204 (ML-DSA) and FIPS 205 (SLH-DSA), with algorithm and implementation status rechecked against current authoritative publications before adoption. Inventory cryptographic uses, data retention horizons, certificates, signatures, key exchange, backups, device links and third-party protocols. Plan crypto agility and staged interoperability testing; do not rotate production keys or replace live algorithms without a separately reviewed, Owner-authorized migration and recovery plan.

### 13.5 Universal care, benefit, improvement and renewal duties

Every sector, application, AI, integration, experiment, business and operational process should be assessed against the same ecosystem duties:
- **Care:** protect people, rights, privacy, safety, accessibility and the environment.
- **Benefit:** define intended beneficiaries and measurable value.
- **Improve:** identify defects and learn from evidence and outcomes.
- **Upgrade:** maintain security, compatibility, performance and usability.
- **Consolidate:** reuse shared capabilities and reduce needless fragmentation while retaining justified specialist redundancy.
- **Sustain:** account for cost, energy, maintenance, skills and continuity.
- **Protect:** preserve identity, authority, data, resources and recoverability.
- **Interoperate:** use documented, permission-scoped interfaces without surrendering control.
- **Verify:** test claims and disclose limitations, confidence and unresolved risks.
- **Account:** preserve provenance, ownership, decisions, dependencies, costs and outcomes.
- **Renew:** safely evolve or retire obsolete components without erasing valuable history.
- **Serve:** contribute measurable value to the wider ecosystem.

A shared Ecosystem Care and Improvement Engine may monitor neglected duties, fragmentation, single-provider exposure, cost, obsolete dependencies, resource waste, unresolved risks and improvement opportunities. It proposes prioritized actions to the Owner; it does not silently change access, spend, deploy, migrate, delete or replace systems.

### 13.6 Decision and implementation status

These requirements are consolidated as architecture direction and Owner requirements. They do not assert that a sovereign model gateway, self-hosted AI fleet, quantum hardware connector, PQC migration, or ecosystem improvement engine is already implemented. Each future implementation needs a bounded specification, dependency and threat analysis, resource estimate, test plan, rollback plan, data-preservation review and explicit authorization appropriate to risk.


## 14. Continuation verification — 5 December 2026

### 14.1 Atomic Earth lifecycle route boundary
- PR #2 remains isolated on `repair/atomic-lifecycle-monotonicity`, draft and unmerged.
- The route previously defaulted missing or invalid `next_stage` values to `simulated`, masking malformed requests and potentially producing an unintended transition.
- The branch now returns HTTP 400 unless `next_stage` is a string matching the declared lifecycle stages, then delegates to the existing monotonic transition guard.
- Latest branch commit: `c342e9a4e2703ff5363000cdf2d6b885222960cd`.
- Branch comparison at inspection: 2 commits ahead of `main`, 0 behind; changed files are `server.ts` and `server/store.ts`.
- Exact route source was re-fetched and inspected. No push workflow run was returned for the latest commit. Runtime tests, full typecheck and production build remain outstanding. Do not merge or call this verified complete.

### 14.2 GAME-SECTOR authorization and capability hardening
- PR #4 remains isolated, draft and unmerged: `repair/game-module-owner-only-access-2026-12-05`.
- The store-level `recordGamePlay` guard checks module existence and denies a non-Owner when `access_policy === 'owner_only'` unless that actor is the module creator. Owner remains permitted.
- Further review found a separate fail-open condition in `hasGameAccess`: a missing/undefined `can_access_game_sector` permission previously passed because the code checked only `!== false`. The PR now requires the literal boolean `true` for non-Owner users.
- The PR also requires the user to see the GAME-SECTOR through `listSectorsForUser`, and filters `sector_scoped` modules against the user's accessible sectors. Owner remains permitted to see all modules.
- The API route calls the store methods after authentication, so authorization is enforced server-side rather than relying on client-side visibility.
- Latest PR #4 commit: `91c0ed94f801bc0581fbc8e356c4f6f818b33e5c`; branch comparison: 2 commits ahead of `main`, 0 behind; one changed file (`server/store.ts`).
- Static source was re-fetched and inspected. No runtime authorization tests, typecheck or build have been established. Keep the PR draft pending tests for Owner, creator, unrelated authorized user, missing/false/string capability, inaccessible sector, sector-scoped module visibility, inactive/paused module and missing module cases.

### 14.3 Encrypted restore rollback — still blocked
- Reinspection of `main` confirms the restore sequence writes the candidate primary, checks its hash/structure/counts, and then promotes it to `.last-good`.
- In the catch path, when primary mutation is flagged, rollback calls `persistToDisk(previousState, { skipLastGood: true })`. That helper records write failures internally rather than throwing. The catch path then treats a clear error flag plus primary-file existence as sufficient to read primary bytes and write them to `.last-good`; it does not compare those bytes against a captured pre-restore primary hash or independently validate the original state.
- The non-mutated catch branch also calls `persistToDisk(previousState, { skipLastGood: false })`, although the restore did not need to rewrite either trusted file. This is unnecessary mutation of recovery artifacts.
- No restore patch was applied. Required design remains: capture exact pre-restore primary and last-good bytes/hashes and missing-file state; write a durable restore journal before mutation; restore original bytes on failure; independently verify restored bytes and hashes; preserve trusted last-good if rollback is uncertain; quarantine/mark unresolved transactions and block unsafe startup writes until Owner recovery. Add write/rename/fsync failure injection and fresh-process restart tests.

### 14.4 Desktop source recovery status
- Repeated Library/conversation searches for `SystemApps.tsx` and `EcosystemHubApps.tsx` did not return either exact source file in the current retrieval results. This is not proof that no copy exists in every possible user device or storage location.
- GitHub branch inventory returned five branches: `main`, the broad audit branch, the documentation consolidation branch, and the two isolated repair branches. No additional source-recovery branch was identified.
- A recursive Git tree read of `main` returned 81 paths (not truncated). None contains `SystemApps.tsx`, `EcosystemHubApps.tsx`, `DesktopEnvironment.tsx`, `AtomicEarthView.tsx`, or `DualEcosystemApps.tsx`; the only matching integrity-guard filename is root-level `clientIntegrityGuard.ts`, not the required `src/lib/clientIntegrityGuard.ts` import path.
- The actual `src/components/desktop/` directory currently contains `ContainedDescendantAppView.tsx`, `DesktopAppIcon.tsx`, `GameSectorView.tsx`, `RecoinEconomyView.tsx`, and `WindowManager.tsx`. This directory listing confirms the desktop orchestrator and several imported modules are absent from `main`.
- Previously recovered `DesktopEnvironment.tsx`, `AtomicEarthView.tsx`, `DualEcosystemApps.tsx` and integrity-guard source remain recovered outside `main` but not integrated. `SystemApps.tsx` remains the known dependency blocker; the full desktop dependency closure is not established.
- No placeholder, old ZIP prototype or substitute component was introduced.

### 14.5 Change boundary and release status
- The only new application-code change in this continuation is the isolated PR #2 route validation update. PR #4 remains an isolated authorization guard under review.
- No change to `main`, Supabase, SQL, RLS, secrets, canonical/historical roots, `re_descendants`, Netlify configuration or deployment was made.
- The docs register itself remains on its documentation-only branch. No production release is authorized or claimed.


## 15. GAME-SECTOR fail-closed permission correction — 5 December 2026

A deeper comparison of `main` and the audit branch exposed an additional authorization mismatch that the earlier PR #4 review had not captured:
- `main` and the initial PR #4 branch used `user.permissions.can_access_game_sector !== false`, which treats an absent/undefined optional permission as an allow.
- The audit branch already used the safer explicit-grant rule and checked sector visibility. PR #4 now carries the minimal equivalent protection into its isolated repair branch rather than merging the broad audit branch.
- Non-Owner access now requires the literal boolean `can_access_game_sector === true`, visibility of GAME-SECTOR through `listSectorsForUser`, and a non-restricted/non-suspended role. Archived and owner-only GAME-SECTOR restrictions remain enforced.
- Module listing now filters `owner_only` modules to the Owner/creator and `sector_scoped` modules to users who can access the referenced sector.
- Latest PR #4 commit: `91c0ed94f801bc0581fbc8e356c4f6f818b33e5c`; static source re-fetched and inspected. No workflow run was returned for this commit. Runtime tests and full build remain outstanding; this is a code-level correction awaiting verification, not a release.
- This correction is isolated to PR #4's `server/store.ts`. No changes to `main`, Supabase, SQL, protected lineage, secrets or deployment.


## 16. Direct GAME-SECTOR mutation-boundary review — 5 December 2026

A further static review of PR #4 found that filtering `sector_scoped` modules in `listGameModules` was not sufficient: callers can submit a module ID directly to `recordGamePlay`, bypassing the listing filter. The play mutation now independently checks that a non-Owner actor can access the module's referenced sector before recording a session.

- Isolated branch: `repair/game-module-owner-only-access-2026-12-05`.
- Latest commit at this register update: `73647a4ce0178259df291693ae9d14d5d9a2255c`.
- The method was re-fetched from that exact branch after the commit; the new guard appears before status checks, score mutation, session creation and persistence.
- The PR remains open/draft/unmerged. No workflow run or combined status was returned for this commit. Runtime authorization tests, full TypeScript validation and production build remain outstanding.
- Required tests include: Owner bypass; authorized user with explicit GAME-SECTOR grant and permitted sector; direct play attempt against an inaccessible `sector_scoped` module; owner-only module by creator and unrelated user; missing/false/string permission values; restricted/suspended actors; inactive modules; missing module IDs.
- This is source-level verification only, not a test pass or production clearance.

### 16.1 Verification and merge boundary
No workflow run or status check was returned for the latest PR #4 commit. Do not infer that absence of checks means success. Keep PR #4 draft and unmerged until the authorization matrix is executed in a reproducible test environment. No changes to `main`, Supabase, SQL, protected roots, `re_descendants`, Netlify configuration or deployment were made.


### 16.2 GAME-SECTOR read-path cross-check — 5 December 2026
A follow-up static inspection checked the general authenticated application-state response as well as the dedicated GAME-SECTOR overview and play route. The general state response calls `listGameModules(user)`; that store method returns no modules when `hasGameAccess(user)` is false and filters owner-only and sector-scoped modules for non-Owners. `listGameSessions(user)` returns only the requesting user's own sessions for non-Owners, with the broader bounded list reserved for the Owner. The dedicated `GET /api/game/overview` route also rejects users without GAME-SECTOR access. No additional read-path patch was made because the inspected methods already enforce these boundaries.

This is a source inspection, not an integration test. It does not prove every UI or API consumer is correctly authorized; the full route/caller matrix remains a release gate. The inspection does not change the outstanding runtime test, TypeScript, build, desktop recovery or encrypted-restore blockers.


## 17. Desktop source-history recovery check — 5 December 2026

A targeted history and repository recovery pass was performed for the two unresolved desktop modules.

### 17.1 `EcosystemHubApps.tsx`
- Prior conversation history records that the Owner supplied a complete `EcosystemHubApps.tsx` source on 4 December 2026, reported as 1,163 lines.
- The historical record and prior recovery notes preserve the upload event and line-count claim, but the actual source body is not available in the retrievable history context.
- A title-only Library search and a recursive Library filename inventory did not return an `EcosystemHubApps.tsx` artifact. The inventory did return the separate `DualEcosystemApps.tsx` artifact; it is not a substitute.
- GitHub content lookup returned 404 for `src/components/desktop/EcosystemHubApps.tsx` on `main` and on `audit/supabase-application-reconciliation`.
- Result: source submission is historically evidenced, but no exact bytes can currently be restored or verified. Do not reconstruct, replace, or commit an inferred implementation.

### 17.2 `SystemApps.tsx`
- No complete `SystemApps.tsx` source, upload body, version, line count, or prior recovery is evidenced in the retrievable history.
- A title-only Library search and recursive Library filename inventory did not return a `SystemApps.tsx` artifact.
- GitHub content lookup returned 404 for `src/components/desktop/SystemApps.tsx` on `main` and on `audit/supabase-application-reconciliation`.
- Result: exact source remains unrecovered. Do not create a placeholder or invent exports/components.

### 17.3 Recovery boundary and next safe action
- Preserve the recovered `DesktopEnvironment.tsx`, `AtomicEarthView.tsx`, `DualEcosystemApps.tsx`, `clientIntegrityGuard.ts`, and other existing source as separate artifacts; do not treat any as a replacement for either missing module.
- The two 404 checks cover the named paths on the two specified refs; they are not proof that no differently named or differently located copy exists in every historical Git object, branch, external workspace, or device.
- No source file, application path, database, protected lineage, permission, secret, or deployment was changed by this recovery check.
- Next recovery target is the original 4 December upload/message containing the 1,163-line `EcosystemHubApps.tsx` body, followed by any original workspace/archive copy of `SystemApps.tsx`. Once exact bytes are recovered, verify hashes, imports/exports, dependency closure, and TypeScript/build tests before integrating.
- Until then, the desktop import/build blocker remains open. This register update records evidence; it does not resolve the missing-source blocker or certify a build.


## 18. Encrypted restore failure-window review — 5 December 2026

The current `main` implementation and the broader audit-branch implementation were re-read at the exact source level. The audit-branch rollback improvement is materially safer, but it is not yet a complete crash-safe restore transaction and must not be treated as release-ready.

### 18.1 Confirmed main-branch defect
- `main` snapshots only the in-memory state reference and the corruption-block flag before restore; it does not capture exact original primary and `.last-good` bytes/hashes.
- After a failed primary write, the catch path calls `persistToDisk(previousState, { skipLastGood: true })`. That helper catches and records write errors internally rather than throwing, so the caller cannot infer successful rollback merely because control returned.
- The catch path may then read the current primary and copy those bytes into `.last-good` without independently proving they match the pre-restore trusted file.
- When no primary mutation is flagged, the catch path still serializes and persists the in-memory state, potentially rewriting both primary and `.last-good` when the restore did not need to touch either file.
- Conclusion: do not use the main-branch failure path as a safe rollback guarantee.

### 18.2 Audit-branch improvement confirmed
- Audit branch `audit/supabase-application-reconciliation`, `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`, captures exact primary and `.last-good` bytes, original existence flags and SHA-256 values before the restore try block.
- Its catch path independently restores each original file (or original absence), reads each back, and verifies its exact SHA-256. It no longer uses `persistToDisk` as the rollback mechanism and does not promote the failed candidate to `.last-good`.
- This corrects the most serious in-process rollback flaw identified on `main`.

### 18.3 Remaining audit-branch failure windows
1. **No durable transaction journal:** neither the inspected main nor audit-branch restore path writes a durable restore-intent marker before replacing the primary file. A process crash after candidate write and before final verification/promotion can leave a structurally valid candidate at the primary path. Startup accepts a structurally valid primary; it has no restore transaction record telling it to finish or block recovery.
2. **Rollback failure is not restart-safe:** audit-branch catch sets `persistenceBlockedOnCorruption = true` if either exact-byte rollback fails, but this flag is process memory only. A new process can load a valid-looking candidate primary because no durable marker survives the process.
3. **Audit durability ambiguity:** `createPreOperationBackup` calls `recordAudit`, which persists state during restore preparation. The catch then restores the byte snapshot taken before those audit writes. This correctly restores original data bytes but can remove restore-approval/failure audit entries from local state; Supabase audit synchronization is a separate best-effort side effect and does not establish a durable local recovery record.
4. **Promotion boundary:** candidate primary verification and `.last-good` promotion are separate writes. A crash or write failure between them needs deterministic startup reconciliation, not a guess based only on which file currently parses.
5. **Filesystem durability:** exact read-back/hash checks verify visible bytes, but crash/power-loss guarantees also depend on atomic-write implementation, file and directory fsync behavior, and the storage platform. These must be inspected and failure-injected rather than assumed.

### 18.4 Required minimal repair design — proposal, not implemented
- Add a versioned, durable restore journal in the same protected state directory. Before any live state mutation, record transaction ID, backup ID, phase, original primary/last-good existence and SHA-256 values, candidate SHA-256, and a reference to the verified pre-restore backup. Write and independently read-back verify the journal.
- Use explicit monotonic phases such as `prepared`, `candidate_written`, `candidate_verified`, `last_good_promoted`, and `committed`. Never infer commit solely from primary-file parse success.
- On startup, resolve any journal before accepting the primary or performing migrations/backfills. If journal state is incomplete or inconsistent, preserve every candidate/original/archive, block ordinary persistence, and require Owner-directed recovery; do not auto-seed.
- On in-process failure, restore exact original file bytes/absence independently and verify them. If any restoration step fails, retain the journal and quarantine/copy the candidate without overwriting trusted last-good. A fresh process must remain fail-closed.
- Record restore approval/failure/completion in a durable transaction/audit record that is not erased when original primary bytes are restored. Avoid depending solely on optional remote synchronization.
- Add deterministic failure injection at journal write/read-back, candidate write/read-back, hash/parse/count validation, last-good promotion, commit marker, rollback write/read-back, and process restart boundaries.
- Test both original-file existence combinations (primary and/or last-good absent), corrupt original files, interrupted phases, rollback failures, and fresh-process startup. Verify original bytes/hashes, candidate preservation, backup archives, in-memory state, audit durability, and protected lineage.
- Review `atomicWriteFile` fsync/rename semantics and directory durability before claiming power-loss safety.

### 18.5 Change boundary
This review is static source inspection only. No application code, tests, main branch, audit branch, database, SQL, protected roots, `re_descendants`, permissions, secrets, Netlify configuration, or deployment was changed. The audit-branch rollback improvement is evidence to reuse selectively, not approval to merge the broad audit branch. The journal and startup reconciliation design remains proposed and awaits explicit Owner approval before code changes.


### 18.6 Existing regression evidence and its limits
- PR #1's `ws1_ws2_hardening.test.ts` adds a source assertion for exact original primary/last-good snapshots, SHA-256 checks and the absence of `persistToDisk(previousState)` in rollback.
- It also injects an exception after the candidate primary write and before `.last-good` promotion, then checks exact restoration of both files and in-memory state.
- PR #1's recorded workflow run `47335347022` (commit `006a96c40e640d9a2d78d3f6ef07c1ac0a1c20ce`) reports 61 tests, 59 passed, 0 failed, 2 intentional local-only skips, with focused server/registry TypeScript validation passing. This is evidence for the audit-branch regression suite at that tested commit, not for `main`, PR #2/#4 heads, or the latest documentation commits.
- The regression does **not** inject failure into the rollback writes themselves, kill/restart the process between phases, verify startup journal reconciliation, or prove fsync/directory durability. Those remain required tests. PR #1 remains a broad draft and must not be merged wholesale.


### 17.4 Exact historical message locator
- Personal-context history search identifies the inline `EcosystemHubApps.tsx` paste at approximately **4 December 2026, 08:09 UTC** and records it as a complete 1,163-line TSX message. It is not recorded as a separately uploaded attachment with a file ID or retrievable file artifact.
- A targeted follow-up retrieval for the beginning of that message returned no matching conversation/source text. The historical locator is therefore useful for locating the original chat message in the user's chat history, but it is not a source recovery.
- The earlier `DesktopEnvironment.tsx` paste is separately located at approximately 07:19 UTC; its imports establish the expected `./EcosystemHubApps` and `./SystemApps` dependency names, not the implementation of either module.
- No `SystemApps.tsx` source message or attachment is evidenced by the retrieved history.


### 18.7 Atomic-write primitive inspection
- Audit-branch `server/backupManager.ts` blob `9d104e748da7a49322f725c874537427a22600b8` implements `atomicWriteFile` by writing a same-directory temporary file, looping until all bytes are written, calling `fsyncSync` on the file, closing it, and renaming it over the target.
- It then attempts to fsync the containing directory, but catches and suppresses any directory-open/fsync error as unsupported. Therefore file-content flush is explicit; directory-entry durability is best-effort and cannot be reported as a verified guarantee on every host/filesystem.
- Neither inspected `server/store.ts` nor `server/backupManager.ts` contains a restore journal or startup transaction-reconciliation marker.
- This narrows the storage review: preserve the existing atomic-write primitive, but expose/report directory-fsync capability or platform limitation in the recovery protocol and test on supported deployment filesystems. Do not claim universal power-loss durability from read-back hashes alone.



## 19. Desktop source recovery and exact integration status — 5 December 2026

This section supersedes the earlier statement that the recovered desktop files were not yet integrated. The exact Library artifacts were re-read, materialized for source inspection, and restored to their expected repository paths on an isolated branch. The original missing-source distinction remains important: two required modules are still unavailable.

### 19.1 Exact source artifacts restored

The following files were recovered from the user's Library and committed without source edits to branch `recovery/desktop-source-integration-2026-12-05`, stacked on PR #5:

| Source | Library size | Lines | SHA-256 of raw Library artifact | Repository path |
|---|---:|---:|---|---|
| `DesktopEnvironment.tsx` | 65,885 bytes | 1,771 | `0e637fe12d098f23e6b00be9634470a9c5ad478b974ea9bbd95bb110d8c6917e` | `src/components/desktop/DesktopEnvironment.tsx` |
| `DualEcosystemApps.tsx` | 38,582 bytes | 941 | `09b90f7de7246508648f3c2e568ff3431d3a5d55a9efe38b224949f3bcc24da6` | `src/components/desktop/DualEcosystemApps.tsx` |
| `AtomicEarthView.tsx` | 19,809 bytes | 478 | `108f8124073345cb5af99a2cd929e05d1ff841be917d077910a2cf8b4f171f0f` | `src/components/desktop/AtomicEarthView.tsx` |
| `clientIntegrityGuard.ts` | 1,818 bytes | 57 | `7c72a6a1780aa27d2a443bd5aa4402d2ce9c6b5ca8289ec7cdb998a42d1a9103` | `src/lib/clientIntegrityGuard.ts` |

Each file was fetched back from GitHub after creation and its text content compared exactly with the Library read result; all four read-backs matched. The DesktopEnvironment file's recorded SHA-256 and byte size also match the previously recovered source record.

PR #6: https://github.com/afekaye/Recursive-earth-/pull/6  
Head: `bbfc4ac154a9b4163e0134e6cd958480192a9f58`  
Base: PR #5 branch `repair/test-foundation-game-authorization-2026-12-05` at `727076cb2e81bbaaa37e3dae56c3d5eadf6d80cf`  
State: open, draft, unmerged. No workflow run was returned for the PR #6 head at the time of this update.

### 19.2 Remaining source closure blockers

The restored DesktopEnvironment imports these two still-unavailable modules:
- `./EcosystemHubApps`: the complete 1,163-line historical user paste is evidenced at approximately 4 Dec 2026 08:09 UTC, but its body is not currently retrievable as a file or complete message text.
- `./SystemApps`: no complete source artifact or historical source body has been located.

Do not create placeholders, infer exports, substitute older ZIP prototypes, or remove the imports merely to make Vite pass. Recover exact source or prepare a separately reviewed redesign with explicit Owner authorization.

### 19.3 New direct source findings in DesktopEnvironment

Static inspection of the exact recovered 1,771-line source confirms these concrete repair targets:

1. **Restore/registry race:** the window hydration effect depends only on `user.id` but filters saved windows through `appById`. A descendant app not yet present in the initial registry can be dropped. If the filtered list becomes empty, the effect still marks restoration complete; the persistence effect can then write an empty window list over the previously saved snapshot.
2. **Active-window validation:** the restored `activeInstanceId` is accepted without verifying that it identifies a restored, non-minimized window. Select a valid restored active window or a deterministic visible fallback.
3. **Dirty-close bypass:** the window frame has a local unsaved-work confirmation, but the parent close handler removes a window without checking `isDirty`. The App Manager and System Monitor receive that direct handler and can bypass the frame's local confirmation. The frame callback currently drops its optional force argument.
4. **Dirty back-navigation:** `handleBackWindow` can replace the app shown inside a dirty window when history has more than one entry. This can discard the prior app's in-memory draft.
5. **Layout reset:** Settings invokes `setWindows([])` directly and clears all windows without checking whether any are dirty.
6. **Dirty-state persistence:** saved window snapshots explicitly rewrite every window with `isDirty: false`. The snapshot stores window metadata, not the child application's form/editor state; it must not be described as preserving unsaved application content across reloads.
7. **Concurrent snapshots:** window-state saves are launched independently from an effect. Add ordering/revision protection and explicit handling of the existing boolean save result before claiming deterministic persistence.

The desktop UI already preserves work when minimizing a window, and the recovered source has an explicit Game Sector app ID and render branch. The Game Sector's visibility/access still depends on the server-side registry and authorization contracts; a shortcut alone is not proof of access.

### 19.4 Required repair sequence

- Complete the missing source closure first; verify every import/export and registry-to-renderer mapping.
- Add a single parent-level pending-action guard for close, back-navigation and layout reset. Keep the local frame confirmation only if it cannot conflict with the centralized guard. All direct callers must use the same guarded action.
- Preserve unrecognized saved window records until the descendant registry is ready; never replace a nonempty snapshot with an empty list merely because an app is not yet registered.
- Validate active window identity against restored non-minimized windows.
- Define an explicit draft persistence contract per app. A window metadata snapshot is not a substitute for serializing application drafts.
- Serialize/revision-order snapshot writes; report storage failures to the user.
- Add deterministic tests for delayed descendant registration, empty/invalid snapshots, active minimized/missing IDs, direct close from App Manager/System Monitor, dirty back-navigation, dirty reset, reload with dirty drafts, and concurrent writes.
- Run full typecheck, production build and the existing persistence/GAME-SECTOR suite on the exact integrated commit.

### 19.5 Current verification and release boundary

The latest verified PR #5 workflow remains the only exact CI evidence available for the test foundation: 16 passed, 0 failed, 1 intentional skip; server/test TypeScript passed; full-project TypeScript and production build failed. The build log specifically identifies the missing DesktopEnvironment import on the PR #5 head. PR #6 restores that file but no workflow run has yet been returned for its head; do not claim the build is fixed.

The connected Netlify project `recursive-earth-app` returned no deploy records in the current read-only check. No deployment is verified.

No PR was merged. No SQL/Supabase, permissions, secrets, canonical/historical roots, `re_descendants`, production configuration, Netlify settings or deployment was changed in this source-recovery pass.



## 20. Canonical TypeScript project boundary and CI reconciliation — 5 December 2026

### 20.1 Confirmed executable entrypoints

The repository contains older root-level duplicate files alongside the active source tree. The current browser entry is `index.html` → `src/main.tsx` → `src/App.tsx`. The Node application entry is root `server.ts`, which imports its implementation from `server/**` and shared types/helpers from `src/**`. The two root test files are `ws1_ws2_hardening.test.ts` and `game-sector-authorization.test.ts`.

The all-files default TypeScript project had been compiling unreferenced root-level duplicate source files such as root `App.tsx`, `store.ts`, `supabaseSync.ts`, `offlineSync.ts`, `desktopRegistry.ts`, and root copies of frontend components. These files are preserved; no deletion or move was made. They are not imported by the active browser or server entrypoints.

### 20.2 Isolated project-scope correction

PR #7: https://github.com/afekaye/Recursive-earth-/pull/7  
Branch: `repair/canonical-typescript-project-scope-2026-12-05`  
Head: `c021eff0fec08920db4eff042b72f5dd0b53e668`  
Base: PR #6 source-recovery branch `recovery/desktop-source-integration-2026-12-05`  
State: open, draft, unmerged.

Changes:
- Added `tsconfig.project.json` with explicit active roots: `src/**/*.ts`, `src/**/*.tsx`, `server/**/*.ts`, `server.ts`, `vite.config.ts`, and the two test files.
- Updated `bun run lint` to run `tsc --noEmit -p tsconfig.project.json`.
- Preserved the prior all-files sweep as `bun run typecheck:legacy`; it is not represented as passing.
- Renamed the CI job to “Canonical application and server TypeScript validation”.
- Inherited the existing compiler options and did not weaken strictness, add error suppressions, or delete legacy files.

This is a project-boundary correction, not a claim that the app currently typechecks.

### 20.3 Exact CI evidence — run 47470085654

| Gate | Result |
|---|---|
| Persistence + authorization tests | PASS — 16 passed, 0 failed, 1 intentional skip |
| Server/test TypeScript | PASS |
| Canonical application/server TypeScript | FAIL — 6 errors, all tied to the two unavailable desktop modules and callback props from the missing SystemApps exports |
| Production build | FAIL — exactly two unresolved imports: `./EcosystemHubApps` and `./SystemApps` |

The six canonical TypeScript errors are:
- Cannot find module `./EcosystemHubApps`.
- Cannot find module `./SystemApps`.
- Four implicit-any callback parameters on `FilesManagerApp`, `UniversalSearchApp`, and `AppManagerApp` usages. These component prop types are supplied by the missing SystemApps module; do not invent annotations until its exact interface is recovered.

The earlier all-files sweep on PR #6 reported 238 errors. The explicit active project configuration reduces the canonical app/server check to the six errors above while retaining the old broad sweep as a separate command. This establishes that the immediate canonical build/typecheck blocker is source closure, not hundreds of active-source defects.

### 20.4 Next steps

1. Recover exact `EcosystemHubApps.tsx` source body and complete `SystemApps.tsx` source; history evidence alone is not source bytes.
2. Re-run canonical typecheck and build on the exact source-closure commit.
3. Only then apply and test the DesktopEnvironment lifecycle repairs in section 19.4.
4. Keep the legacy root-level source copies preserved and separately inventoried; decide their long-term archival status only after confirming no hidden tool or script depends on them.
5. Do not merge PR #6 or #7 until the full dependency graph, active typecheck, build, and desktop regression tests pass.

No runtime behavior, SQL/Supabase, secrets, permissions, protected roots, `re_descendants`, Netlify settings, or deployment was changed by PR #7.



## 21. Offline persistence failure semantics and desktop hydration repair — 5 December 2026

### 21.1 Implementation branch

PR #8: https://github.com/afekaye/Recursive-earth-/pull/8  
Branch: `repair/offline-storage-failure-semantics-2026-12-05`  
Head: `1195514862c5025ef20ab038b673c60806322e5a`  
Base: PR #7 canonical TypeScript scope branch  
State: open, draft, unmerged.

### 21.2 Implemented changes

- IndexedDB snapshot save returns a boolean instead of swallowing failure and reporting apparent success.
- Snapshot reads now distinguish `found`, `missing`, and `unavailable`; malformed/unreadable data is not silently treated as absent.
- Queue reads return `null` on storage failure rather than an empty list; queue entries are sorted by creation timestamp and stable ID before replay.
- IndexedDB connections close after operations; transaction errors, aborts, and blocked opens are surfaced.
- The app leaves existing in-memory queue state untouched when storage is unreadable, does not reconcile an unreadable queue, and displays local storage warnings.
- Desktop restore no longer filters saved windows through an incompletely hydrated app registry. Valid unknown descendant app IDs remain in the snapshot.
- Restored active-window IDs are checked against non-minimized restored windows; fallback is the highest-z visible window.
- Invalid or unavailable window snapshots do not mark hydration complete and do not trigger an empty-state overwrite.
- Window snapshot writes are queued by revision so an older in-flight write cannot become the final snapshot after a newer state change.
- New helper `src/lib/desktopWindowState.ts` validates window snapshots without deleting invalid source data; tests cover unknown app IDs, invalid active IDs, minimized active IDs, and invalid snapshot entries.

### 21.3 Exact CI evidence — run 47470710224

| Gate | Result |
|---|---|
| Persistence, authorization, offline and desktop tests | PASS — 21 passed, 0 failed, 1 intentional skip |
| Server/test TypeScript | PASS |
| Canonical application/server TypeScript | FAIL — exactly 2 errors, both missing desktop imports |
| Production build | FAIL — exactly the same 2 unresolved desktop imports |

The four callback implicit-any errors from the previous canonical typecheck run are gone. The only remaining canonical TypeScript errors are:
- `src/components/desktop/DesktopEnvironment.tsx`: cannot find `./EcosystemHubApps`.
- `src/components/desktop/DesktopEnvironment.tsx`: cannot find `./SystemApps`.

This verifies the new offline and desktop hydration logic against the current test suite, but does not clear the two source-closure blockers.

### 21.4 Remaining limitations

- The window snapshot stores window metadata, not the child app's in-memory form/editor data. This is not full unsaved-draft persistence.
- Direct close callbacks from App Manager/System Monitor, dirty back-navigation, and Settings layout reset still need one centralized dirty-work guard.
- Before-unload warning and app-specific draft serialization still need review.
- Multi-tab races, quota exhaustion, browser restart and transaction-abort behavior need browser-level tests.
- No source reconstruction for `EcosystemHubApps` or `SystemApps` is permitted.

No SQL/Supabase, secrets, permissions, canonical/historical roots, `re_descendants`, Netlify settings or deployment changed in PR #8.



## 22. Centralized desktop dirty-work action guard — 5 December 2026

### 22.1 Implementation branch

PR #9: https://github.com/afekaye/Recursive-earth-/pull/9  
Branch: `repair/desktop-unsaved-work-guards-2026-12-05`  
Latest head: `50a6a617d5cb6ecf23d136fcb2790b16708769ac`  
Base: PR #8 offline persistence branch  
State: open, draft, unmerged.

### 22.2 Guarded actions

- Direct close callbacks used by App Manager and System Monitor now pass through the parent dirty-window guard.
- Window frame close now forwards its optional force argument; the existing local confirmation remains and is not duplicated.
- Back-navigation prompts before replacing a dirty in-window route. When no previous route exists, Back minimizes the window and preserves it.
- Settings layout reset prompts before clearing dirty windows.
- Sign-out prompts before closing windows that report unsaved work.
- A shared alert dialog offers Keep Editing or Discard and Continue; Escape cancels the pending action.
- Browser before-unload warning is installed whenever any open window reports dirty state.
- Pure action-decision helper tests cover close, clean/missing close, back with/without history, reset, and sign-out.

### 22.3 Exact CI evidence — run 47471123549

| Gate | Result |
|---|---|
| Tests | PASS — 27 total, 26 passed, 0 failed, 1 intentional skip |
| Server/test TypeScript | PASS |
| Canonical application/server TypeScript | FAIL — exactly 2 missing desktop imports |
| Production build | FAIL — the same 2 missing desktop imports |

The only remaining canonical TypeScript errors are unresolved imports for `./EcosystemHubApps` and `./SystemApps`. Four callback implicit-any errors that reappeared during the first guard commit were corrected with explicit boolean/string callback types and are no longer present.

### 22.4 Dirty-state coverage gap — do not overclaim

The parent guard only protects data when the child app reports `onDirtyChange`. Static review found existing callbacks in Descendant Forge, Reverse Engineering, AFEKAYE and Contained Descendant. The following available modules contain editable local state but currently have no dirty callback:
- `AtomicEarthView.tsx`
- `DualEcosystemApps.tsx` (Negative overview, sandbox and Balance evaluation)
- `GameSectorView.tsx`
- `RecoinEconomyView.tsx`
- `QuantumSectorView.tsx`

The unavailable `SystemApps.tsx` and `EcosystemHubApps.tsx` also prevent a complete editor audit. Add app-specific dirty tracking and ensure successful saves clear only the corresponding saved draft. Do not mark the entire desktop clean when a separate form still contains unsaved work.

Window metadata persistence is not app form/editor persistence. The before-unload guard is a warning, not a durable draft backup. Durable per-app draft serialization remains a separate requirement.

No SQL/Supabase, secrets, permissions, protected roots, `re_descendants`, Netlify settings or deployments changed in PR #9.
