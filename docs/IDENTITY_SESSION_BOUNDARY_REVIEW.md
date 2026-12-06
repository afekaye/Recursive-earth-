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

## Separate persistence boundary

- `IdentityRepository`: resolves a verified external Auth UUID to the canonical internal identity; it does not substitute one UUID for the other.
- `SessionRepository`: persists individual app sessions independently of `RecursiveEarthStore`; stores SHA-256 token fingerprints, canonical identity, provider, expiry and revocation; never stores raw bearer tokens.
- General application-state repository: deliberately not started. It must not own credentials, identity mappings, login sessions, or revocation state.

## Additive cloud schema proposal

`IDENTITY_SESSION_PERSISTENCE.proposed.sql` defines a private `recursive_earth_auth_sessions` table. It is proposal-only. No SQL was executed. The table is distinct from `afekaye_session_projection` and `intelligence_sessions`, and grants no access to `anon` or `authenticated`. Supabase-backed records bind both the verified Auth user UUID and stable Auth `session_id`, allowing logout to revoke all access-token generations for that Auth session; local sessions have neither external identifier.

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
