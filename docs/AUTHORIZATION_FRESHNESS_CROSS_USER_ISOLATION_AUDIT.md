# Recursive Earth — Authorization Freshness and Cross-User Data Isolation Audit

**Cycle:** 116  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source and prior-audit review. No users, roles, permissions, descendants or records were changed.

## 1. Evidence inspected

- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b:
  - requireAuth attaches the current server-side user loaded by token uid; it does not authorize from the token's embedded email/role.
  - /api/ecosystem/overview requires authentication only and serializes a broad set of store results.
  - /api/system/telemetry separately requires Owner role, but the general overview also returns store.getSystemTelemetry() without Owner filtering.
  - Quantum simulation write route checks can_run_quantum_sim; this does not protect the quantum experiment list returned by general overview.
- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3:
  - getUserById returns the current sanitized user record; role and permission changes therefore affect the next authenticated request.
  - requireAuth rejects suspended users; restricted users can still authenticate and rely on method-level filters.
  - listDescendantsForUser filters sector/access policy and sanitizes descendant data for non-Owners.
  - listReverseEngineeringCases enforces can_use_reverse_engineering and returns only the caller's own cases to non-Owners.
  - getRecoinState and getEconomyOverview enforce RECOIN access and filter individual wallets/ledger/contributions/exchanges for non-Owners.
  - listQuantumExperiments returns all experiments to Owner; for every non-Owner it returns experiments created by that user or the Owner, without checking can_run_quantum_sim.
  - getDualEcosystemSnapshot returns the full Owner-managed ecosystem_configs object to every authenticated user; that object includes free-form policy_notes, resource quotas and destructive/autonomous-sandbox flags. Its sandbox runs, balance reports and checkpoints are filtered by creator.
  - getSystemTelemetry returns global counts, Node version, process memory, integration-configured flags and revoked-session count.
  - getHardwareProfiles returns all provider/backend/capacity/connectivity/status/notes without an actor argument.
  - listNegativeChallenges has no actor parameter or visibility check; this revalidates prior RE-076.
- src/types/recursiveEarth.ts blob 63d8080a99b1c85dc54f77008f1e11fa5ac2f216: UserPermissions explicitly includes can_run_quantum_sim; EcosystemFaceConfig contains Owner-editable policy_notes, CPU/memory/storage quotas, allow_autonomous_experiments and allow_destructive_sandbox; QuantumHardwareProfile contains provider/backend/capacity/connectivity/status/notes but no provider credential.
- Prior docs/API_AUTHORIZATION_BOUNDARY_AUDIT.md: RE-076 already identified unfiltered negative challenge exposure; this cycle revalidates it.

## 2. Positive controls verified

- Role/permission data is fetched from the current server-side user record on each authenticated request; stale token role claims are not used for authorization.
- Suspended users are rejected by requireAuth; restricted users are not automatically blocked but must receive method-specific filtering.
- Owner routes use requireOwner.
- Descendant listing and protected-resource redaction are performed server-side.
- Reverse-engineering case listing checks the explicit capability and filters by creator for non-Owners.
- RECOIN state and economy views filter personal wallets/ledger/contributions/exchanges for non-Owners.
- WILL sessions, game sessions and per-user preferences are filtered by user identity.
- The quantum simulation write route enforces can_run_quantum_sim; physical hardware has separate Owner policy and permission gates.

## 3. RE-193 — General ecosystem overview exposes Owner-only telemetry and Owner-managed policy notes

### Root cause and evidence

GET /api/ecosystem/overview has only requireAuth and returns:
- telemetry: store.getSystemTelemetry(), even though a separate GET /api/system/telemetry route is Owner-only;
- ecosystem_configs: dual.ecosystem_configs, where getDualEcosystemSnapshot(user) returns getEcosystemConfigs() unchanged for all roles.

The telemetry includes global user/descendant/experiment/audit counts, Node version, process memory, Supabase/Gemini configured flags and revoked-session count. The configuration includes Owner-managed free-form policy_notes, resource quotas and sandbox/autonomous-operation flags.

### Impact

Any authenticated user, including restricted users, can inspect operational diagnostics and Owner-managed internal policy notes. This bypasses the separate Owner-only telemetry route and can expose internal operational assumptions or private governance notes.

### Solution

Split the response into role-specific DTOs:
1. Public-to-authenticated users receive a minimal operational status and only approved ecosystem configuration fields.
2. Owner receives full telemetry and policy notes through Owner-only routes.
3. Remove duplicate telemetry from the general overview; reference only a safe status indicator.
4. Separate public configuration fields from private Owner notes in the type/schema, with explicit visibility labels.

### Alternative

Keep the general overview unchanged only if the Owner explicitly classifies every telemetry field and all policy_notes as visible to every Love; otherwise remove the fields from non-Owner responses.

### Dependencies/security/data implications

Requires frontend DTO updates and an Owner visibility policy for configuration fields. No permission, role or stored configuration should be changed automatically.

### Verification

Call the overview as Owner, Steward, Love, restricted and suspended users. Assert only Owner receives full telemetry and policy notes; non-Owner responses contain no process memory, Node version, global diagnostic counts, revoked-session count or private policy notes. Confirm Owner-only telemetry route remains available.

