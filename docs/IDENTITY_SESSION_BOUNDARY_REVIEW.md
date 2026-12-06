# Identity/session boundary and domain-schema review

Status: implementation isolated on `hardening/identity-session-boundary`; draft PR only. No live database changes or deployment.

## Domain-by-domain schema review

| Domain | Existing contract evidence | Boundary / review finding |
|---|---|---|
| Canonical identities | Recovered dump defines `identities(id, external_auth_id, identity_type, display_name, status, metadata, created_at, updated_at)`; `external_auth_id` has a unique constraint. The 2026-12-05 live mapping confirms the unique index. | Keep internal identity UUID distinct from Supabase Auth UUID. The resolver maps verified Auth UUID through `external_auth_id` and requires active status. |
| Ownership | Recovered dump defines `app_owners(app_id, identity_id, ownership_level, granted_by, created_at)` with composite primary key `(app_id, identity_id)` and no generic `id` column | Ownership is a separate domain from identity authentication. Do not infer Owner from Supabase Auth identity alone. The live mapping confirms the same composite key; existing server-side Owner policy remains authoritative. |
| Access/permissions | Recovered dump defines `app_access(id, app_id, identity_id, access_level, permissions, granted_by, status, created_at, expires_at)` with UUID primary key | Authorization must continue to evaluate current application access/policy; signed role claims are not a permission source. Detailed policy FK, constraints and RLS remain to be reviewed. |
| App instances | Contract requires `app_instances(id, parent_id, root_id, name, generation, status)` | Instance/lineage state is application data, not identity/session data. Preserve root IDs and existing lineage. |
| Versions | Contract requires `app_versions(id, app_id, version_number, generation, architecture, capabilities, behavior)` | Version history remains separate and append/version-aware. No version table changes in this stage. |
| Generation lineage | Contract requires `generation_lineage(id, parent_app_id, child_app_id, generation, creation_request_id, creation_method)` | Lineage is not an authentication session. No changes to descendants or root lineage. |
| Root registry | Contract requires `recursive_earth_root_registry(id, root_id, canonical_root_id, record_role, approved_by_identity_id)` | Canonical and historical roots remain immutable in this work. Approval provenance must remain internal-identity based. |
| Experiments | Contract requires `experiments(id, app_id, experiment_type, configuration, observations, result, success)` | Quantum/other experiment records remain application-domain data; not session state. |
| Reverse engineering | Contract requires `reverse_engineering_operations(id, source_app_id, analyst_app_id, objective, discovered_structure, discovered_behavior, status)` | Authorized case/operation data remains separate; session authentication cannot grant RE clearance. |
| Intelligence sessions | Contract requires `intelligence_sessions(id, app_id, input_id, objective, analysis, status)` | These are domain/AI work sessions, not login sessions. Keep distinct from the new auth-session repository. |
| Sync projections/events | Existing bridge has `recursive_earth_sync_records` and `recursive_earth_sync_events` with service-role-only access | Projections/events are not the canonical identity or auth-session store. Keep the auth-session domain out of generic application-state sync. |
| Descendants | Explicitly excluded from the compatibility bridge contract | No changes to `re_descendants` or descendant records in this stage. |

### Evidence limitation

The checked-in compatibility SQL is a proposal and supplies a required-column readiness contract, not the authoritative DDL for every existing domain table. The recovered 2026-12-02 schema dump was inspected for exact table definitions and constraints; the 2026-12-05 live mapping document supersedes that dump for later live-schema changes. Therefore this review does **not** claim that all existing constraints, unique indexes, foreign keys, triggers, grants, and RLS policies have been verified. Those require the authoritative applied migration/schema inventory before any live migration.


## Local-domain to live-schema mapping decisions

The December 5 live-schema mapping is the governing reference for the current project; the December 2 dump is retained as a historical schema snapshot only.

| Local domain | Live schema candidate(s) | Decision before general state repository |
|---|---|---|
| Local profiles / `re_profiles` | `identities`, `app_owners`, `app_access` | Partial mapping only. Keep Auth UUID, internal identity UUID, local user ID and ownership/access records distinct. Email is an attribute, never the identity join key. |
| Sectors / `re_sectors` | `app_capabilities`, `system_blueprints`, capability registry | No equivalent sector-governance table established. Do not equate a capability assignment with a governed sector. |
| Descendants / `re_descendants` | `app_instances`, `generation_lineage`, `app_versions`, `app_owners`, `app_access` | Strong conceptual overlap but a local row fans out to multiple relational records. Preserve IDs and lineage. This stage performs no descendant writes. |
| Reverse engineering | `reverse_engineering_operations` | Partial. Clearance, source authorization, reference attestation and Owner approval need explicit mapping. |
| Quantum experiments | `experiments` | Strong overlap. Define typed mapping for circuit, qubit count, shots, seed, Qiskit source, reproducibility hash and provenance before syncing. |
| AFEKAYE / AI sessions | `intelligence_sessions`, `system_blueprints` | Partial. These are domain work sessions, never login sessions. Keep separate from `recursive_earth_auth_sessions`. |
| Global policies | `ownership_rules`, `generation_rules`, `cooperation_permissions`, `app_capabilities`, `app_resource_budgets` | Distributed policy model. Define scope, version, precedence and conflict rules; do not flatten into one unqualified row. |
| Audit/security events | `identity_events`, `evolution_events`, `descendant_creation_events` | Partial. These domain events do not by themselves establish a complete immutable security audit stream. |
| Root registry | `recursive_earth_root_registry` | Live-only later addition relative to the recovered December 2 dump. Preserve canonical and historical records; no writes in this work. |
| RECOIN / wallet | `resource_allocations`, `resource_requests`, `resource_loans` | These are resource-governance concepts, not a monetary wallet or ledger. No substitution or sync mapping is approved here. |
| Social / sponsorship / game / OS profiles | No exact direct live equivalent established in the mapping | Keep as separate domain candidates. Do not create tables until field-level gaps, ownership and sync semantics are reviewed. |

### Authorization boundary implications

- `identities.status` and `identities.external_auth_id` establish the canonical identity mapping; `app_owners` and `app_access` establish separate ownership and delegated access relationships.
- The new `IdentityRepository` resolves identity only. It does not grant sector, app, Owner, reverse-engineering, quantum-hardware or export permissions.
- Existing server-side policy checks remain in force. A future authorization adapter must evaluate current ownership/access status, expiry and permissions from the correct authoritative source rather than trusting a role claim embedded in a token.
- The new auth-session table is strictly for application login sessions. It must not absorb `intelligence_sessions`, AFEKAYE work sessions, AI memory, or generic application-state snapshots.


## Direct live Supabase inspection (2026-12-06)

Read-only inspection of project `nekhagvhliunivnqyeje` confirmed it is `ACTIVE_HEALTHY`, PostgreSQL 17.12, with three recorded migrations:
- `20261205091402_recursive_earth_owner_auth_and_rpc_hardening_20261205`
- `20261205091437_recursive_earth_child_creation_owner_scope_20261205`
- `20261205200740_recursive_earth_recoin_transactional_sync_20261205`

The live `public` schema currently has 40 tables and RLS is enabled on all 40. The principal identity/ownership inventory is:
- `identities`: 1 row; `external_auth_id` unique; RLS enabled.
- `app_owners`: 3 rows; composite primary key `(app_id, identity_id)`; RLS enabled.
- `app_access`: 0 rows; `app_id` and `identity_id` are nullable; RLS enabled.
- `app_instances`: 3 rows; parent/root self-references use `ON DELETE SET NULL`; RLS enabled.
- `app_versions`: 3 rows; unique `(app_id, version_number)`; FK to app instance cascades.
- `generation_lineage`: unique `(parent_app_id, child_app_id)`; both parent/child FKs cascade.
- `experiments`, `reverse_engineering_operations`, `intelligence_sessions`: all RLS-enabled and app-instance-linked; app-instance deletion cascades to these domain records.
- `recursive_earth_root_registry`: 3 rows; unique `root_id`, canonical-vs-historical role consistency check, and `ON DELETE RESTRICT` for both root IDs and approving identity.

All 40 public tables have RLS enabled and each currently has exactly one policy. Thirty-eight tables use Owner-gated `ALL` policies through `is_recursive_earth_owner()`; `resource_loans` uses `is_recursive_network_loan_owner(allocation_id)`; the root registry has Owner-only SELECT. Aggregate privilege inspection found zero public-table SELECT/INSERT privileges for `anon`, zero INSERT/UPDATE/DELETE for `authenticated`, SELECT on exactly one table for `authenticated` (the root registry, still restricted by Owner-only RLS), and zero direct SELECT/INSERT/UPDATE privileges for `service_role`. The live design therefore relies on narrowly scoped server/RPC paths rather than blanket direct table grants.

The live `is_recursive_earth_owner()` helper is `SECURITY DEFINER`, has an empty search path, and checks the canonical root, `ownership_level = 'owner'`, `identities.external_auth_id = auth.uid()`, and `identities.status = 'active'`. Its EXECUTE privilege is available to `authenticated`, not `anon`.

### Live blockers for cloud identity/session activation

