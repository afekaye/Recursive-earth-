# Recursive Earth — RECOIN Cloud Adapter and Feature-Gate Review

**Cycle:** 91  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Draft reference:** integrate/competition-recoin-cloud-2026-12-05  
**Status:** Read-only comparison. No cloud RPC calls, sync activation, local hydration, or database writes.

## 1. Current-main status

Recursive tree for current main contains:
- `003_recursive_earth_ucre_recoin_atomic.sql`;
- `src/components/desktop/RecoinEconomyView.tsx`;
- `tests/economyAndAtomicAccess.test.ts`.

No `server/recoinSupabaseSync.ts`, cloud sync route, cloud sync feature gate or RECOIN cloud adapter is present on main. Therefore the live private tables do not mean the application is synchronizing RECOIN; current main remains local-only.

Draft PR #32 contains:
- `server/recoinSupabaseSync.ts` (blob `600b9d1e4e88e1c88ace865368cb0b107d2186ef`);
- server routes and feature gate;
- client calls through `src/lib/api.ts`, not direct browser RPC;
- tests `tests/recoinSupabaseSync.test.ts`, `tests/recoinSupabaseSync.concurrent.sh`, `tests/recoinSupabaseSync.pg.sql`, `tests/recoinSupabaseSync.postgrest.mjs`.

## 2. Positive controls in draft PR #32

- Adapter uses `getSupabaseAdmin()` in server code and calls only the two RPC functions; no direct `.from(...)` table access found in the adapter.
- Browser client uses the app's server API wrapper; no service-role key is placed in the browser bundle by the inspected adapter.
- Feature gate is explicit: `RECURSIVE_EARTH_RECOIN_CLOUD_SYNC === 'true'`.
- Cloud initialization route uses `requireAuth, requireOwner` and requires explicit `confirm: true`.
- RECOIN status route checks `store.hasRecoinAccess(user)`.
- Mutations require a UUID idempotency key, validate the snapshot, use cloud revision compare-and-swap, restore the pre-mutation local snapshot before cloud commit, and surface committed-but-local-cache-failed outcomes.
- SQL uses row locking and revision CAS; live RPCs were observed as SECURITY INVOKER with empty search_path and service_role/postgres ACL.

These are draft-branch observations only; PR #32 is not merged and no cloud sync is enabled.

## 3. RE-106 — Current main does not contain the RECOIN cloud adapter or feature-gate integration

### Root cause/evidence
Current main's recursive tree has no server/recoinSupabaseSync.ts, no cloud sync feature-gate usage, no cloud sync routes, and no calls to the live RECOIN RPCs. The implementation exists only in draft PR #32.

### Impact
The current production code path cannot use the private RECOIN sync tables/RPCs. The live schema is currently unused by main. RECOIN remains local-first; cross-device cloud consistency is not implemented on main.

### Solution
Review PR #32 as a proposed feature, resolve RE-104 migration provenance and RE-105 full financial event history, close all draft findings below, run disposable integration tests, obtain explicit Owner go-live approval, and only then consider a separately approved merge/deployment and cloud initialization. Keep the feature gate false until then.

### Alternative
Continue local-only/offline operation with verified encrypted backups and explicit manual device transfer until cloud sync is approved and validated.

### Dependencies/security/data
RE-104 exact migration provenance, RE-105 immutable financial event ledger, RE-060/073 durable local commits, RECOIN access policy, secret manager, integration test project and Owner go-live approval.

### Verification
Current main must remain cloud-disabled; draft tests must pass on exact PR head; disposable project must verify CAS, duplicate replay, concurrent devices, role grants and rollback; no production wallet or data is seeded without explicit approval.

**Approval:** merge, deploy, cloud initialization, environment flag and data seeding require separate explicit Owner approval. No changes made.  
**Exact next action:** keep PR #32 Draft and cloud gate off while closing migration provenance and financial ledger gaps.

## 4. RE-107 — Draft RECOIN status endpoint suppresses RPC-unavailable error for ordinary authorized users

