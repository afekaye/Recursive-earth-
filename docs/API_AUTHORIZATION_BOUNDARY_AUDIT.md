# Recursive Earth — API Authorization Boundary Review

**Cycle:** 69  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only route/source review. No requests were sent to production and no permissions changed.

## 1. Scope and evidence

Enumerated 99 Express API route registrations in `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`. Targeted inspection covered authentication middleware, Owner-prefixed routes, project archive custom authorization, RECOIN routes, negative challenge routes and selected sector routes. This was a static source review, not a full dynamic authorization test of all 99 endpoints.

### Expected public/authentication routes observed
- `GET /api/health`: public operational booleans/health response; review separately for future information minimization.
- `GET /api/auth/bootstrap-status`: public first-run bootstrap state.
- `POST /api/auth/claim-owner`: public first-run claim flow guarded by claim secret and one-time claim logic, with failed-attempt security telemetry.
- `POST /api/auth/login`: public authentication entry point.
- `GET /api/owner/project-archive`: does not use the shared requireAuth middleware, but implements its own token validation, revocation check, suspended-account rejection and explicit Owner-role check before returning the archive. It is not an unauthenticated archive route.

Owner-prefixed governance, backup, passkey, RECOIN policy, AFEKAYE and other reviewed routes generally include `requireAuth, requireOwner`.

## 2. RE-076 — Negative challenge endpoint exposes full challenge details to every authenticated account

### Root cause and evidence
- `server.ts` registers `GET /api/negative/challenges` around line 2730 with `requireAuth` only; it calls `store.listNegativeChallenges()` without passing the actor.
- `server/store.ts` blob `030aee399229c5a0a5975eac80343fec101173f3` defines `listNegativeChallenges()` around line 7717 as returning the first 60 full records without role/sector filtering.
- `src/types/recursiveEarth.ts` blob `63d8080a99b1c85dc54f77008f1e11fa5ac2f216` defines NegativeChallengeRecord around line 1045 with `hidden_weaknesses`, `contradictions`, `alternative_proposal`, severity and other detailed challenge fields.
- No dedicated `hasNegativeAccess` or `hasNegativeSectorAccess` check was found in the inspected store.

### Impact and severity
Any authenticated account, including Restricted/Suspended handling aside from the middleware's suspended block, can reach this route and receive full challenge details. The record contains hidden weaknesses and contradictions, which may be security-sensitive depending on Owner's intended visibility policy. This is a potential information-disclosure and least-privilege gap; no exploit or unauthorized access event was observed, and the intended visibility policy must be confirmed.

### Solution
Introduce server-side actor-aware access control and response shaping:
1. define the Negative Sector visibility policy by role/explicit permission;
2. restrict full hidden_weaknesses/contradictions/recovery detail to Owner and explicitly authorized reviewers;
3. provide a redacted summary view for other permitted users if ecosystem collaboration requires it;
4. make the store method accept the authenticated actor and apply policy server-side;
5. audit denied access attempts without recording sensitive challenge contents.

### Alternative
If Owner confirms that all authenticated users are intentionally allowed to see all Negative challenge details, document that classification explicitly and add tests proving the intended audience, while still excluding suspended/isolated users and private third-party data.

### Dependencies and security/data implications
Owner decision on Negative Sector data classification, role/permission matrix, response DTO and UI compatibility. Preserve internal challenge records and their provenance; do not delete or redact historical data as part of a display-layer fix. No change to Owner authority.

### Verification
- Anonymous request: 401.
- Suspended/isolated account: blocked according to existing middleware policy.
- Restricted account: only approved redacted fields or 403.
- Authorized Love/Steward roles: exact fields allowed by approved policy.
- Owner: full permitted record.
- Direct store invocation and API route both enforce the same server-side policy.
- Tests assert hidden_weaknesses/contradictions never appear outside the approved audience.

**Approval:** Owner must confirm the intended Negative Sector visibility policy before implementing a field-level restriction. No code or permission changes made.  
**Exact next action:** decide the audience for full Negative challenge details; prepare a role/field matrix and tests, without changing live access.

## 3. Other authorization observations
- Reviewed Owner routes use both shared authentication and Owner middleware, or (for project archive) an explicit equivalent manual verification path.
- RECOIN routes check `hasRecoinAccess(user)` server-side before contribution, registry and transfer operations.
- Game module creation re-checks `hasGameAccess(actor)` in the store.
- OS profile creation re-checks `hasOsIntelligenceAccess(actor)` and Owner policy in the store.
- Atomic lifecycle advancement re-checks `hasAtomicEarthAccess(actor)`, creator/Owner relationship and Owner-only validation/production transitions.
- Sponsorship creation checks role, explicit sponsorship permission and policy in the store.

These are positive observations from selected source paths, not a claim that all 99 routes have passed dynamic penetration testing.

## 4. Cycle acceptance and preservation

Read-only source review only. No live HTTP requests, account changes, permission changes, tests or production changes. No SQL/Supabase/database, financial state, backup, secrets, canonical roots or protected descendants changed.

RE-076 has root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. It remains open pending Owner policy clarification.

**Next cycle:** Cycle 70 — inspect the full authorization/visibility matrix for negative, social, UCRE and challenge endpoints; continue with isolated tests that do not use production credentials or user data.