The following are currently absent from the live database:
- `public.resolve_recursive_earth_sync_identity(uuid)`
- `public.recursive_earth_sync_schema_status()`
- `public.recursive_earth_sync_records`
- `public.recursive_earth_sync_events`
- `private.recursive_earth_auth_sessions`

Therefore the current server adapter's canonical Supabase identity resolver cannot yet resolve identities in the live project. Supabase-backed application login through this new boundary intentionally fails closed until a separately reviewed, private resolver migration exists. Local authentication remains separate. The compatibility bridge and auth-session SQL files in this PR are proposals only; no migration was applied.

### Schema hazards recorded, not changed

- `app_access.app_id` and `identity_id` are nullable, and `app_access.status` has no database CHECK constraint. Authorization must validate complete identity/app scope, active status and expiry.
- `app_owners.ownership_level`, `identities.status`, and several domain status/type columns are text without CHECK constraints. Server-side validation and controlled write paths are required.
- `app_instances` has many child FKs with `ON DELETE CASCADE`; deleting an app instance can cascade through ownership, access, versions, lineage, experiments, reverse-engineering operations, intelligence sessions and other domain records. Root-registry FKs are `RESTRICT`, protecting registered roots, but no deletion should be attempted as part of this work.
- `app_owners` uses a composite primary key and has no generic `id` column. Keep this exact shape in every adapter/readiness contract.
- The current live root registry has three rows. Canonical and historical root records remain untouched.

## Separate persistence boundary

- `IdentityRepository`: resolves a verified external Auth UUID to the canonical internal identity; it does not substitute one UUID for the other.
- `SessionRepository`: persists individual app sessions independently of `RecursiveEarthStore`; stores SHA-256 token fingerprints, canonical identity, provider, expiry and revocation; never stores raw bearer tokens.
- General application-state repository: deliberately not started. It must not own credentials, identity mappings, login sessions, or revocation state.

## Additive cloud schema proposal

`IDENTITY_SESSION_PERSISTENCE.proposed.sql` defines a private `recursive_earth_auth_sessions` table. It is proposal-only. No SQL was executed. The table is distinct from `afekaye_session_projection` and `intelligence_sessions`, and grants no access to `anon` or `authenticated`. Supabase-backed records bind both the verified Auth user UUID and stable Auth `session_id`, allowing logout to revoke all access-token generations for that Auth session; local sessions have neither external identifier.



### Supabase security-linter findings (read-only; no changes applied)

The live security issue scan returned:
- Leaked Password Protection is disabled (Auth configuration warning).
- Four SECURITY DEFINER functions are executable by `authenticated`: `create_child_app`, `is_recursive_earth_owner`, `is_recursive_network_owner`, and `is_recursive_network_loan_owner`.
- Two private RECOIN sync tables have RLS enabled with no policies, consistent with a deny-by-default server/RPC-only design.

The owner helper functions are used by the existing Owner-gated RLS policies and explicitly require an active mapped identity. `create_child_app` also checks the canonical root, active parent, autonomy profile, and either owner or delegated access. However, its delegated `app_access` check tests `status = 'active'` but does not check `expires_at`; this can allow an expired delegated grant to pass that RPC check. It also uses deprecated `auth.role()` to detect the service-role bypass. This is a separate live RPC hardening issue and has **not** been changed as part of this identity/session PR.

Recommended later correction: add `(a.expires_at IS NULL OR a.expires_at > now())` to the delegated access predicate, retain all existing root/owner checks, and replace deprecated role detection with a current supported server-role check after verifying the Supabase API guidance. Do not weaken the Owner RLS model or make the function callable by `anon`.

### Supabase Auth revocation boundary

The password-login route uses Supabase Auth only as a credential verifier. After password sign-in, it verifies the returned access token server-side, then calls `auth.admin.signOut(verifiedAccessToken, 'local')` before issuing an independent Recursive Earth application session. The access and refresh tokens are not returned to the client or persisted. If upstream sign-out fails, the route fails closed and issues no Recursive Earth session. The GoTrue integration workflow is being used to verify that local-scope sign-out rejects the first session's refresh token while preserving a second independent session; until that workflow passes, this provider behavior remains pending integration acceptance.