**Approval:** response visibility and DTO changes require Owner review.  
**Exact next action:** propose separate public and Owner ecosystem overview schemas.

## 4. RE-194 — Quantum experiment list ignores the explicit can_run_quantum_sim permission

### Root cause and evidence

UserPermissions defines can_run_quantum_sim. The write route POST /api/quantum/simulate checks it. However, listQuantumExperiments(user) returns all experiments created by the Owner plus the caller's own experiments to every non-Owner, without checking that capability or sector visibility. The general overview calls this method for every authenticated user.

### Impact

A user whose quantum simulation permission has been revoked can still read Owner-created quantum experiment records and their own prior experiment records. Restricted users can also receive Owner experiment data through the general overview. Experiment gates, result summaries, reproducibility hashes and titles may contain sensitive research/prototype details.

### Solution

Require current quantum-sector access before returning experiment data. For non-Owners without can_run_quantum_sim === true, return an empty result or a generic access-denied response consistent with the UI. For authorized non-Owners, return only records covered by an explicit sharing policy; do not automatically expose every Owner-created experiment. Apply the same rule to detail, export, comparison and search endpoints.

### Alternative

If Owner experiments are intentionally public to all Loves, add an explicit per-record visibility flag and still enforce sector access; default new records to Owner-only until sharing is approved.

### Dependencies/security/data implications

Requires an experiment visibility policy and route/store tests. Do not modify existing experiments or user permissions. Hardware execution remains separately governed by Owner policy and can_connect_quantum_hardware.

### Verification

Use synthetic users with can_run_quantum_sim true/false and roles Love, Steward, restricted and suspended. Assert disabled users cannot list/read Owner experiments; authorized users see only permitted records; changing permission takes effect on the next request without re-login.

**Approval:** quantum experiment visibility policy requires Owner review.  
**Exact next action:** define record-level visibility and enforce it in the shared store query layer.

## 5. RE-195 — Hardware profiles are returned without sector/capability filtering

### Root cause and evidence

getHardwareProfiles() takes no actor and returns all provider/backend names, qubit capacity, connectivity, status, approval requirements and notes. The general authenticated overview calls it for every user, regardless of can_run_quantum_sim, can_connect_quantum_hardware or sector visibility.

### Impact

Users without quantum-sector access can inspect backend and infrastructure metadata. The type contains no provider secret, so this is lower severity than credential exposure, but it discloses internal capability and hardware readiness information beyond the explicit permission boundary.

### Solution

Return a minimal public catalogue only if Owner classifies it as public. Keep backend-specific status, connectivity, capacity and internal notes behind current quantum-sector access; keep provider credential presence and connection diagnostics Owner-only. Never return secret values or environment variable contents.

### Alternative

Expose generic hardware categories and simulation availability to all users, with detailed backend profiles restricted to users with quantum simulation permission and additional hardware fields restricted to Owner.

### Dependencies/security/data implications

Requires role-aware profile DTO and a documented hardware metadata visibility policy. Does not change hardware activation or enable physical QPU connections.

### Verification

Test profile responses for each role/permission combination. Assert restricted/no-quantum users receive only the approved generic catalogue and no backend-specific notes/status. Confirm no provider secrets appear in any response.

**Approval:** hardware profile visibility changes require Owner review.  
**Exact next action:** propose a public profile projection and an Owner-only diagnostic projection.

## 6. Revalidated existing issue — RE-076 negative challenges remain unfiltered

listNegativeChallenges() still has no actor argument or visibility check, and the general overview calls it for every authenticated user. This is the previously documented RE-076, not a new finding. Its original remedy remains: define explicit visibility/sector access, enforce it in the store query and test every role. It remains unresolved pending Owner review.

## 7. Cross-user isolation assessment

- Confirmed current-user freshness: current role/permissions are fetched from the store for each request; token role claims do not grant access.
- Confirmed protected filters: descendants, reverse-engineering cases, RECOIN personal data, economy personal records, WILL sessions, game sessions and preferences use server-side filtering.
- Open exposure: RE-193, RE-194, RE-195 and prior RE-076 show that the general overview still combines filtered and unfiltered data sources. A single authenticated route does not guarantee every nested collection is appropriately scoped.
- Policy decision needed: UCRE catalogue visibility and internal_loves social-community visibility should be explicitly documented. Current code treats UCRE non-descendant records and internal_loves communities as broad internal ecosystem content; no new confidentiality claim is made without Owner policy.

## 8. Cycle acceptance and preservation

Read-only source/prior-audit review. No users, roles, permissions, descendant records, quantum experiments, UCRE records, RECOIN balances, social data, database, backup, canonical root or protected descendant was changed. No tests run.

RE-193–195 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. RE-076 remains open and is not counted as new.

**Next cycle:** Cycle 117 — inspect all write-side authorization checks and Owner approval boundaries for user governance, descendant mutation, quantum hardware, external sharing, commercialization and RECOIN transfer/lending; verify client-supplied role/owner flags cannot override server authority. No permissions or financial operations changed.
