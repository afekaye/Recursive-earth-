# Recursive Earth — Source Recovery Ledger

> **Superseding update — 5 December 2026:** The desktop source-recovery blocker described in the historical 4 December entries below is resolved in `main` by merge commit `905e769244e0eeac77c8e8f43c219cc0d6f556bd` (PR #20). The following modules are now present in `main`: `DesktopEnvironment.tsx`, `WindowManager.tsx`, `DesktopAppIcon.tsx`, `EcosystemHubApps.tsx`, `DualEcosystemApps.tsx`, `SystemApps.tsx`, `ContainedDescendantAppView.tsx`, `GameSectorView.tsx`, and `RecoinEconomyView.tsx`. The application integration, persistence/authorization tests, full TypeScript validation, server/test TypeScript validation, and production build all passed GitHub Actions on the exact PR head before merge. Historical findings below are retained as an audit trail and must not be read as the current repository state. Remaining separate blocker: live Supabase sync is deliberately fail-closed until the existing live schema is mapped to the application contract; no SQL or live database change was made.

**Updated:** 4 December 2026  
**Working branch:** `audit/supabase-application-reconciliation`  
**Repository:** `afekaye/Recursive-earth-`  
**Rule:** never replace a supplied module with a fabricated placeholder or an older prototype.

## Current desktop source inventory

| Module | Evidence | Repository state | Recovery / next action |
|---|---|---|---|
| `src/components/desktop/DesktopEnvironment.tsx` | User supplied a 1,772-line source in the 4 December conversation; source was referenced again in the review sequence | Missing from the current branch tree; no matching path/commit found in repository search | Exact body must be recovered from the original conversation artifact or original development workspace. Preserve the import in `src/App.tsx`; do not stub it. |
| `src/components/desktop/WindowManager.tsx` | Directly fetched from the current audit branch; 354 lines | Present | Keep as the existing window-management implementation. Apply the approved safety changes only after reviewing its exact code and integration with the recovered desktop environment. |
| `src/components/desktop/DesktopAppIcon.tsx` | Confirmed in current branch tree | Present | Retain and verify its props against the recovered desktop source. |
| `src/components/desktop/EcosystemHubApps.tsx` | User supplied a 1,163-line source in prior conversation | Missing from current branch tree; no matching repository code-search result | Recover exact supplied source; do not recreate from a feature summary. |
| `src/components/desktop/DualEcosystemApps.tsx` | User supplied a 942-line source in prior conversation | Missing from current branch tree; no matching repository code-search result | Recover exact supplied source; do not recreate from a feature summary. |
| `src/components/desktop/SystemApps.tsx` | Identified as an expected desktop integration module during source inventory | Missing from current branch tree; no exact source body confirmed in the currently accessible artifacts | Search original development workspace and conversation artifacts; do not invent an implementation. |
| `src/components/desktop/ContainedDescendantAppView.tsx` | Confirmed in current branch tree | Present | Retain; validate integration after the desktop parent is recovered. |
| `src/components/desktop/GameSectorView.tsx` | Confirmed in current branch tree | Present | Retain; verify discoverability and desktop registration after parent recovery. |
| `src/components/desktop/RecoinEconomyView.tsx` | Confirmed in current branch tree | Present | Retain; verify registration and permissions after parent recovery. |

## Recovery searches completed

- Inspected the current audit-branch tree at commit `317540b5ca4b7e90f8b586b90a10accca66a48e2`.
- Searched repository code for `DesktopEnvironment`, `EcosystemHubApps`, `DualEcosystemApps`, and `SystemApps`; no matching indexed source results were returned.
- Searched the accessible ChatGPT Library recursively. It contains three older Recursive Earth ZIP prototypes, a large SQL schema export, and audit/blueprint documents, but no current TypeScript desktop source tree.
- The older ZIP archives are explicitly reference-only. They are not the current canonical TypeScript application and must not be used to replace its modules.
- The 20-line “Interfaces & Arrays” TypeScript example supplied in this review sequence is a standalone teaching example; it is not a Recursive Earth module.

## Approved desktop acceptance requirements

1. Restore saved descendant windows only after the descendant/window registry is ready.
2. Prevent accidental closure of windows containing unsaved changes; make the confirmation and save/discard behavior explicit.
3. Validate a restored active-window ID against the actual restored window set; fall back safely when the ID is stale.
4. Preserve window state and user work across minimize, restore, switching, and reload.
5. Keep Owner-only controls and permissions enforced by the server, not only hidden in the desktop UI.
6. Keep game, RECOIN, contained descendant, ecosystem hub, and system apps discoverable through the existing desktop registry without duplicating app definitions.

## Additional desktop registry hardening

A review of the existing `src/lib/desktopRegistry.ts` found that three non-Owner sector visibility checks denied access only when a permission flag was explicitly `false`. Missing or undefined flags therefore failed open in the desktop catalogue. The audit branch now requires explicit `true` for non-Owner access to `app:game_sector`, `app:recoin_economy`, and `app:atomic_earth`; Owner access remains governed by the existing Owner role branch, and Restricted/Suspended users remain excluded. A dedicated regression suite covers missing flags, explicit grants, restricted users, and Owner access. This is UI visibility hardening only; server-side authorization remains mandatory.

## Descendant/sector authorization repair

A server-side review found that `listDescendantsForUser()` previously treated a `sector_scoped` descendant as visible to any non-Owner whenever its sector was not explicitly `owner_only`; it did not inherit the sector's `allowed_user_ids` or archived-state filter, and a missing sector could fall through as visible. The audit branch now derives the visible sector ID set from `listSectorsForUser()` and requires a scoped descendant's sector to be in that set. Owner-owned descendants retain the existing owner path; `owner_only` descendants remain excluded from non-Owners; `authorized_loves` retains its existing behavior. A runtime regression test covers excluded/allowed users, archived and owner-only sectors, missing sectors, and creation attempts against inaccessible versus explicitly permitted sectors. The `createDescendant()` path now rejects a non-Owner target sector unless it is present in that actor's visible-sector set, and records a denial audit event. This is a server-side access-control repair, not merely UI hiding.

## Latest CI verification

- Run `47308507115` on commit `5aa580746242c39248b22d2ebb7e101ccec7ecea`: **20 passed, 0 failed, 2 intentional local-only skips**. Both new descendant sector authorization tests passed, as did all four desktop registry permission tests and the existing restore/Supabase hardening tests.
- Run `47308771447` on commit `1552ae84125120cb137d1e5dcdf9747f2661a8d6`: regression tests passed; the new focused server/registry TypeScript validation passed. The full application TypeScript check and Vite production build remain blocked by the unresolved exact-source import `src/components/desktop/DesktopEnvironment` in `src/App.tsx`.
- Run `47309349499` on commit `a52ebe7facde8737f7907bd0ed7181ef24abe38d`: **21 passed, 0 failed, 2 intentional local-only skips**; focused server/registry TypeScript validation passed. The new Reverse Engineering target-access guard test passed. Full application typecheck/build remain blocked only by the missing DesktopEnvironment source.
- Run `47309505077` on commit `8d05618789b311ee9331f140016a873fa784f9bb`: **22 passed, 0 failed, 2 intentional local-only skips**; focused server/registry TypeScript validation passed. The descendant integrity metadata visibility test passed. Full app typecheck/build remain blocked by the exact missing DesktopEnvironment module.
- Run `47310159557` on commit `362baf3bc632a376dfaaf54f438970f315430e6d`: **23 passed, 0 failed, 2 intentional local-only skips**; focused server/registry TypeScript validation passed. The new injected mid-restore failure test passed, proving exact-byte rollback after primary-write failure.
- Run `47310659224` on commit `e8045054e82f2a5ddac30e45d340aa3e02c83e48`: **23 passed, 0 failed, 2 intentional local-only skips**; focused server/registry TypeScript validation passed. The new connection-gateway sector visibility assertions passed.
- Run `47310953066` on commit `0e3e2f5397c690a3a28aa1aec22d3b8ae0342814`: **24 passed, 0 failed, 2 intentional local-only skips**; focused server/registry TypeScript validation passed. The new channel sector/descendant/action allowlist tests passed.
- Run `47311142742` on commit `efc5ab83cd295f6f16e51a2e26715079528ff23e`: **24 passed, 0 failed, 2 intentional local-only skips**; focused server/registry TypeScript validation passed. The new channel-listing metadata visibility checks passed.
- Run `47311433824` on commit `024550900233ddaaa5add518ce61e42ebb350cfc`: **24 passed, 0 failed, 2 intentional local-only skips**; focused server/registry TypeScript validation passed. The probe test verifies scope denial occurs before status disclosure and returns no channel metadata.
- No full build or release readiness is claimed.

## Build gate

The current workflow runs regression tests successfully (14 passed, 0 failed, 2 intentional local-only skips). TypeScript and Vite production build are blocked at the first unresolved import:

```text
src/App.tsx(3,36): Cannot find module './components/desktop/DesktopEnvironment'
```

Do not suppress this diagnostic, remove the import, create a placeholder component, or claim release readiness. Full verification resumes after the exact canonical desktop source is restored.

## Dual-ecosystem snapshot privacy repair

The authenticated ecosystem overview previously returned all NEGATIVE sandbox runs, BALANCE comparison reports, and ecosystem checkpoints to every signed-in user. These records carry creator attribution and checkpoints may include full descendant snapshots. The snapshot method now takes the authenticated actor and filters those collections to the creator's records; the Owner retains full visibility. Ecosystem face configuration remains shared. Runtime tests verify Steward isolation and Owner-wide visibility.

Latest completed run 47311775193 on commit b328d8a93f994767c0be0c2f733bc80a2f0d764b: 25 passed, 0 failed, 2 intentional local-only skips; focused server/registry TypeScript validation passed.
## GAME-SECTOR server permission repair

The server's hasGameAccess() check previously treated a missing can_access_game_sector flag as permission granted and did not apply the sector's allowed_user_ids. It now requires explicit true for non-Owners and requires the GAME-SECTOR to be present in the actor's visible-sector set. Restricted/Suspended roles remain denied; Owner retains the existing override.

Run 47312006874 on commit a416b3f599b883e9272b74deb285716490e6724b: 26 passed, 0 failed, 2 intentional local-only skips; focused server/registry TypeScript validation passed.
## RECOIN and Atomic Earth permission/privacy repair

- Added server-owned hasRecoinAccess() and hasAtomicEarthAccess() checks. Non-Owners require explicit true permission flags; Restricted/Suspended roles fail closed.
- RECOIN status, economy overview, Love contribution, value registry, and transfer APIs now use the same gate. Store-level transfer/contribution/value-asset methods also enforce it; denied users receive empty private economy collections.
- Atomic Earth overview is actor-scoped: non-Owners see only their own projects, linked digital twins, and their own reinvestment records; Owner retains full visibility. Overview snapshot now passes the authenticated actor.
- Atomic Earth create, lifecycle advance, and reinvestment paths enforce access; non-Owners may advance only their own project and may attach reinvestments only to their own project ID/title. Reinvestment records now carry creator attribution.
- Runtime coverage verifies missing permission flags, explicit grants, Restricted role denial, Owner override, private overview filtering, project ownership, and reinvestment scope.

Run 47312663015 on commit 35134c7c198a6d055172621284687dc638ad9469: 27 passed, 0 failed, 2 intentional local-only skips; focused server/registry TypeScript validation passed. Full app typecheck and production build remain blocked by the exact missing DesktopEnvironment source.
Route-level contract regression now verifies that the RECOIN status/economy/transfer and Atomic Earth overview/project endpoints invoke the same server-owned access predicates, and that the ecosystem overview passes the actor to the Atomic Earth snapshot. Latest run 47312982400 on commit 6d81892d3cbc2f41d6afd2ee162a5fba3456a399: 28 passed, 0 failed, 2 intentional local-only skips; focused server/registry TypeScript validation passed.

## Additional cross-sector least-privilege hardening — 4 December 2026

- GAME-SECTOR direct-ID play requests now enforce owner_only and sector_scoped module visibility, matching catalogue filtering.
- System Monitor is Owner-only in the desktop registry; /api/system/telemetry requires Owner authorization server-side.
- OS Intelligence profile listing and its API route now enforce the existing explicit capability helper. Desktop catalogue visibility also requires explicit can_use_os_intelligence for non-Owners.
- Restricted and suspended roles are denied WILL, OS Intelligence, Social community/message access, Sponsorship overview/request creation, NEGATIVE challenge submission, and UCRE listing/creation, even if stale or manually supplied capability flags are true.
- Added runtime tests for direct-ID GAME-SECTOR access and restricted/suspended cross-sector boundaries, plus desktop registry and telemetry route checks.
- Run 47313773933 on commit 00cc829be3825cd57eb3f1869b4a1b9254cfc43a: 35 passed, 0 failed, 2 intentional local-only skips. Focused server/registry TypeScript validation passed. Full application typecheck and production build remain blocked by the exact missing src/components/desktop/DesktopEnvironment source.

## Remaining role-capability and restricted-account hardening

- OS Intelligence now requires explicit access in the desktop registry, store registration/listing, and API route; newly created users default to Owner/Steward only unless the Owner explicitly grants the flag.
- Quantum simulation and Quantum Advisor routes require the quantum-simulation capability for non-Owners. Physical QPU requests additionally require the global hardware policy and explicit per-user can_connect_quantum_hardware=true; missing flags deny.
- External connection channels require explicit per-user can_share_external=true; channel listing and direct probes enforce this before exposing channel details.
- Restricted/Suspended accounts are explicitly denied WILL, OS Intelligence, social community visibility/posting, sponsorship governance/request creation, UCRE registration, and NEGATIVE challenge execution even if a stale permission flag is true.
- System Monitor desktop visibility and system telemetry API are Owner-only.

Run 47313773933 on commit 00cc829be3825cd57eb3f1869b4a1b9254cfc43a: 35 passed, 0 failed, 2 intentional local-only skips; focused server/registry TypeScript validation passed. Full application typecheck/build remain blocked by the exact missing DesktopEnvironment import.
## Restricted/Suspended role boundary completion

- Restricted users now see only public-read or explicitly assigned sectors and only descendants within their visible sectors (plus their own records); Suspended users receive no sector/descendant listings.
- Restricted/Suspended roles are denied descendant creation/export, inter-descendant bridge calls, Connection Governance evaluation/channel probes, Reverse Engineering, and descendant integrity metadata even if stale permission flags are true.
- NEGATIVE sandbox execution and BALANCE evaluation are blocked for Restricted/Suspended roles; related role-boundary tests cover stale true flags.

Latest completed run 47314486924 on commit dcaf228c6fe9ee3abc696ea664fb20e8262da6e5: 38 passed, 0 failed, 2 intentional local-only skips; focused server/registry TypeScript validation passed. Full app typecheck/build remain blocked by the missing DesktopEnvironment module.

## RECOIN privacy, transfer boundaries, and latest sector verification — 4 December 2026

- Non-Owner RECOIN views now return only the actor's own contribution records, value-registry records, ULVEES exchanges, and canonical user wallet. Treasury, reserve, intelligence, and descendant wallet records remain Owner-only.
- Non-Owner transfers may go only to the canonical ecosystem Treasury; only the Owner may move RECOIN to reserve, intelligence, or descendant wallets. Peer-to-peer user-wallet transfers are paused until the Verified Loved Ones relationship-verification, recipient-consent, and Owner-authorization workflow exists.
- Important remaining gap: the approved Verified Loved Ones Network's privacy-preserving relationship verification, recipient consent, and Owner authorization records are not yet represented in the current schema/runtime. The transfer hardening above is not a substitute for that full consent workflow; do not describe the network as implemented or fully compliant yet.
- GAME-SECTOR now enforces owner_only and sector_scoped visibility in catalogue listing and direct-ID play; parent-module references must resolve to a module visible to the actor.
- Restricted/suspended role denials now cover WILL, OS Intelligence, Social, Sponsorship, NEGATIVE challenge/sandbox, BALANCE route, UCRE, game, RECOIN, Atomic Earth, descendant and reverse-engineering surfaces; system telemetry is Owner-only.
- Latest completed verification run 47314836271, commit 464d534b3b03ca62d984533420b58e2c51355a7c: 38 passed, 0 failed, 2 intentional local-only skips. Focused server/registry TypeScript validation passed. Full app typecheck and Vite build currently stop at the first missing import src/components/desktop/DesktopEnvironment in src/App.tsx; the repository tree also lacks EcosystemHubApps.tsx, DualEcosystemApps.tsx, and SystemApps.tsx.
- GitHub tree audit at the latest commit still shows these desktop files missing: DesktopEnvironment.tsx, EcosystemHubApps.tsx, DualEcosystemApps.tsx, SystemApps.tsx. WindowManager.tsx and DesktopAppIcon.tsx are present. Conversation-history search confirms the user's 1,772-line DesktopEnvironment.tsx was pasted, but no complete retrievable body or complete copies of the other three files were found. No replacement was fabricated.


## Descendant mutation and RECOIN issuance controls — 4 December 2026

- Restricted/suspended creators cannot evolve descendant versions or alter descendant policies, even if their stale permission flags or ownership of the descendant would otherwise pass creator checks.
- Contained descendant launches for Restricted/Suspended users expose no evolve, fork, export, policy-edit, or external-bridge actions; read-only launch visibility remains governed by descendant and sector visibility.
- RECOIN verified rewards and login rewards now require explicit RECOIN access. This prevents users without Owner-granted RECOIN capability from receiving ledger entries or orphan wallets.
- Latest completed run 47315382639 (PR check), commit dba1091ebd0e8e5e471c7341c8015731ac2d6660: 39 passed, 0 failed, 2 intentional local-only skips. Focused server/registry TypeScript validation passed; full application typecheck/build still stop at the missing desktop source files listed above.


## Final authorization and integration checkpoint — 4 December 2026

- Descendant mutation paths now deny Restricted/Suspended users even when they own the descendant or retain stale capability flags: version evolution and policy edits fail closed. Contained launches remain read-only for these roles, with evolve/fork/export/policy-edit/external-bridge actions all false.
- RECOIN issuance paths (verified rewards and login rewards) require explicit Owner-granted RECOIN access. Non-Owner wallet listings expose only the actor's own canonical user wallet; treasury/reserve/intelligence/descendant wallets and other users' contribution/value/exchange records remain hidden.
- GAME-SECTOR direct-ID play, parent-module linkage, owner_only and sector_scoped catalogue visibility are aligned.
- Restricted/Suspended role checks cover sector/descendant, reverse-engineering, quantum, WILL, OS Intelligence, Social, Sponsorship, NEGATIVE, BALANCE, UCRE, Game, RECOIN, and Atomic Earth surfaces.
- Latest completed PR check 47315382639 on commit dba1091ebd0e8e5e471c7341c8015731ac2d6660: 39 passed, 0 failed, 2 intentional local-only skips. Focused server/registry TypeScript validation passed. Full application typecheck/build remain blocked by missing desktop source files.
- Supabase read-only recheck: 40/40 public tables have RLS enabled; no re_* tables exist; root registry still contains the same canonical root and two historical duplicates; three app_owners rows remain owner-level; one linked identity is active; app_access is empty. Security advisor still reports the known function/search-path/password-protection warnings; performance advisor still reports 61 unindexed foreign keys and two unused indexes. No live Supabase change was made.
- The Verified Loved Ones Network still lacks the relationship-verification, recipient-consent, and Owner-authorization records/workflow; RECOIN transfer hardening is partial and must not be called complete.


## Authentication perimeter hardening — 4 December 2026

- First-run Owner claiming now requires a server-side RECURSIVE_EARTH_OWNER_CLAIM_SECRET of at least 32 characters, compared with constant-time byte equality. The secret is never persisted or logged. AuthGate requests it only during unclaimed first-run bootstrap; already-claimed Owner accounts and deployments using RECURSIVE_EARTH_OWNER_PASSCODE are unaffected.
- Failed Owner claims and failed local/Supabase sign-ins now create security incidents and feed the configured anomaly rate limiter; rate-limited or temporarily isolated IPs receive HTTP 429.
- IP security decisions now use Express req.ip and only trust forwarded addresses when RECURSIVE_EARTH_TRUST_PROXY_HOPS is explicitly set to a supported 1–3 hop count. Raw client-supplied X-Forwarded-For is no longer trusted directly.
- Latest completed PR check 47316366097: 43 passed, 0 failed, 2 intentional local-only skips. Focused server/registry TypeScript validation passed. Full frontend typecheck/build remain blocked by the missing desktop source modules listed above.


## Desktop source recovery sweep and authentication proxy follow-up — 4 December 2026

- Rechecked both GitHub branches (main and audit), all repository paths with case-insensitive filename matching, and GitHub releases (none). The four missing desktop files remain absent: DesktopEnvironment.tsx, EcosystemHubApps.tsx, DualEcosystemApps.tsx, and SystemApps.tsx. WindowManager.tsx and DesktopAppIcon.tsx are present.
- Listed all 69 Library entries and inspected five Recursive Earth ZIP archives. They contain older HTML/CSS/JS prototypes and no TSX desktop source. The Library has no conversation attachment containing the missing TSX files; the 159-byte main.tsx is only the React bootstrap. Personal-context retrieval confirms the 1,772-line DesktopEnvironment.tsx was pasted in chat but only an excerpt/metadata is retrievable, not its full body. No replacement was fabricated.
- IP security now uses req.ip and Express trust proxy only when RECURSIVE_EARTH_TRUST_PROXY_HOPS is explicitly configured. Secure archive-cookie mode now relies on req.secure, not a raw X-Forwarded-Proto header.
- Latest PR verification run 47316930916: 43 passed, 0 failed, 2 intentional local-only skips. Focused server/registry TypeScript validation passed; full application typecheck and production build remain blocked by the first missing desktop import.


## RECOIN transfer policy correction and desktop UI consistency — 4 December 2026

- The RECOIN UI's original default destination is the ecosystem Treasury. The backend now preserves non-Owner Treasury contributions, permits Owner-directed transfers to reserve/intelligence/descendant system wallets, and pauses peer-to-peer user-wallet transfers until the approved Verified Loved Ones verification, recipient-consent, and Owner-authorization workflow exists.
- Non-Owner wallet records remain personal-only; global treasury/circulation values are aggregate transparency metrics only. The returned wallet rows do not expose system wallet records.
- RecoinEconomyView now offers the Treasury option to non-Owners and only system destinations to Owners; it no longer presents unverified peer-wallet transfers.
- ContainedDescendantAppView now uses server-derived allowed_actions.can_export and disables export when the server has not granted clearance.
- Desktop registry now hides privileged apps from Restricted/Suspended roles, requires explicit Quantum and Reverse Engineering capabilities, makes Security and System Monitor Owner-only, and preserves Love connection-request access for Owner review.
- Latest completed PR check 47318643188: 46 passed, 0 failed, 2 intentional local-only skips. Focused server/registry TypeScript validation passed; full application typecheck/build still stop at the missing desktop source files listed above.


## Verified desktop source inventory — latest PR check 47318909953

Present and reviewed/updated on the audit branch:
- src/components/desktop/WindowManager.tsx — dirty-window close confirmation is present.
- src/components/desktop/DesktopAppIcon.tsx.
- src/components/ProjectArchiveDownloadGate.tsx — object URL revocation is deferred for browser download reliability.
- src/components/desktop/GameSectorView.tsx — governance controls remain Owner-only.
- src/components/desktop/RecoinEconomyView.tsx — transfer options align with Treasury/Owner/peer-transfer policy.
- src/components/desktop/ContainedDescendantAppView.tsx — export UI follows server-derived allowed_actions.
- src/components/AuthGate.tsx — secure first-run Owner claim secret.
- src/lib/desktopRegistry.ts — role and capability visibility gates.

Missing from both repository branches and not recoverable from inspected Library archives:
- src/components/desktop/DesktopEnvironment.tsx — 1,772-line source was pasted in conversation, but complete body cannot currently be retrieved.
- src/components/desktop/EcosystemHubApps.tsx — user supplied 1,163-line source in prior chat; complete body not currently retrievable.
- src/components/desktop/DualEcosystemApps.tsx — user supplied 942-line source in prior chat; complete body not currently retrievable.
- src/components/desktop/SystemApps.tsx — no exact source recovered.
- The desktop build remains blocked until these exact sources are restored. WindowManager and the other present files are not substitutes for the missing parent/app modules.
- Latest PR check 47318909953: 46 passed, 0 failed, 2 intentional local-only skips; focused server/registry TypeScript validation passed. Full typecheck/build stop at the first unresolved DesktopEnvironment import.


## Latest documentation-only CI confirmation

PR check 47319235742 on documentation-only commit c5416a17bd129758e584cbe0a037208d91cbb1ca repeated the same result: 46 passed, 0 failed, 2 intentional local-only skips; focused server/registry TypeScript validation passed. Full application typecheck and Vite build still stop at the missing DesktopEnvironment import. No application code changed in this documentation commit.


## SQL migration preservation correction — 4 December 2026

- The three repository migration files 001_recursive_earth_rls.sql, 002_recursive_earth_extensions.sql, and 003_recursive_earth_ucre_recoin_atomic.sql were restored byte-for-byte to their current main-branch contents. The draft PR now contains no .sql file diffs and no re_descendants policy changes.
- tests/supabaseMigrationContract.test.ts now validates read-only Supabase readiness behavior and absence of startup DDL, rather than requiring migration edits.
- Live Supabase remains read-only; proposed SQL fixes remain documentation-only.


## Supabase sync readiness gate — 4 December 2026

- The sync adapter now caches the complete required-table probe and refuses every domain sync write and snapshot hydration unless the database is connected and all required tables pass verification. This prevents partial writes against a partially provisioned schema.
- Current live Supabase has no re_* tables, so the adapter remains fail-closed and the local durable store remains authoritative. No sync writes were attempted against the live project.
- Repository SQL migrations 001/002/003 are identical to main; the PR contains no SQL file diffs and no re_descendants policy changes.
- Latest PR check 47320010111: 47 passed, 0 failed, 2 intentional local-only skips; focused server/registry TypeScript validation passed. Full typecheck/build remain blocked by the missing desktop source.


## Latest full regression confirmation — 4 December 2026

- PR check 47320336703 on commit d2a1fa07f02306444c14c53415820c01b946d522: 48 passed, 0 failed, 2 intentional local-only skips.
- Focused server/registry TypeScript validation passed. Full application typecheck and Vite production build still fail only at the unresolved import for the missing DesktopEnvironment.tsx.
- RECOIN wallet initialization now fails closed if wallet rows are absent while ledger history exists; it seeds defaults only for a genuinely empty wallet-and-ledger state.
- The three SQL migration files remain restored to main; the PR has no .sql file diffs.


## Whole-project continuation audit — 4 December 2026

### Verified Stage 1A-2 encrypted-import repair

- Updated `server/backupManager.ts` to require safe integer scrypt parameters, a power-of-two `N` within the existing supported range, bounded integer `r`/`p`, and the existing 32-byte derived key length.
- Encrypted-backup manifests must now carry correctly sized hexadecimal salt (32 bytes), AES-GCM IV (12 bytes), and authentication tag (16 bytes).
- Scrypt key-derivation failures now return a structured failed-verification result instead of escaping before the normal decrypt error handling.
- Added regression cases for non-power-of-two and fractional parameters and malformed salt/IV/tag lengths. The same test verifies a valid bundle created with the existing format still previews successfully.
- Commits: `ee59fd81ed2cafd1198289b586933295d7f3ee44` (implementation), `8e7bc1191a3ed3b300c9229590b17b47ffe810be` (tests).
- GitHub Actions run `47325423317`, attempt 2: **48 passed, 0 failed, 2 intentional local-only skips**. Focused server/registry TypeScript validation passed. Full application TypeScript validation and Vite production build still fail at the unresolved import `src/components/desktop/DesktopEnvironment`; no other build blocker was reported in this run.

### Read-only live Supabase inventory

- Project `Recursive app` (`nekhagvhliunivnqyeje`) was inspected without writes.
- The live `public` schema contains 40 tables; all 40 report RLS enabled. The existing policies are predominantly Owner-gated; the resource-loan policy uses its dedicated network-loan ownership predicate, and root-registry access is Owner-read only.
- The current application sync adapter intentionally expects eight `re_*` tables. Those tables are absent from this live schema, so the adapter's existing readiness gate must continue to prevent domain writes and snapshot hydration. No migration, DDL, RLS, grants, or data writes were performed.
- The root registry still contains exactly three records: canonical root `a4252bc8-47ab-423b-b391-bd22c7c06c1c`, and historical duplicates `85d5804d-64d8-456a-af45-faf925095bcf` and `719a93a6-6468-4847-a143-68086c88169c`. All three still point to the same canonical root. No root or descendant was modified.

### Open corrections and future-update queue

| Priority | Item | Why it remains open | Safe completion evidence |
|---|---|---|---|
| P0 | Recover exact `DesktopEnvironment.tsx` source (1,772 lines) | User supplied it in chat, but its full body is not available in the current repository, Library, or retrievable conversation artifacts | Restore the exact original source and compare its imports/props with current registry and WindowManager; no fabricated replacement |
| P0 | Recover exact `EcosystemHubApps.tsx` (1,163 lines) and `DualEcosystemApps.tsx` (942 lines) | Supplied in earlier chat, but complete bodies are not currently retrievable | Restore exact originals and verify their exported app definitions against the current desktop registry |
| P0 | Locate original `SystemApps.tsx` | No exact source body has been confirmed | Recover from original workspace/device backup or design a new module only after a separately reviewed specification |
| P0 | Complete application typecheck and production build | Both are blocked by the missing DesktopEnvironment import | Full TypeScript validation and production build pass on the exact release candidate |
| P1 | Full desktop/window functional verification | Parent desktop orchestration source is missing, so dirty-close, restore ordering, active-window recovery, and workspace bounds cannot be verified end-to-end | Tests cover close/force-close, save/discard, app-registry readiness, stale active IDs, bounds clamping, reload recovery, and unsaved-work preservation |
| P1 | Reconcile sync adapter with live Supabase schema | Eight required `re_*` tables are absent; current fail-closed behaviour is correct and must not be bypassed | Field/cardinality/identity mapping proven against a disposable development project; explicit migration review and Owner approval before any live change |
| P1 | Cross-sector integration verification | Current server/registry and sector-specific access suites cover important boundaries, but the full desktop entry points are blocked | End-to-end tests prove identity, capability, consent, sector visibility, audit, resource, offline queue, and recovery invariants across every runtime sector |
| P2 | Approved future domains | Medical/Hospital/Pharmaceutical/Organic Medicine and broader business capabilities are architecture direction, not verified runtime sectors | Separate approved implementation plans, qualified validation paths, data governance, safety controls, and sector-specific acceptance tests |
| P2 | Android-local source recovery | ChatGPT has no direct filesystem access to the user's private Android storage in this session | Use an authorized file picker/share/upload or a connected storage integration; verify hashes and provenance before restoring source |

**Preservation rule:** unresolved work stays visible in this queue. Do not bypass missing modules with placeholders, change existing values to make tests pass, apply SQL to the live project, alter the canonical root or historical duplicates, or claim release readiness while the P0 gates remain open.


## Offline integrity and batch-replay corrections — 4 December 2026

### Verified repairs

- `src/lib/offlineSync.ts` now returns an explicit success/failure result for offline snapshot writes. The application warns when cloud data was loaded but a local snapshot could not be persisted.
- An unreadable IndexedDB queue now returns `null`, not an empty array. The UI preserves its last known queue view, reports the storage problem, and refuses reconciliation while queue state is unknown. An offline session with no readable cached snapshot is no longer labelled `saved_locally`.
- Descendant version evolution now queues while offline using the existing server allowlist, idempotency key, and base-revision contract.
- Offline queue entries are ordered by creation timestamp before replay. The server compares every mutation in a batch against the batch-start revision, allowing sequential queued changes authored against the same last-known revision while still sending stale, future, or invalid revisions to conflict review.
- Regression coverage now checks unavailable IndexedDB, unreadable queues, creation-order sorting, offline evolution replay, and multiple sequential mutations sharing one base revision.
- Commits: `e1fb36be58d67345f01140f24880f3560107d539` (snapshot persistence reporting), `cdeb67390ac8c28f95f275689e44b12a4a37b2e2` (queue-read fail-closed), `b795d870b8c253a052b715836f4806f2fa230706` / `42a9f2f68a3e240451fe0107d363eb2fd7faf475` (offline evolution and regression correction), `b109e809c37ae73b49afeb02185e4406e9fab0f9` (stable batch revision and replay order).
- Latest code verification run `47326520117` on `b109e809c37ae73b49afeb02185e4406e9fab0f9`: **53 passed, 0 failed, 2 intentional local-only skips**. Focused server/registry TypeScript validation passed. Full application TypeScript validation and Vite production build remain blocked by the unresolved exact desktop import `src/components/desktop/DesktopEnvironment`.

### Sector-wide offline boundary — accurately scoped

A repository-wide scan of 19 TypeScript/TSX source files found offline mutation enqueueing only in `DescendantForgeView.tsx`. The server reconciliation allowlist currently accepts only descendant creation and descendant version evolution. Other sector screens call the online API directly; they are not verified as offline-write capable.

This is not permission to replay every API call generically. RECOIN transfers, Owner authority changes, hardware/quantum actions, Reverse Engineering, external connections, and other privileged operations require endpoint-specific consent, capability revalidation, idempotency, conflict, and audit contracts before offline replay is enabled.

### Additional future corrections

| Priority | Item | Reason / acceptance gate |
|---|---|---|
| P1 | Durable idempotency beyond the current 2,000 transaction-ID window | `processed_tx_ids` is currently capped at 2,000. A durable lookup/archive contract is needed so an old transaction cannot become replayable after its ID ages out. |
| P1 | Sector-by-sector offline capability matrix and approved replay handlers | Only descendant create/evolve are currently allowlisted. Each other operation must be explicitly classified as online-only, locally draftable, or safely replayable, with server authorization and consent rechecked. |
| P1 | Full desktop app resolution and functional verification | The registry contains app definitions for Game, Social Hub, OS Intelligence, WILL, RECOIN, and Atomic Earth, but the missing desktop orchestrator prevents verification that every registry entry is wired to its real component and policy path. |
| P1 | Verify queued dependent-operation ordering and conflict UX under concurrent devices | Current tests cover chronological replay and same-batch revision handling; multi-device races, partial failures, conflict resolution, and queue retention across browser restarts still need broader end-to-end coverage. |
| P2 | Bound reconciliation batch size and add chunked replay | Prevent oversized queue requests while retaining deterministic order and per-item idempotency. |

**No generic offline replay was enabled for privileged sectors.** Existing Owner checks, RECOIN ledger controls, external-bridge defaults, and hardware gates remain in force.


## Live Supabase advisor refresh — 4 December 2026, 11:36 UTC

A fresh Supabase `get_issues(type=all, severity=info)` check completed with security, performance, and health checks all marked complete.

- **Security:** leaked-password protection disabled (1 warning); authenticated role can execute four `SECURITY DEFINER` functions (`create_child_app`, `is_recursive_earth_owner()`, `is_recursive_network_owner(uuid)`, `is_recursive_network_loan_owner(uuid))); `evaluate_love_generation(uuid)` has mutable `search_path`.
- **Performance:** 61 unindexed foreign-key warnings and 2 unused-index warnings. Do not add/drop indexes wholesale; use the existing workload-based review and development-clone process.
- **Health:** no findings in this snapshot.
- Read-only function-definition inspection confirms `create_child_app` does not require `app_owners.ownership_level = 'owner'` in its owner branch, while `app_access` has a distinct explicit delegation branch. Current live `app_owners` rows are all Owner-level, so this is a latent authorization defect, not evidence of an existing non-Owner row exploiting it.
- `is_recursive_earth_owner()` and `is_recursive_network_owner(uuid)` omit the active-identity predicate; `create_child_app` already checks active identity. `is_recursive_network_loan_owner(uuid)` delegates to the network-owner helper.
- No SQL, function, grant, policy, index, Auth setting, row, root, or descendant was changed. Remediation remains proposal-only and must be tested in a development clone, with exact rollback, before separate Owner approval.

The complete proposed function corrections and performance staging guidance remain in `docs/PROPOSED_LIVE_SUPABASE_SECURITY_PATCH.md` and `docs/SUPABASE_PERFORMANCE_REVIEW.md`.


### Known desktop dirty-close bypass — blocked on exact source recovery

The earlier read-only review of the user-supplied 1,772-line `DesktopEnvironment.tsx` identified a concrete parent/child close-path mismatch:

- `WindowManager.tsx` contains dirty-window confirmation and a `force` close path.
- The supplied desktop parent handler `handleCloseWindow(instanceId)` removed the window unconditionally and did not forward/use the optional `force` argument.
- The app manager passed that parent handler as `onCloseWindow`, allowing the parent path to bypass the WindowManager dirty-close guard.

No patch was made because the exact parent source is no longer retrievable from the repository, Library, or current conversation artifacts. Once the original file is recovered, reconcile the parent handler with the WindowManager close contract and test ordinary close, dirty close, explicit discard, save-before-close, forced shutdown, app-manager close, and mobile/browser navigation. Do not patch WindowManager alone or replace the parent with a reduced placeholder.

Also re-verify desktop-state restoration against registry readiness, restored active-window IDs, persisted bounds, and unsaved-work preservation after the exact source is restored.


## Strict boolean capability audit — 4 December 2026

A follow-up scan covered the server authorization store, Express routes, all 17 TypeScript/TSX files under `src/components` and `src/lib`, and the related regression tests.

- Server capability gates now require literal boolean `true` for descendant creation/forking, protected export, Reverse Engineering, external sharing/bridges, quantum compute, and sponsorship access.
- Descendant permission payloads are normalized with strict boolean comparisons. Truthy strings such as `"true"` no longer become grants through `Boolean(...)` coercion. Offline descendant permission reconciliation uses the same strict rule.
- Reverse Engineering target permission checks require explicit `allow_reverse_engineering === true`.
- Desktop permission indicators and policy editors now interpret grants only when the source value is literal boolean `true`; Owner Authority displays no longer treat a missing or malformed flag as an affirmative grant.
- Added regression coverage for malformed descendant permission payloads, route authorization, and desktop permission indicators. Updated the existing Reverse Engineering route test to assert the new strict rule.

Latest verification run **47335347022** on commit **006a96c40e640d9a2d78d3f6ef07c1ac0a1c20ce**:
- Regression suite: **61 tests, 59 passed, 0 failed, 2 intentional skips**.
- Focused server/registry TypeScript validation: passed.
- Full TypeScript validation and Vite production build: blocked only by the missing original `src/components/desktop/DesktopEnvironment.tsx` import in `src/App.tsx`.

No placeholder was added. The original desktop source recovery blocker remains. The audit branch remains unmerged; no production deploy or Supabase/database mutation was performed.


## Current source inventory recheck — 13 December 2026

The previous December 4 entries accurately record the source-recovery state at that time. A new read of the canonical GitHub `main` tree at `a58535c85d0888ca79ce941eb4922bb3d4f6c868` confirms that the four desktop modules are now present:

| File | Current Git blob SHA | Bytes |
|---|---|---:|
| `src/components/desktop/DesktopEnvironment.tsx` | `f499883ee8755c40cd608a318b80f74680ae262a` | 74,836 |
| `src/components/desktop/EcosystemHubApps.tsx` | `8f770e463974d95426ea43d146edb44494a996d0` | 43,328 |
| `src/components/desktop/DualEcosystemApps.tsx` | `894c5b1ac1915dace9df6687f8a08a8b8c15e413` | 40,104 |
| `src/components/desktop/SystemApps.tsx` | `e25337addfc722591ef784af9b945224162ca476` | 33,515 |

Exact-head GitHub Actions for main commit `a58535c85d0888ca79ce941eb4922bb3d4f6c868` completed successfully in runs `48782475636` and `48782475674`, including canonical application/server TypeScript validation and the production build. The old missing-`DesktopEnvironment` blocker is therefore historical, not current.

A separate cross-provider source gap remains: the Google AI Studio app lists `server/medicalDomain.ts`, `server/pharmaDomain.ts`, `server/architectureDomain.ts`, and `server/progressRegister.ts`, plus additional medical/pharma types, tests and proposed DDL. These files were not found in GitHub main. The AI Studio editor exposed only partial source excerpts; its ZIP export action was triggered, but the resulting archive bytes/path were not made available to this working environment. Do not mark those files recovered or port partial excerpts.

The AI Studio medical-domain excerpt exposed a likely inverted credential-expiry comparison in `validateClinicianForClinicalOps`; confirm against the complete source and add a regression test before integration. Preserve the explicit simulation-versus-live-care, clinician credential, consent, regulatory, evidence-grading and prescribing boundaries.

This addendum supersedes only the current-status interpretation of the older missing desktop module entries. It does not erase their historical provenance, certify AI Studio-only code, or authorize database changes, clinical operation, deployment, or merge.