This is distinct from the bearer-token fallback path: if a caller presents an already-issued Supabase access JWT directly, Recursive Earth verifies it and records its verified Auth `session_id`; application logout revokes the Recursive Earth session records associated with that session ID, but does not currently call GoTrue sign-out for that pre-existing upstream session. Supabase documents that revoked access-token JWTs can remain valid until their `exp` time, and that immediate validation can be performed by checking the JWT `session_id` against `auth.sessions` (or by invoking the appropriate Supabase Auth sign-out operation with the user's JWT). See [Supabase user sessions](https://supabase.com/docs/guides/auth/sessions) and [signing out](https://supabase.com/docs/guides/auth/signout).

Live inspection confirms `auth.sessions` exists but direct SELECT/DELETE is not granted to `service_role`, `authenticated` or `anon`. Do not claim global or immediate revocation of pre-existing upstream sessions from the application logout path. A later separately reviewed design must address that bearer-token fallback case, for example by passing a verified short-lived access token to a server-side sign-out operation or by a narrowly scoped server-only mechanism. Never persist a refresh token or raw bearer token in the session repository.

## Verification still outstanding

- Execute unit/integration tests in a real checkout; the first PR workflow found and exposed compile/test failures, which have been repaired; a fresh workflow run is still required.
- Review actual applied schema DDL for all domains above, including constraints, indexes, grants, and RLS.
- Decide the authoritative multi-instance session persistence strategy before production activation. The current file-backed repository is a local durable boundary, not a distributed lock/transaction service. Supabase access-token refreshes are grouped by the verified JWT `session_id`, so app logout revokes all local app records for that Auth session, not only one access-token fingerprint.
- Define backup/restore and key-rotation procedures; never restore session records without coordinating signing-key state.
- Only after identity/session verification passes should general application-state repository design begin.

## CI feedback and repairs

The first branch workflow completed its production build successfully and exposed the following compile/test defects:
- The identity adapter's narrow return type discarded the full `EcosystemUser` shape. It is now generic and preserves the concrete canonical user type supplied by the application.
- A direct session-record collision test fixture omitted the explicit null external Auth session ID for local sessions; the fixture now matches the schema.
- The signed-token email validator had an over-escaped regular expression; it now uses the intended whitespace-aware email pattern.

These are code repairs, not test-pass claims. A subsequent workflow run is still required to verify the fixes and discover any remaining failures.

## Latest CI verification

Latest checked branch head: `36ee136d72cd47ab69d5b2315bd81f6209e97199`.

- Recursive Earth verification run #404: production build, full configured test suite, canonical application/server lint, and server/test TypeScript validation all passed.
- Recursive Earth verification run #837: preflight, regression tests, TypeScript validation, focused server/registry validation, and production build all passed.

This verifies the code at the listed head. It does not verify a live Supabase auth-session migration, a multi-instance deployment, or production runtime configuration. No such migration or deployment was performed.

## Latest schema-contract test verification

At branch code/test head `eeb9e8f555870a54fe28badf47993a8bfb7d399e`:
- Verification run #414 passed production build, full configured persistence/authorization tests (including the new private auth-session SQL contract), canonical lint, and server/test TypeScript validation.
- Verification run #847 passed existing hardening regression tests, TypeScript validation, focused server/registry validation, and production build.

No live schema changes were made during this audit. Subsequent branch commits are documentation-only.


## Narrow cloud identity/session RPC proposal (2026-12-06)

A separate proposal now exists at `docs/SUPABASE_IDENTITY_SESSION_RPC.proposed.sql`. It is intentionally separate from `SUPABASE_COMPATIBILITY_BRIDGE.proposed.sql`; it does not create the generic sync projection/event tables and does not alter any application domain.

The proposal supplies five service-role-only wrappers:
- Resolve a verified external Supabase Auth UUID to an active internal identity UUID.
- Issue a durable Recursive Earth application session after checking identity/provider binding.
- Authorize a session only when the exact token hash, session ID, identity ID, provider and external Auth IDs match, the identity remains active, and the session is unexpired/unrevoked.
- Revoke one exact Recursive Earth session.
- Revoke all Recursive Earth application sessions bound to one Supabase Auth `session_id`.

The wrappers use `SECURITY INVOKER`, an empty `search_path`, fully qualified table/function references, an explicit service-role JWT claim check, and explicit revocation of default PUBLIC/anon/authenticated EXECUTE grants. The invoker role therefore relies on the explicit service-role column/table privileges and service-role RLS bypass; it does not gain elevated table access through a definer owner. They store no raw access/refresh tokens and expose no DELETE operation. They do not grant application, Owner, sector, descendant, export, or RECOIN permissions.

Important deployment boundary: the wrappers are proposal-only and have not been applied or tested against the live database. Their public-schema placement is a deliberate PostgREST RPC compatibility choice; before approval, verify that the project's exposed-schema configuration and current Supabase security advisors accept this narrow pattern. If public-schema SECURITY DEFINER wrappers are not acceptable under the project's current API configuration, use a server-side direct database connection or a separately reviewed private-schema invocation design instead of weakening grants.

The app-session revoke RPC does not revoke the underlying Supabase refresh-token family or invalidate already-issued Supabase access JWTs. The server must also call Supabase Auth `signOut({ scope: 'local' })` with the user's verified access JWT when full upstream logout is required. Supabase documents that access JWTs remain valid until their `exp` even after sign-out. See the official [session guide](https://supabase.com/docs/guides/auth/sessions) and [sign-out guide](https://supabase.com/docs/guides/auth/signout).

The next implementation gate is to validate this proposal with static SQL checks and a no-cost isolated test path, then implement the Supabase-backed `SessionRepository` adapter behind the existing interface. No live migration, branch database, application-state repository, or deployment is authorized by this proposal.


## Supabase session repository adapter (2026-12-06 continuation)

A separately testable adapter now exists at `server/supabaseSessionRepository.ts`. It implements the five narrow RPC operations without replacing or changing the local file-backed `SessionRepository`. It is intentionally not wired into Express middleware or selected by an environment flag yet; production authentication therefore remains on the existing local persistence path until the proposal migration and integration gates are complete.

The adapter:
- Resolves only UUID-shaped external Auth IDs through `re_recursive_earth_resolve_identity`.
- Sends the internal identity UUID separately from the external Auth user/session UUIDs.
- Converts bearer tokens to SHA-256 fingerprints before any RPC call; the raw token is never an RPC argument.
- Uses separate issue, authorize, individual-revoke, and Auth-session-revoke RPCs.
- Fails closed on invalid inputs, RPC errors, unexpected response types, and unavailable functions.

The shared `resolveInternalIdentityId` helper now targets the same dedicated resolver RPC, avoiding a dependency on the broader compatibility-bridge resolver name. This does not make the live login path operational: the resolver and session RPCs remain absent from the live database.

A new `tests/supabaseSessionRepository.test.ts` suite covers resolver UUID validation, token fingerprint-only RPC arguments, distinct issue/authorize/revoke calls, Auth-session revocation counts, and fail-closed behavior. The package test command includes the suite. The tests have been authored and statically reviewed, but no GitHub Actions run has yet been returned for the latest commits; they must not be reported as executed/passing until CI supplies a result.

Read-only live check on 2026-12-06 reconfirmed that all six required objects are absent: the private session table and five public RPCs. No live database object was created or changed. The adapter must remain unwired until both proposal migrations are approved/applied and a controlled integration test verifies grants, RLS, RPC return shapes, session lifecycle, and upstream Supabase Auth sign-out.


### Verification update after adapter implementation

GitHub Actions run #427 for the adapter/test revision completed successfully:
- Server and test TypeScript validation — passed.
- Production build — passed.
- Persistence and authorization test suite (including the newly added Supabase session adapter tests) — passed.
- Canonical application and server TypeScript validation — passed.

A second independent workflow run (#860) for the same PR revision was still in progress at the time of this update; its result is not assumed. No live migration or production deployment was performed.


### Final verification note for this continuation

The second independent Actions run (#860) was ultimately marked cancelled after its regression tests, TypeScript validation, focused server/registry validation, and production build steps had all completed successfully; because GitHub marked the job cancelled, it is not counted as a successful workflow. The earlier complete run #427 remains the successful full-suite result for the adapter revision. The subsequent SQL-only future-expiry guard and its matching test assertion were added after those runs. A fresh workflow result for that last SQL/test-only commit has not been returned. Current read-only static contract review passes 29/29 checks. Do not equate these static checks with executing the SQL against PostgreSQL.


## Final verification correction (2026-12-06)

This section supersedes earlier statements in this document that the latest adapter/expiry-guard CI result was still outstanding or that the adapter tests had not yet been executed.

The final proposal/test revision at commit `a855fb43780fa602655139b8537d4f98f9feb1d9` has two completed successful GitHub Actions verification workflows:
- Run #431 — `success`.
- Run #864 — `success`.

The adapter implementation revision at commit `aad5cd1561d1e27b7a7f0defca8d2019d3d7f518` also has two completed successful workflows (#430 and #863). The final revision includes the database-side future-expiry guard and its schema-contract assertion; the successful #431 and #864 runs close the CI gap recorded in the preceding note.

These CI results verify the configured repository workflows, including the relevant test/build/type-check steps as defined by those workflows. They do **not** constitute execution of the proposed SQL against PostgreSQL, live migration approval, multi-instance session validation, production configuration verification, or successful upstream Supabase Auth sign-out.

Current status remains:
- Supabase auth-session table and five narrow RPCs are proposal-only and absent from the live project.
- The Supabase session repository adapter remains intentionally unwired from Express middleware.
- File-backed session persistence remains the active local path; it is single-instance and not a distributed session store.
- Upstream Supabase Auth session/refresh-token revocation remains unresolved; Recursive Earth app-session revocation is a separate boundary.
- PR #33 remains open and Draft.
- No live migration, deployment, canonical-root change, or `re_descendants` write was performed.
- General application-state repository work remains paused until the identity/session cloud boundary and logout strategy are independently completed.


## Upstream Supabase Auth lifecycle correction (2026-12-06)

This section supersedes the earlier logout limitation notes above for the password-login path.

The reviewed server flow uses Supabase Auth as a credential-verification provider, not as the long-lived Recursive Earth application-session provider:

1. The server signs in with the submitted password using the anon client.
2. It verifies the returned access JWT with Supabase Auth `getUser` and validates its expiry and `session_id` claim.
3. Before resolving the internal identity or issuing any Recursive Earth application token, it calls the server-only Supabase Admin API `auth.admin.signOut(verifiedAccessToken, 'local')`. This revokes the temporary upstream session's refresh-token family without terminating other user devices/sessions.
4. If upstream revocation fails or the Admin client is unavailable, the login fails closed with HTTP 503 and no Recursive Earth application session is issued. If the JWT verification or canonical identity mapping subsequently fails, the temporary Auth session has already been revoked.
5. Only after successful upstream revocation and canonical identity resolution does the server issue and persist the separate Recursive Earth app session. Its provenance records `auth_provider='supabase'` and the verified external Auth user UUID, but no upstream Auth session ID. The existing optional session-ID field and revoke-by-Auth-session RPC remain for legacy rows during migration.
6. The Supabase access JWT and refresh token are neither returned to the browser nor persisted in the app session repository, file state, SQL table, or cookies. Recursive Earth logout therefore revokes only the independent Recursive Earth session; there is no live upstream Supabase session left from this password login to terminate.

This avoids retaining a refresh token or relying on a short-lived access JWT at some later logout time. Supabase documents that server-side Admin sign-out accepts the user's JWT and supports the explicit `local` scope; it also documents that revoked access JWTs may remain cryptographically valid until `exp`. The app therefore discards the temporary JWT and never accepts it as a Recursive Earth credential. See [Supabase JavaScript Admin signOut](https://supabase.com/docs/reference/javascript/auth-admin-signout), [sign-out scopes](https://supabase.com/docs/guides/auth/signout), and [session/JWT lifetime](https://supabase.com/docs/guides/auth/sessions).

The adapter and helper changes are code-only on the hardening branch. The private session table and RPCs remain proposal-only and absent from the live project. The local file-backed repository remains the active persistence path until separate migration approval and integration verification. This flow applies to the existing password-login fallback; other future Auth providers (OAuth, SSO, magic links, MFA) must use an equivalent verified credential exchange and upstream-session lifecycle, or explicitly define a different session model before activation.

Operational limitation: if Supabase Auth is unavailable during sign-out, the login is rejected and no app token is issued, but Supabase may retain the temporary upstream session until it can be revoked by its own lifecycle controls. No refresh token is retained by Recursive Earth for later retry. This is safer than issuing an app session while silently leaving an unconfirmed upstream session, but it is not a guarantee of cleanup during a prolonged upstream outage.

The app still needs an integration test against a disposable Supabase Auth user to confirm the deployed project's service-role Admin sign-out behavior and refresh-token revocation. No live user session was created or revoked during this code review.


### CI result for upstream Auth lifecycle implementation

The code/test revision `127c4db83f0ab8c6a62616ac8c9e877db2a3cb74` completed GitHub Actions run #442 successfully. All four jobs passed:
- Canonical application and server TypeScript validation.
- Server and test TypeScript validation.
- Production build.
- Persistence and authorization test suite, including the new temporary Supabase Auth revocation tests and SQL contract assertions.

The parallel workflow #875 was cancelled and is not counted as a successful run. The documentation-only commits after the tested code/test revision have not been through a separate workflow; no application code changed after the tested revision.

This verifies repository code, tests, type checks and build only. It does not verify the Supabase Admin sign-out call against a live disposable Auth user, execute the proposal SQL, apply migrations, deploy, or validate production settings. Those remain separate gates.


### SQL privilege-model refinement after Supabase documentation review

A second security review refined the narrow RPC proposal. All five public RPCs are now explicitly `SECURITY INVOKER`, not `SECURITY DEFINER`. They retain an empty `search_path`, fully qualified object references, an explicit `service_role` JWT-role guard, and EXECUTE grants only to `service_role`; execution is revoked from `PUBLIC`, `anon`, and `authenticated`.

Because invoker functions run with the caller's privileges, the proposal grants `service_role` only column-level SELECT on `public.identities(id, external_auth_id, status)` for canonical mapping and active-state checks. This is not a table-wide SELECT grant and provides no identity-table write privilege. The private auth-session table retains its narrow service-role SELECT/INSERT/UPDATE grants. The service role already bypasses RLS by design; no browser role receives any new privilege.

This refinement follows current Supabase Database Functions guidance, which recommends `SECURITY INVOKER` by default, requires an empty/controlled search path for definer functions, and cautions against putting SECURITY DEFINER functions in exposed schemas: [Supabase Database Functions](https://supabase.com/docs/guides/database/functions). The previous text describing the RPC wrappers as SECURITY DEFINER is superseded by the current SQL file. This proposal still needs independent SQL review and disposable-project integration/advisor checks; it has not been applied to the live database.


### Final CI for invoker-only SQL proposal

The SQL privilege refinement and its corrected contract assertion at code/test commit `4ad9e36187337377cb543d7df72399078265eff2` passed GitHub Actions run #452. All four jobs passed: canonical TypeScript validation, server/test TypeScript validation, production build, and the full persistence/authorization test suite.

Run #450 initially exposed one test-only regex escaping error in the new SQL security-mode assertion (116 passed, 1 failed, 2 intentionally skipped). The assertion was corrected, the existing cross-line grant assertion was preserved, and run #452 passed. The parallel run #885 has not been counted. The documentation-only commit after this verified code/test revision is not separately workflow-tested.

The tests statically verify five `SECURITY INVOKER` declarations, absence of `SECURITY DEFINER` declarations, the column-scoped identity SELECT grant, service-role-only execution grants, empty search paths, and existing session invariants. They do not execute the proposal SQL against PostgreSQL or verify PostgREST configuration, actual grants, or Supabase Admin sign-out against a disposable Auth user.


## Shared asynchronous session persistence boundary (2026-12-06)

The application now depends on a narrow `SessionPersistence` interface rather than directly calling the synchronous file repository. Both the local adapter and the proposal-only Supabase adapter implement the same async contract:
- `issue` persists a new application session before its token is returned.
- `authorize` verifies the exact session, identity, token fingerprint, expiry, provider and external Auth binding.
- `revoke` revokes the exact session using session ID, internal identity UUID and token fingerprint.
- `revokeExternalAuthSession` remains available for legacy records that carry an upstream Auth session ID.

The active server instance is explicitly wired to `LocalSessionPersistence` over the existing durable file repository. `SupabaseSessionRepository` implements the same interface but is **not instantiated or activated** in Express. This means no cloud persistence activation is implied by the interface refactor; the Supabase adapter remains gated on separate migration approval and live integration testing.

The local repository now has `revokeExact`, so logout cannot revoke a different user's session or a session whose bearer token does not match the persisted SHA-256 fingerprint. Express login, authorization middleware, and logout now await the persistence contract. Logout returns HTTP 503 rather than claiming success when durable revocation cannot be confirmed.

The code/test revision `6adc32989863c7c6f4782c6be5e69492ad711244` passed GitHub Actions run #463: canonical TypeScript validation, server/test TypeScript validation, production build, and persistence/authorization tests all passed. Independent parallel run #896 also completed successfully.

This remains an identity/session-only change. The general application-state repository is still not started; no live Supabase migration, deployment, root/lineage mutation, or `re_descendants` write occurred.


## Express 4 asynchronous error propagation hardening (2026-12-06)

- The repository pins Express 4.21.2. Express 4 does not automatically forward rejected promises from async route handlers or middleware to the error handler.
- Added `server/asyncHandler.ts` to forward both synchronous throws and rejected promises to `next(error)`.
- Wrapped all 11 async Express route handlers and the asynchronous `requireAuth` middleware. This includes login, owner claim, logout, quantum/reverse-engineering, Supabase owner operations, project archive, AFEKAYE and WILL endpoints.
- Added `tests/expressAsyncHandler.test.ts` for rejected-promise and synchronous-throw forwarding, and included it in the standard test command.
- This is a code change after CI run #465. New CI results are not yet available; do not mark this correction verified until both TypeScript jobs, the complete test suite and production build pass on the new head.
- No Supabase migration, live database change, deployment, root/descendant change or general application-state repository was introduced.


## Express 4 async error-propagation verification closure (2026-12-06)

This section supersedes the earlier note above that the async-handler correction was awaiting CI.

- Code commit `78ff00b775551c5422ca247631b38b1191e1c87c` introduced the wrapper and regression tests.
- Final branch head `e2ef33b8c32221dc3b952ee5a854ed024ed7e48a` includes the documentation reconciliation.
- GitHub Actions run #467 passed all four jobs: canonical application/server TypeScript validation, server/test TypeScript validation, complete persistence/authorization tests (including the new Express async-handler tests), and production build.
- Independent verification run #900 also completed successfully.
- Read-only reinspection confirmed all 11 asynchronous routes use the wrapper and asynchronous `requireAuth` is wrapped.

The async error-propagation correction is verified at repository CI level. This does not substitute for live runtime/deployment verification. The local session repository remains single-instance; no multi-process locking or shared-store guarantee is claimed. Supabase SQL remains proposal-only and unexecuted. The Supabase adapter remains unwired. No live database, deployment, root or descendant changes occurred.



## Identity/session continuation verification ledger (2026-12-06)

This addendum supersedes earlier "latest CI" and pending-key-rotation notes where they refer to an older branch head.

Current verified implementation head: `5710c1b155c91e880fe3e66ba8356359876bd0c5`.

Completed CI on that exact head:
- Identity and session PostgreSQL integration run [47623043753](https://github.com/afekaye/Recursive-earth-/actions/runs/47623043753): success. Includes the rollback transaction followed by an independent-connection assertion; an uncommitted session is not visible/authorizable after rollback.
- Recursive Earth verification run [47623043765](https://github.com/afekaye/Recursive-earth-/actions/runs/47623043765): success.
- Recursive Earth verification run [47623043777](https://github.com/afekaye/Recursive-earth-/actions/runs/47623043777): success.

Additional completed changes at this head:
- HMAC signing-key rotation supports one verification-only previous key while all new tokens use the active key. Weak, placeholder, or duplicate key configuration fails closed. The previous key is retired after the 12-hour token lifetime plus rollout/clock-skew allowance.
- `docs/SESSION_SIGNING_KEY_ROTATION.md` records the operational procedure.
- `.env.example` documents the optional `SESSION_SECRET_PREVIOUS` setting.
- `docs/IDENTITY_SESSION_POSTGRES_VALIDATION.md` records the rollback and key-rotation verification.

## Remaining gates before declaring the full identity/session boundary complete

1. **No-cost hosted Supabase Auth lifecycle verification:** the Admin `signOut(accessToken, 'local')` behavior and refresh-token-family revocation still have only adapter-level mock tests. No disposable hosted Supabase Auth project was available without incurring a paid branch/resource or changing production users. Do not create a paid branch or touch live users to close this.
2. **Cloud session schema integration:** the private auth-session table and five narrow RPCs remain proposal-only and absent from the live project. The adapter remains unwired; no production activation is claimed.
3. **Multi-instance durability:** the active local JSON session repository is a single-instance persistence adapter, not a distributed transaction/locking service. A shared cloud adapter cannot be activated until the proposal is approved, applied under separate authorization, and tested against the actual hosted schema.
4. **Operational runtime verification:** key rotation has code-level tests and a runbook, but production secret rollout has not been performed or verified.

Until those gates are closed, retain the existing local adapter, keep the Supabase adapter inactive, and keep general application-state repository work paused. This continuation performed no live SQL, migration, deployment, PR merge, paid-resource creation, canonical-root modification, or `re_descendants` write.



## Identity resolver module isolation and verification (2026-12-06)

The canonical Auth-UUID-to-internal-identity resolver has been extracted from `server/supabaseBridge.ts` into the dedicated `server/supabaseIdentityResolver.ts` module. The Express password-login path and the sync adapter import the dedicated module directly. The old bridge re-exports the helper only for compatibility with any existing consumers; it no longer owns identity-resolution implementation. This removes a code dependency from the identity/session login boundary to the general application-state synchronization module.

Added `tests/supabaseIdentityResolver.test.ts` for valid UUID mapping, malformed UUID rejection without an RPC, RPC errors, malformed return values, and thrown provider errors. The migration-contract suite now asserts the module separation and direct imports.

Verification at exact head `98af98c07774d283b0d9d35e8cac2c33dffa6915`:
- Identity/session disposable PostgreSQL integration run [47623532059](https://github.com/afekaye/Recursive-earth-/actions/runs/47623532059): success. It applied both proposal SQL files only to the ephemeral PostgreSQL service and passed grants/RLS, identity/session lifecycle, rollback, and independent-connection checks.
- Full persistence/authorization tests, server/test TypeScript validation, canonical application/server TypeScript validation, and production build run [47623532070](https://github.com/afekaye/Recursive-earth-/actions/runs/47623532070): success.
- Independent typecheck/build run [47623532063](https://github.com/afekaye/Recursive-earth-/actions/runs/47623532063): success.

An earlier intermediate workflow on commit `97185b5` failed because a static test still expected the resolver implementation to remain inside `supabaseBridge.ts`. The test was corrected to assert the new dedicated module and import boundaries; the final runs above passed. The intermediate failure is retained in CI history and is not represented as a passing run.

This closes the code-level module-isolation check only. Hosted Supabase Auth sign-out against a disposable hosted Auth project, live migration, production activation, multi-instance local-file limitations, and runtime secret rollout remain separate gates. No live database mutation, deployment, paid resource creation, PR merge, canonical-root modification, or `re_descendants` write occurred.



## Supabase Auth SDK logout request-contract verification (2026-12-06)

Added `tests/supabaseAuthLogoutSdkContract.test.ts`, which exercises the repository's pinned `@supabase/supabase-js` / `@supabase/auth-js` version (2.119.2) with an injected in-memory fetch transport. This is not a mocked `auth.admin.signOut` method: the installed SDK constructs and sends the request through the injected transport. The test verifies:
- HTTP POST to `/auth/v1/logout?scope=local`;
- the verified access JWT is sent as the Bearer authorization;
- the configured service-role key is sent as the API key;
- a provider rejection is surfaced as failed revocation.

The test uses a reserved `.invalid` hostname and fake test key, so it makes no network request and cannot affect a Supabase project. The wrapper continues to fail closed on SDK/provider errors. This verifies the pinned SDK's request construction and wrapper behavior, not the hosted GoTrue server's behavior or a real refresh-token revocation. Hosted disposable Auth lifecycle verification remains open.

Verification at exact code/test head `fc58c4e0afd485b661cbeed47f1690f93dad42b7`:
- [Recursive Earth verification run 47623754949](https://github.com/afekaye/Recursive-earth-/actions/runs/47623754949): success; production build, all 130 tests (128 passed, 2 intentionally skipped), server/test TypeScript and canonical application/server TypeScript all passed.
- [Disposable PostgreSQL identity/session integration run 47623754930](https://github.com/afekaye/Recursive-earth-/actions/runs/47623754930): success.

No live Supabase SQL, hosted Auth user, project setting, deployment, paid resource, PR merge, canonical root, or `re_descendants` record was changed.



## Final CI confirmation for the SDK logout-contract addition (2026-12-06)

Documentation-only head `cf81eb38f3f345df2060a4a8948418553f2f9bf3` has completed CI successfully. The tested code/test parent is `fc58c4e0afd485b661cbeed47f1690f93dad42b7`; the documentation-only commit changes no runtime source.

- [Persistence, authorization, TypeScript and production-build verification 47623809432](https://github.com/afekaye/Recursive-earth-/actions/runs/47623809432): success.
- [Independent Recursive Earth verification 47623809430](https://github.com/afekaye/Recursive-earth-/actions/runs/47623809430): success.
- [Disposable PostgreSQL identity/session integration 47623809453](https://github.com/afekaye/Recursive-earth-/actions/runs/47623809453): success.

The full test job reported 130 tests: 128 passed, zero failed, and two intentionally skipped because protected local backup/keystore artifacts are not stored in GitHub CI. The SDK logout-contract tests passed. This does not close the hosted GoTrue lifecycle gate: no real hosted Auth session was created or revoked.

The local JSON session repository remains explicitly single-instance. Its in-memory snapshot plus atomic file replacement does not provide cross-process serialization; do not run multiple server processes against the same session file. Do not claim multi-instance durability until a shared transactional persistence backend is separately approved and exercised. The Supabase session schema/RPCs remain unapplied and the cloud adapter remains inactive.

## Branch-head verification reconciliation (2026-12-06)

This is the latest status addendum and supersedes earlier pending-CI and upstream-logout statements in the historical notes above.

The current branch head `a8a734901a482d306f6c4c413c433b13fdaa73c0` completed all three relevant GitHub Actions workflows successfully:
- [Main CI run 47624047145](https://github.com/afekaye/Recursive-earth-/actions/runs/47624047145): canonical application/server lint, server/test TypeScript validation, persistence/authorization tests, and production build all passed.
- [Recursive Earth verification run 47624046597](https://github.com/afekaye/Recursive-earth-/actions/runs/47624046597): success.
- [Disposable PostgreSQL identity/session integration run 47624046609](https://github.com/afekaye/Recursive-earth-/actions/runs/47624046609): success. The workflow applies both proposal SQL files only to its ephemeral PostgreSQL service and verifies privileges, RLS, identity/session lifecycle, rollback, and independent-connection behavior.

The password-login path's upstream Supabase lifecycle is now implemented as described in the later "Upstream Supabase Auth lifecycle correction" section: it verifies the temporary access JWT, calls server-only `auth.admin.signOut(verifiedAccessToken, 'local')`, and issues no Recursive Earth app session if that revocation fails. The older paragraph claiming upstream revocation was not implemented is historical and superseded. The SDK contract test exercises the pinned SDK request construction through an in-memory transport; it does not prove hosted GoTrue behavior or real refresh-token-family revocation.

The cloud session SQL remains proposal-only in the live project, even though it has now been executed successfully against disposable PostgreSQL in CI. The Supabase adapter remains unwired; local file-backed persistence remains active and single-instance only. The local app-session revocation boundary is separate from upstream Auth revocation. The optional external Auth session ID/revoke-by-session path is for legacy records; new password-login app sessions do not retain that upstream session ID.

The remaining gates are unchanged:
1. No-cost hosted/disposable Supabase Auth integration that proves the actual hosted GoTrue Admin sign-out and refresh-token revocation behavior. Do not use paid branches or production users.
2. Separate Owner authorization before any live private session table/RPC migration; no live SQL has been applied.
3. A separately approved shared transactional persistence strategy before multi-instance operation or cloud adapter activation.
4. Production secret rollout/rotation and runtime verification.
5. Confirm and design equivalent verified credential-exchange/session lifecycle for any future OAuth, SSO, magic-link, or MFA provider before enabling it through this boundary.

No live Supabase migration, deployment, PR merge, paid resource creation, canonical-root change, or `re_descendants` write occurred. General application-state repository work remains paused until the identity/session boundary gates are closed.


## GoTrue lifecycle and current CI confirmation (2026-12-06)

This addendum supersedes the earlier statements above that the GoTrue startup/lifecycle workflow was still pending. On commit `4eb2c77c610bc36c654c5b051c3e51a3ab0f080c`, the corrected disposable GoTrue workflow passed its complete job:
- [Supabase Auth GoTrue integration run 47629155715](https://github.com/afekaye/Recursive-earth-/actions/runs/47629155715): success. GoTrue initialized its disposable Auth schema using its normal startup migration path, reached healthy status, and passed the real password-login and refresh-token revocation lifecycle assertions.
- [Disposable PostgreSQL identity/session integration run 47629155667](https://github.com/afekaye/Recursive-earth-/actions/runs/47629155667): success.
- [Recursive Earth verification run 47629155684](https://github.com/afekaye/Recursive-earth-/actions/runs/47629155684): success, including production build, TypeScript validation, and persistence/authorization tests.
- [Independent Recursive Earth verification run 47629155703](https://github.com/afekaye/Recursive-earth-/actions/runs/47629155703): success.

The GoTrue workflow runs a disposable local GoTrue service and disposable PostgreSQL container in CI. This is materially stronger than an SDK mock: it verifies the service's password-login and local-scope sign-out/refresh-token behavior. It is not a migration or test against the live Recursive Earth Supabase project, and it does not validate every hosted-project configuration or future OAuth/SSO/magic-link/MFA provider.

The GoTrue workflow correction at `4eb2c77c610bc36c654c5b051c3e51a3ab0f080c` removed the separate manual migration invocation and lets GoTrue perform its own startup migration. It sets the disposable database search path before service startup and verifies the Auth tables after the service becomes healthy.

Current gates remain:
1. The cloud session table and five RPCs have passed disposable PostgreSQL integration but remain proposal-only and absent from live Supabase. Separate Owner authorization is required before any live migration.
2. The Supabase session adapter remains unwired. The local JSON session repository is single-instance only and is not safe as a shared multi-process store.
3. Production secret rollout/rotation and runtime verification remain outstanding.
4. OAuth, SSO, magic-link and MFA provider lifecycle compatibility remains unreviewed and must be designed before those providers are enabled.
5. The full live-schema inventory still needs authoritative applied-migration review for all domain constraints, indexes, grants, triggers and RLS details before general application-state repository design.

No live Supabase migration, deployment, PR merge, paid resource creation, canonical-root change, or `re_descendants` write occurred. General application-state repository work remains paused.


## Read-only schema recheck and nullable-domain-key findings (2026-12-06)

A fresh Supabase MCP metadata read after the GoTrue CI pass returned 40 tables across the requested `public` and `private` schemas: all 40 are in `public`, all have RLS enabled, and no table exists in `private`. This independently reconfirms that `private.recursive_earth_auth_sessions` has not been installed. The three applied migrations remain the December 5 Owner/auth, child-creation scope, and RECOIN transactional-sync migrations; no migration was applied during this recheck.

The verbose live table metadata adds several domain-level nullability findings that must be respected by any later mapper:
- `app_instances.parent_id` and `root_id` are nullable self-references. Root/parent semantics must be validated from instance type and registry context; null cannot be treated as a broken row automatically.
- `app_versions.app_id` is nullable even though version records are conceptually app-linked. A mapper must preserve and classify unattached/version-history records rather than inventing an app ID.
- `generation_lineage.parent_app_id` and `child_app_id` are nullable. The mapper must not assume every lineage row has both endpoints; lineage integrity checks must distinguish incomplete historical/proposal records from valid committed lineage.
- `experiments.app_id`, `reverse_engineering_operations.source_app_id`, `reverse_engineering_operations.analyst_app_id`, and `intelligence_sessions.app_id` are nullable. Domain ownership/provenance needs explicit rules before synchronization; do not infer it from a missing FK.
- `app_access.app_id` and `identity_id` are nullable, reinforcing the earlier requirement that authorization adapters reject incomplete scope and require active status plus unexpired grants.
- `app_owners` remains a non-null composite key `(app_id, identity_id)`; do not add or assume a synthetic `id` field.

These are read-only observations, not proposed schema alterations. No attempt was made to fill nulls, tighten constraints, alter RLS, change root records, or write to descendant data. The field-level schema inventory remains incomplete for all 40 tables' triggers, check constraints, unique indexes and policy expressions; that full inventory is still a gate before general application-state repository design.


## Live RLS, ACL, index and trigger inventory (read-only, 2026-12-06)

A direct catalog query of the live `public` schema returned:
- 40 RLS policies across 40 tables.
- 56 indexes.
- 141 table constraints.
- 0 user-defined triggers.
- The 40 policies are all authenticated-role policies. 39 are `ALL` policies using `is_recursive_earth_owner()` for both USING and WITH CHECK; `recursive_earth_root_registry` has a SELECT-only owner policy. `resource_loans` uses `is_recursive_network_loan_owner(allocation_id)`.
- The root registry ACL is SELECT-only for `authenticated`; it has no direct INSERT/UPDATE/DELETE grant. The other listed public tables have no direct CRUD privileges for `anon`, `authenticated`, or `service_role` in their relation ACLs. The ordinary `Dxtm` ACL letters present are non-CRUD privileges (DELETE/TRIGGER/TRUNCATE), not SELECT/INSERT/UPDATE/DELETE.
- The three owner/network helper functions are `SECURITY DEFINER`, owned by postgres, and set an empty search_path; their table references are schema-qualified. EXECUTE is granted to authenticated only, not anon or service_role. They resolve the active identity through `auth.uid()`, the app-owner relationship and active identity status. This is intentional RLS helper behavior and must not be confused with the proposed session RPC wrapper security mode.
- No custom triggers exist on these 40 public tables; no trigger-driven audit/sync behavior should be assumed by a future repository.

Important design implication: the current public domain schema is intentionally not a generic PostgREST CRUD API. Direct client table access is not a valid general application-state sync design. A future repository must use explicitly designed server-side RPCs or a trusted backend path, with its own narrow grants and tested authorization. The current session RPC adapter's service-role caller path needs a separate privilege/EXECUTE audit against the exact proposed migration before it can be considered deployable; the current live schema does not grant these owner helper functions to service_role.

Index/constraint notes: the 56 indexes include the expected primary keys and unique constraints, the composite `app_owners(app_id, identity_id)` key, unique `(app_id, version_number)` version key, unique generation parent/child pair, and a partial unique index enforcing one canonical root. The 141-constraint inventory includes FK delete actions; in particular, app parent/root references use SET NULL, while many dependent operational rows cascade on deletion. Any sync design must model these delete semantics and must not turn a cascade into a client-originated bulk-delete pathway.

This inventory is a catalog snapshot, not an assertion that every table's full business invariants have been reviewed. No SQL, grants, policies, triggers, indexes, constraints, or data were changed.


## RPC and runtime source audit follow-up (2026-12-06)

A focused comparison of the proposed SQL, TypeScript adapter and Express authentication/logout paths found the following:

- The five proposed RPCs use `SECURITY INVOKER`, an empty function search path, schema-qualified references and an explicit JWT `role = service_role` check. Default PUBLIC execution is revoked; only service_role receives EXECUTE. The identity lookup is column-scoped to `identities(id, external_auth_id, status)`. The private table grant is SELECT/INSERT/UPDATE only; DELETE is not granted. The SQL contract and TypeScript adapter argument names/types align for the five calls.
- Session issuance checks provider binding, active identity, expiry ordering and a lowercase 64-character SHA-256 fingerprint. Authorization checks the exact session/identity/provider/fingerprint, revocation state, expiry and current identity status. Revocation is append-preserving (sets `revoked_at`) and does not delete rows.
- The password-login flow verifies the Supabase-issued access token, closes the temporary upstream Auth session using local-scope sign-out, then resolves the canonical internal identity and issues a distinct Recursive Earth session. It fails closed if upstream sign-out or canonical identity checks fail. The new app session deliberately has no retained upstream Auth session ID because the temporary upstream session has already been revoked.
- The separate direct Supabase bearer-token fallback in `requireAuthInternal` is a legacy compatibility path. It verifies the external JWT and then calls `sessionPersistence.authorize` for a deterministic app-session ID, but it does not itself issue a matching persisted session. The local repository only adopts a missing record when `RECURSIVE_EARTH_ALLOW_LEGACY_SESSION_ADOPTION=true`; default behavior is deny. The proposed Supabase adapter has no legacy-adoption behavior, so this fallback will remain fail-closed for an unpersisted external JWT after any future adapter switch. Do not enable legacy adoption implicitly; decide whether to retire this fallback or provide a separately reviewed, bounded migration path before switching adapters.
- Application logout first revokes the exact Recursive Earth session. For records with an external Auth session ID it then requests local session-row revocation, but does not currently call GoTrue sign-out for that legacy upstream session, and the returned row count is not used to confirm the app-session revocation result. The app-session row is the decisive local access gate. Do not claim that logout globally revokes a pre-existing upstream Supabase JWT; the separate password-login flow already closes its temporary upstream session before app-session issuance.
- The SQL authorization function uses a normal statement snapshot and does not lock the session row. A request whose authorization statement has already observed an active row may proceed if a concurrent revoke commits immediately afterward; subsequent authorization statements observe the revocation and deny. This is ordinary in-flight request behavior, not instantaneous cancellation. Existing cross-connection tests are sequential and prove post-commit denial, not a deterministic simultaneous authorize/revoke race. Add a controlled concurrency test before claiming stronger race semantics.

No production code or SQL was changed during this follow-up. The proposed SQL remains unapplied, the Supabase adapter remains unwired, and the local JSON adapter remains single-instance only. The above are design/compatibility findings to resolve before any production adapter switch. General application-state repository work remains paused.


## Controlled concurrency repair and fresh verification (2026-12-06)

The local file-backed `SessionRepository` was upgraded from per-instance in-memory state to a serialized file-backed boundary:
- A shared exclusive lock directory serializes repository operations across Node processes sharing the same filesystem.
- Each read, authorization, issue, and revocation reloads the authoritative session file while holding the lock.
- Session mutations remain atomic via temporary-file write, fsync, and rename; the containing directory is fsynced where supported.
- Stale locks are reclaimed only when the recorded owner process is demonstrably absent and the lock is older than the recovery threshold. Lock timeout and integrity errors fail closed.
- This is cross-process protection on one shared filesystem. It is **not** a distributed lock for multiple hosts, containers with separate filesystems, or a horizontally scaled deployment.

The controlled test suite now includes:
- A stale repository instance attempting authorization after another instance has completed revocation.
- Competing repository instances issuing independent sessions without lost updates.
- Two independent Node processes started behind a barrier, concurrently revoking one session and issuing another; both updates must survive and the revoked session must remain unauthorized.

Verified current head `cf4fcfb8b38f0464c49d688e7a71bdddceced788`:
- Recursive Earth verification run #954 — passed existing hardening regression tests, TypeScript validation, focused server/registry validation, and production build.
- Recursive Earth verification run #521 — passed full configured persistence/authorization suite, canonical application/server TypeScript validation, server/test TypeScript validation, and production build. The suite reported 137 tests, 135 passed, 0 failed, 2 skipped; all three controlled concurrency tests passed, including the separate-Node-process test.
- Identity and session PostgreSQL integration run #53 — passed the disposable PostgreSQL schema/RPC privilege and independent-connection session lifecycle checks, including transaction rollback visibility.
- Supabase Auth GoTrue integration run #27 — passed actual disposable GoTrue password login, two independent sessions, local-scope sign-out, revoked refresh-token rejection, and preservation of the other session.

These are repository CI and disposable-service results. They do not verify the live Recursive Earth Supabase project, hosted production credentials, production deployment, multi-host file sharing, or live schema installation. The Supabase-backed application-session adapter remains unwired; the active runtime continues to use local file persistence.

## Provider capability review (read-only)

The current implemented sign-in paths are:
1. Local Recursive Earth owner-claim/login, with HMAC-signed Recursive Earth sessions.
2. Supabase password login as a credential-verification step. The server verifies the returned Auth JWT and identity, revokes the temporary upstream session with server-side local-scope Admin sign-out, and only then issues an independent Recursive Earth application session.
3. A legacy direct Supabase bearer-JWT fallback in `requireAuth`. It verifies the upstream JWT, resolves the canonical internal identity, and requires a matching persisted app-session authorization record. Keep legacy adoption disabled in production; this path does not establish that new OAuth/SSO/magic-link sessions are supported.

OAuth authorization-code exchange, SSO/SAML, magic-link/OTP, phone OTP, and MFA enrollment/challenge flows are not implemented as complete Recursive Earth sign-in paths in this boundary. Do not advertise or enable them through this repository until each has a documented provider exchange, verified identity mapping, upstream session termination/retention decision, app-session issuance, revocation, refresh/replay, outage, and recovery test. MFA support at the Supabase project level is not evidence that the Recursive Earth server implements MFA challenge enforcement.

The disposable GoTrue integration verifies the password flow and local-scope refresh-token revocation only. It does not test hosted Supabase project settings, OAuth providers, SSO, MFA assurance levels, magic links, or production Auth rate limits. Leaked Password Protection remains disabled in the live project and is a separate Owner-approved Auth configuration follow-up.

The direct bearer-JWT fallback is materially different from the password flow: it can bind an app session to the verified Supabase Auth `session_id`; logout revokes the Recursive Earth app-session records associated with that ID. It does not itself terminate the upstream Supabase refresh-token family. Do not claim global upstream logout for this legacy path. Retain this distinction until the fallback is retired or its upstream lifecycle is separately completed.

## Expanded live domain-schema review (read-only, 2026-12-06)

A fresh catalog inspection of project `nekhagvhliunivnqyeje` confirmed 40 public tables, all with RLS enabled and one policy each. Thirty-eight tables use the Owner-gated `ALL` policy; `recursive_earth_root_registry` is Owner-only `SELECT`; `resource_loans` uses the dedicated `is_recursive_network_loan_owner(allocation_id)` predicate. No policy was changed.

### Identity and authority domains
- `identities.external_auth_id` is unique; internal identity UUID remains distinct from Supabase Auth UUID. `identities.status` and `identity_type` are unconstrained text.
- `app_owners` uses composite primary key `(app_id, identity_id)`, not a synthetic `id`; its `identity_id` foreign key cascades on identity deletion. `ownership_level` is unconstrained text.
- `app_access` has a UUID primary key, but `app_id` and `identity_id` are nullable; `status` and `access_level` are unconstrained text; `expires_at` is nullable. Both app and identity foreign keys cascade on delete. Authorization must reject incomplete scope, inactive status, and expired grants in application/RPC logic.
- `app_owners.granted_by` and `app_access.granted_by` use SET NULL on identity deletion. Identity deletion also cascades to `identity_events`, so identity removal is not a safe substitute for suspension/deactivation. Use status changes and preserve audit/ownership history.

### App, lineage and version domains
- `app_instances.parent_id` and `root_id` use SET NULL on parent/root deletion; many child domain rows instead cascade when an app instance is deleted.
- `app_versions` has unique `(app_id, version_number)`, but `app_id` is nullable. `generation_lineage` has unique `(parent_app_id, child_app_id)`, but both endpoints are nullable. Future mapping must validate non-null complete lineage at the application boundary.
- The root registry uses unique `root_id`, role and canonical/historical consistency checks, and RESTRICT foreign keys for both root references and approving identity. The three root-registry records remain untouched.
- Cascading relationships span ownership/access, versions, lineage, experiments, reverse engineering, intelligence, tasks and other app domains. No deletion or cascade test against live app data is authorized in this review.

### Sector and specialist domains
- Capabilities are represented by `capabilities` and per-app `app_capabilities`; this is not a full governed-sector registry. Sector ownership, global policy scope, policy precedence, and descendant sector inheritance still require an explicit domain contract.
- Quantum experiment data resides in `experiments` and related evolution/learning tables. Typed reproducibility mapping (circuit, qubit count, shots, seed, source, hashes, provenance) remains required.
- Reverse engineering has `reverse_engineering_operations`; its source authorization, analyst clearance, reference attestation, and Owner approval are not encoded as a complete FK-backed authorization model.
- `intelligence_sessions`, `system_blueprints`, `intelligence_evaluations`, and `problem_components` are AI/work-session domains. They are distinct from authentication sessions and must not be merged into the auth-session repository.
- No dedicated live domain schema was established in this inventory for medical/hospital/pharma, OS interoperability, social connectivity, or a general sponsorship marketplace. These remain separate future domain designs, not fields to squeeze into existing generic JSON blobs.

### RECOIN/resource boundary
- `resource_requests`, `resource_allocations`, and `resource_loans` govern compute/storage/API resources. They have nonnegative amount checks and status checks; `resource_loans` also prevents lending to the same app.
- These tables are not a RECOIN wallet, monetary transaction ledger, balance journal, or payment settlement schema. No mapping from resource units to currency is approved. Monetary ledger work needs separate double-entry, idempotency, currency precision, reconciliation, dispute, and audit contracts.

### Referential integrity and performance observations
- The catalog contains 74 foreign-key constraints; 61 do not have a matching valid leading child-side index according to a catalog index check. This is a performance-review candidate list, not an instruction to add 61 indexes blindly. Prioritize using actual join, cascade, and filter workloads, table growth, and query plans; preserve existing unique/composite index coverage.
- Many domain status/type/role columns are text without CHECK constraints. The app and service layer must validate allowed values and transitions until a versioned schema-hardening proposal is reviewed.
- RLS enabled does not by itself prove correct authorization semantics. The current broad Owner-only policies are restrictive; the resource-loan policy has its own network-owner predicate and needs separate predicate review before any future delegated lending feature.
- The live security advisor still reports Leaked Password Protection disabled and four SECURITY DEFINER functions callable by `authenticated` (`create_child_app`, `is_recursive_earth_owner`, `is_recursive_network_loan_owner`, `is_recursive_network_owner`). These findings were inspected, not changed. The delegated-access expiry omission in `create_child_app` remains a separate live RPC hardening item.

### Activation blockers after this review
- File locking is safe only for processes sharing the same local filesystem. A horizontally scaled deployment requires a transactional shared database/Redis lock or the separately reviewed Supabase session adapter; do not treat a shared-volume deployment as automatically safe without filesystem lock semantics testing.
- Session backup/restore must coordinate the session file with signing-key state. The existing general application-state backup manager is not evidence that auth-session records are backed up/restored safely. Missing session state fails closed and requires reauthentication; restoring stale session hashes must not revive revoked credentials.
- Verify the lock implementation on the actual production OS/filesystem and test crash recovery, permissions, disk-full, read-only filesystem, and process termination while holding a lock.
- Review all provider paths and direct Supabase JWT fallback separately before selecting the production auth mode.
- Complete applied DDL, trigger, index, grant, and policy inventory for each domain before authorizing a general application-state repository.
- Keep PR #33 Draft. No live migration, deployment, merge, Supabase adapter activation, root-record modification, or `re_descendants` write is part of this review.


## Session repository recovery and filesystem hardening (2026-12-06)

A follow-on hardening change now:
- Rejects a session repository path that resolves to a symlink or non-regular file.
- Tightens an existing session file to owner-only mode (0600) before reading it; newly created session files already use 0600.
- Adds regression coverage for reclaiming a lock left by a dead process, reclaiming a stale lock directory created before owner metadata was written, permission tightening, and symlink rejection.

Commits:
- `961b48e6579230b8f2725ceb25b495b49902493a`: permission and symlink hardening.
- `3a8a76ff16996baf3c7f068a762437ce8bb5c790`: recovery tests.
- `2ea55f4b2ae5a87cb8e3f742426a13d9949558ab`: include recovery tests in the configured suite.

**Verification status:** these new tests have been added to the branch but no GitHub Actions run is currently associated with head `2ea55f4b2ae5a87cb8e3f742426a13d9949558ab`. The earlier passing CI evidence applies to `cf4fcfb8b38f0464c49d688e7a71bdddceced788), before these recovery changes. Therefore this follow-on change is **not yet verified** and must not be treated as production-ready. The GitHub integration did not expose a workflow-dispatch action; no successful execution is claimed.

Remaining filesystem failure tests include active-lock timeout, process termination during the critical section, write/rename failure, disk-full/read-only behavior, and supported production filesystem semantics. Cross-host locking remains unsupported. Backup/restore and signing-key rotation also remain separate mandatory gates.

## Backup, restore and signing-key recovery review (2026-12-06)

Read-only inspection of server/security.ts, server/backupManager.ts, SessionRepository tests and the key-rotation runbook confirms:
- Application-session HMAC tokens have a 12-hour lifetime. SESSION_SECRET signs new tokens; SESSION_SECRET_PREVIOUS is verification-only and supports one prior key during a controlled overlap.
- tests/sessionTokenSecurity.test.ts covers temporary previous-key verification, active-key-only signing, old-key rejection after retirement, and duplicate-key rejection. These tests are present but have not yet been re-run against the latest recovery-hardening branch head.
- The general application-state backup manager does not include the separate authentication-session repository. tests/backupManager.test.ts asserts that application-state restore leaves auth-session bytes unchanged and a revoked session remains revoked.
- A stale auth-session snapshot is dangerous: restoring it can erase revocation tombstones and re-authorize a still-valid token. The safe default after session-store loss/corruption is an empty repository and forced reauthentication, with key rotation to invalidate previously signed tokens.
- docs/SESSION_SIGNING_KEY_ROTATION.md now records the separation between application-state backups, auth-session persistence and signing-key material, plus explicit disaster-recovery acceptance gates. No production backup/restore drill is claimed.

### Remaining filesystem and recovery blockers

The current implementation still needs executed tests for active-lock timeout, termination during the critical section, write/rename failure, disk-full/read-only behavior, and filesystem semantics on the intended production host. Existing file permissions are tightened to 0600, but production directory ownership/permissions and operational access controls must also be verified. The local lock remains a single-host/shared-filesystem mechanism, not a multi-host persistence strategy.

Latest code head with the recovery tests is 2ea55f4b2ae5a87cb8e3f742426a13d9949558ab. Latest branch head is fcbe7488d384ec067b639ff9cb097fd488448af6 after documentation-only changes, followed by 4e3cd22b507d0000eda9bc9d4ced903ca465c192 for the backup/restore runbook and documentation-only PR reconciliation. No workflow run is associated with the recovery-code head in the connected Actions results. Do not treat the new recovery tests, key-rotation tests or recovery procedure as verified at the latest branch head.

Production activation remains blocked. No live Supabase migration, database change, deployment, merge, or general application-state synchronization was performed.

## Directory-fsync error handling review (2026-12-06)

The session repository no longer suppresses every directory-fsync error. It tolerates only explicit unsupported-operation codes (`EINVAL`, `ENOTSUP`, `EOPNOTSUPP`, `ENOSYS`). Genuine I/O errors and unknown failures mark the current repository instance blocked and fail the attempted operation. The post-rename path-based chmod was removed because the temporary file is already created with mode 0600; retaining it would reintroduce a path-replacement race.

Regression tests cover both an explicitly unsupported directory-fsync operation (file fsync remains required) and a directory-fsync `EIO` (operation fails and the repository instance becomes blocked). On code head `2160cfe26a8b288873d98d351602ae3fcc5b742f`, the primary verification workflow passed the 148-test suite (146 passed, 0 failed, 2 skipped), TypeScript validation and production build. Disposable PostgreSQL integration #72 and disposable GoTrue integration #46 also passed. The additional hardening regression workflow #973 was still running at the time of this update and must be checked before claiming all workflows are complete.

**Important durability limitation:** directory-fsync failure occurs after atomic rename. The new file may already be visible even though its crash durability is uncertain. Blocking the current `SessionRepository` instance does not create a durable, process-wide or cross-host quarantine marker, and cannot guarantee that a restart will not load the renamed file. Therefore this correction prevents silent success in the failing instance, but it is not a complete recovery protocol for ambiguous post-rename commits. Production use must remain gated until a persistent fail-closed recovery design (or transactional shared session store) and an operator recovery procedure are independently reviewed and tested.

The CI runner currently validates Linux/Ubuntu behavior only. The actual production OS/filesystem, directory ownership/permissions, unsupported-operation behavior, and multi-process/multi-host deployment topology remain to be confirmed. No live Supabase changes, migrations, deployment, merge, root-registry changes, or `re_descendants` writes were made.


## Runtime platform compatibility boundary (2026-12-06)

Repository inspection found no checked-in production deployment descriptor (no Netlify, Docker, Fly, Render, Vercel, or Railway configuration at the repository root). The package starts the Express server with `tsx server.ts`; the configured CI verification runs on Ubuntu. The actual production host, OS, filesystem and process topology are therefore not established by repository evidence.

The session repository deliberately requires `fs.constants.O_NOFOLLOW` and fails closed when the constant is unavailable. Current Node.js documentation explicitly lists the file-open constants available on Windows and excludes `O_NOFOLLOW`; therefore this file-backed session adapter is not a supported Windows runtime as currently implemented. Do not weaken the symlink protection to make Windows startup pass. A Windows-capable implementation needs a separately reviewed native handle/open strategy that provides equivalent no-follow and regular-file guarantees, followed by Windows CI and symlink/race tests.

Linux/Ubuntu CI currently validates the implementation on that runner only. Android/Termux, macOS, Windows, network filesystems and container-mounted volumes have not been tested as production targets. Before activation, record the intended deployment OS/filesystem and verify lock-directory atomicity, rename semantics, file and directory fsync behavior, permissions/ownership and process topology on that exact target.

The local file lock is only for cooperating processes sharing a filesystem with the expected atomic directory/rename semantics. It is not a multi-host/distributed lock. Until the platform is selected and these guarantees are validated, keep the local adapter as a development/single-host option and do not treat the identity/session boundary as production-ready.

## Durable session commit-recovery marker (2026-12-06)

The file-backed session repository now uses a persistent sibling marker, `.recovery-required`, as a fail-closed transaction boundary:

1. Under the existing exclusive lock, create the marker with exclusive creation and owner-only permissions.
2. Write and fsync the marker, then fsync its parent directory. If this directory synchronization is unsupported or fails, do not rename session data.
3. Write and fsync the replacement session file, then atomically rename it over the active file.
4. Fsync the parent directory to make the replacement durable.
5. Remove the marker and fsync the parent directory again.
6. Every repository operation checks for the marker while holding the lock. If present, startup and subsequent operations fail closed; no automatic rollback or stale session restore is attempted.

A pre-rename failure removes the marker only when marker removal and parent-directory synchronization both succeed. If cleanup durability is uncertain, the marker is retained and the repository is blocked. Any failure after rename retains the marker and blocks the current instance. If marker removal succeeds but its final directory fsync fails, the replacement file had already passed its own directory fsync; after restart, either a surviving marker blocks safely or a durable marker absence exposes the already-synchronized replacement.

**Operator recovery is intentionally manual.** Stop every process using the repository, preserve a byte-for-byte copy of the session file, marker, and signing-key configuration, inspect the active session file and transaction state, and choose the conservative recovery path: invalidate existing signed tokens by rotating the active HMAC signing key and require reauthentication. Remove the marker only after the operator has selected and documented that recovery decision, then fsync the containing directory. Do not restore an older session snapshot or infer that an interrupted issuance/revocation should be replayed. If the filesystem cannot fsync its directory, do not activate this file backend.

New regression coverage includes:
- A process killed during the marked write leaves a marker that blocks a new repository instance.
- Unsupported directory fsync prevents the session-data rename.
- Directory-fsync failure after rename leaves the marker and blocks restart.
- Marker-removal failure leaves the repository quarantined.
- File-write/fsync/rename failures before rename preserve the prior repository when marker cleanup is durably completed.

The local adapter remains Linux/Ubuntu-tested only. Its filesystem durability guarantees must still be validated on the intended production host and filesystem. This work does not enable multi-host locking, alter Supabase, deploy, merge PR #33, modify canonical roots, or write to `re_descendants`. The PR remains Draft and unmerged until the full CI suite for this exact head passes and the operator recovery procedure is reviewed.

A final conservative refinement treats any thrown atomic-rename call as an ambiguous commit boundary: once rename has been attempted, the marker is retained and restart remains quarantined even if an injected local test shows the old file bytes unchanged. This avoids assuming that an error from an underlying filesystem proves the rename did not take effect. The regression test now asserts unchanged prior bytes for the injected case while also asserting that the marker prevents automatic restart authorization. CI on executable code/test head `be5dcb97d12fc2d9e23e96851d4e3dc51c80ca9c` passed the main suite, regression workflow, disposable PostgreSQL integration and GoTrue integration. The subsequent PR head `56d0fdd0fc086d51389d40746c0a5e36a3f6c37d` changes documentation only; no executable code or tests changed after the verified code/test head.

## Recovery-marker fsync failure coverage and final verification (2026-12-06)

The final recovery-test addition injects failure of the marker file's own fsync, before any session-data rename. It verifies that the prior session bytes remain unchanged and that marker cleanup is accepted only after the parent directory can be synchronized.

At executable code/test head `0004c4b71c6f7902df9d005b6d423b2e5a8dbf14`, all four GitHub Actions workflows passed:
- Main verification #549: 151 tests, 149 passed, 0 failed, 2 intentionally skipped; both TypeScript validation jobs and production build passed.
- Additional hardening regression #982 passed.
- Disposable PostgreSQL identity/session integration #81 passed.
- Disposable GoTrue Auth refresh-token lifecycle #55 passed.

The final test set includes marker-file fsync failure, unsupported directory fsync before rename, post-rename directory-fsync failure, marker-removal failure, process termination after durable marker creation, and ambiguous atomic-rename failure. These results validate the tested code on the GitHub Ubuntu runner only; they do not establish support on an unselected production OS/filesystem or multi-host deployment.

PR #33 remains Draft and unmerged. No live Supabase migration, database change, deployment, general application-state synchronization, canonical-root modification, or `re_descendants` write occurred.