### Root cause/evidence
Draft server.ts `refreshRecoinCloudState()` returns `{ ok: true, enabled: true, initialized: false, error: 'Supabase ... unavailable' }` when `readRecoinCloudSnapshot()` returns null. The `GET /api/recoin/status` route only checks `!refreshed.ok`, then returns cloud_sync with enabled/initialized/revision but omits the error/available flag.

The Owner sync-status endpoint separately reports available:false and an error, so the ordinary RECOIN status view has weaker failure visibility.

### Impact
An RPC outage can be represented as an apparently successful RECOIN status response with cloud enabled but uninitialized, without explaining that the service is unavailable. Financial writes are blocked by the mutation coordinator, but the user-facing status is ambiguous.

### Solution
Use a discriminated refresh result (disabled, available-uninitialized, available-initialized, unavailable, local-ahead, hydration-failed). Return a non-2xx or explicit `available:false` and error for unavailable state. Keep local financial writes blocked while cloud sync is enabled but unavailable.

### Alternative
Expose a shared status DTO used by both Owner and user RECOIN views, with error and degraded status fields.

### Dependencies/security/data
API contract, client error display and tests for RPC timeout/error/invalid response. Do not fall back to unsynchronized financial writes when the feature gate is on.

### Verification
Simulate RPC null/error, uninitialized snapshot, local-ahead revision, failed hydration and healthy state; assert exact HTTP status and UI messaging; ensure financial writes remain blocked on all unavailable states.

**Approval:** draft PR changes require review before merge. No production change made.  
**Exact next action:** add tests for every refresh status and correct the status DTO in the draft branch.

## 5. RE-108 — Draft public competition read hydrates the full private RECOIN snapshot without an explicit RECOIN access check

### Root cause/evidence
Draft server.ts `GET /api/competitions` uses `requireAuth` only. When cloud sync is enabled, it calls `readRecoinCloudSnapshot()` through service_role and may apply the entire snapshot locally before returning `store.listCompetitions(user)`. Unlike `GET /api/recoin/status`, this route does not call `store.hasRecoinAccess(user)`.

### Impact
Any authenticated user may trigger a privileged read and local hydration of the full RECOIN snapshot (wallets, ledger, Loved Ones, loans, contributions and other private records), even though the response returns only competitions. This is unnecessary privileged work and expands the internal data-access surface. No client-side raw snapshot response was found in the inspected route.

### Solution
If competitions are intended for all authenticated users, provide a narrow competition-only server RPC/view that returns only authorized competition data. Otherwise require explicit RECOIN access before reading/hydrating the full snapshot. Keep all user-specific competition visibility filters server-side.

### Alternative
Keep competitions local/public and do not hydrate from the private RECOIN snapshot until the requesting user has the required permission.

### Dependencies/security/data
Competition visibility policy, narrow RPC or access middleware, client response contract and authorization tests. No direct table grants to browser roles.

### Verification
- User without RECOIN permission can access only public competition fields and cannot trigger full private snapshot hydration.
- User with permission sees only authorized competition data.
- Owner can view full permitted status.
- Tests assert the route never returns wallets/ledger/loans/relationships in response.
- No direct browser RPC/table access or service-role credential exposure.

**Approval:** draft API/permission changes require Owner review before merge. No production change made.  
**Exact next action:** decide whether competitions are globally visible or RECOIN-permission-gated, then add narrow RPC/access tests.

## 6. Cycle acceptance and preservation

Read-only main/draft source inspection and existing live metadata from Cycle 90. No cloud RPC, data hydration, cloud initialization, financial mutation, SQL, database, permission, secret, production code, canonical root or protected descendant changed.

RE-106–RE-108 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. PR #32 remains Draft; current main remains unchanged.

**Next cycle:** Cycle 92 — inspect PR #32's snapshot validation and completeness against the actual RECOIN state model; identify omitted fields, size limits and ledger truncation/reconciliation risks; keep cloud sync off.
