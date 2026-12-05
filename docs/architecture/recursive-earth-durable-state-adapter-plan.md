# Recursive Earth durable application-state persistence — implementation plan

Status: design-only; no production database changes, deployments, data seeding, or feature-gate changes have been made.

Target branch: `integrate/competition-recoin-cloud-2026-12-05`

## Verified source findings

- `server/store.ts` constructs `RecursiveEarthStore` by loading a local JSON file and persists mutations through `persistToDisk()`.
- The local persistence path defaults to `.recursive-earth-state.json`, with a sibling `.last-good` file and local backup/quarantine directories.
- Startup migration logic mutates the loaded state and writes a pre-migration backup before writing the migrated state.
- The state object contains authentication-sensitive fields, including user `password_hash` values, Owner claim state, passkey metadata, revoked-session identifiers, and authorization policies. A raw JSON snapshot must therefore never be exposed to browser clients or copied into a generally readable table.
- `server/recoinSupabaseSync.ts` already implements a distinct RECOIN snapshot contract, schema validation, bridge authentication, and revision-aware commits. It is not a general application-state persistence adapter.
- The current RECOIN cloud feature gate is `RECURSIVE_EARTH_RECOIN_CLOUD_SYNC`; RECOIN snapshot storage must remain separate from general application-state storage.

## Required architecture

1. Preserve local atomic persistence and its recovery path as a safety/fallback mechanism until cloud persistence has passed all acceptance tests.
2. Introduce a separate application-state repository interface. Do not route RECOIN mutations through a second, overlapping full-state write path.
3. Keep storage tables in the unexposed `recursive_earth_private` schema, but publish narrowly permissioned `SECURITY INVOKER` RPC entry points in `public` for the server's Supabase client. Revoke execution from `PUBLIC`, `anon`, and `authenticated`; grant only to `service_role`. This avoids requiring the private schema to be exposed through PostgREST.
4. Use a dedicated, non-exposed Supabase schema and a single-row-per-installation snapshot record with:
   - stable installation identifier;
   - monotonically increasing revision;
   - schema version;
   - encrypted payload (AES-256-GCM envelope with versioned key identifier and nonce/tag/ciphertext);
   - SHA-256 digest of the stored envelope;
   - mutation UUID for idempotency;
   - actor/audit metadata and timestamps.
5. Permit database access only to the server's service role through a narrowly scoped server adapter/RPC. No `anon` or `authenticated` table grants, no browser-side service key, and no public Data API exposure. Keep RLS enabled as defense in depth where supported by the private-schema design.
5. Keep encryption keys and bridge credentials in server-side secret storage only. Missing keys, malformed envelopes, digest mismatch, or failed authorization must fail closed without replacing local state.
6. Separate identity/session credentials from ordinary ecosystem state. Never assume that copying `password_hash`, passkey metadata, active sessions, or revocation data into a generic JSON snapshot is an acceptable cross-device authentication strategy. Define a dedicated identity migration/adapter before moving those fields. Preserve current authentication until that work is independently tested.
7. Use compare-and-swap revision checks, unique mutation IDs, bounded payload size, schema validation, and immutable audit events. A stale writer must receive a conflict and must not overwrite a newer snapshot.
8. Preserve Owner authority on hydration: remote data cannot downgrade the Original Owner, widen permissions, enable external sharing/commercialization, enable hardware connectors, or alter protected root/lineage records without an independently authorized Owner action.
9. Do not automatically seed production from an empty or newly initialized local store. Initial import requires a verified backup, source snapshot digest, row/count reconciliation, explicit Owner approval, and a reversible pre-import backup.
10. Do not modify `re_descendants` or any of the three protected root records.

## Rollout stages

- **A — adapter contract and threat model:** define serialization allowlist, encryption envelope, identity exclusion boundary, error states, and tests.
- **B — additive migration draft:** create only new private-schema objects and service-role-only RPCs; do not apply to the live project until separately approved.
- **C — server adapter:** implement read/commit with authenticated server context, encryption/decryption, digest checks, CAS, and idempotency.
- **D — shadow mode:** compare local and remote digests/revisions without changing the authoritative source or enabling writes.
- **E — controlled bootstrap:** verify the existing local backup and state inventory; Owner authorizes a single initial commit.
- **F — multi-instance verification:** test restart persistence, concurrent writers, duplicate mutation replay, stale revision rejection, malformed ciphertext, unavailable secrets, rollback/recovery, and permission invariants.
- **G — activation:** only after all acceptance tests pass, enable the relevant feature gate and monitor health.

## Acceptance tests (must pass before activation)

- No browser bundle, API response, log, or Git history contains service-role keys, bridge secrets, encryption keys, password hashes, or passkey secrets.
- Anonymous and ordinary authenticated database roles cannot read or mutate the private snapshot tables or execute privileged RPCs.
- Service-side reads return only authenticated, integrity-verified, decrypted state.
- A commit with the current revision succeeds once; replaying its mutation ID is idempotent; a stale revision is rejected.
- Concurrent commits cannot silently overwrite each other.
- Corrupt or undecryptable remote state never replaces the last known-good local state.
- Restarting a second application instance reads the same committed revision.
- Owner role, Owner authority, permission boundaries, RECOIN ledger totals, descendants, and protected root records reconcile exactly.
- Offline writes remain queued until server-side authorization and conflict checks succeed.
- All existing backup/restore and corruption-quarantine tests remain green.

## Current blockers

- The bridge secret is not configured in Supabase Edge Function secrets or Netlify environment variables.
- Source inspection found that `server/security.ts` generates an ephemeral HMAC signing key when `SESSION_SECRET` is absent. This makes existing signed sessions invalid after a server restart. Production must configure a stable, high-entropy `SESSION_SECRET` in the server secret store; do not copy a session secret into the repository or browser.
- The current direct Supabase admin client reads only `SUPABASE_SERVICE_ROLE_KEY`; the Edge Function bridge separately accepts `SUPABASE_SECRET_KEY` or `SUPABASE_SERVICE_ROLE_KEY`. This environment-name mismatch must be resolved deliberately in the server adapter, without logging or exposing either key.
- The SQL file in `docs/architecture/drafts/recursive-earth-app-state-supabase-draft.sql` is a review draft, not a Supabase CLI migration and has not been executed. The repository checkout/CLI is not available in this workflow to generate the canonical migration file or run PostgreSQL integration tests.
- No encryption/decryption adapter has been implemented yet; the database draft stores only an encrypted-envelope contract. Do not send plaintext state to it.
- Netlify currently has no active deployment for this site.
- The application does not yet have a verified durable general-state adapter.
- The identity/session persistence boundary is unresolved; this must be solved before claiming seamless multi-device authentication.
- No production snapshot has been seeded, and cloud synchronization remains disabled.

## Explicit non-actions

This plan does not apply SQL, deploy code, change SSO, expose anonymous access, create paid branches/services, modify existing Supabase tables, modify `re_descendants`, alter protected roots, seed RECOIN, or enable cloud synchronization.
