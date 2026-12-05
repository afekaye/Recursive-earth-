# Recursive Earth durable application-state persistence — implementation plan

Status: general application-state adapter remains design-only. The separate RECOIN private-schema migration and RPCs have been applied to the live Supabase project; this document does not describe or authorize changes to that RECOIN schema.

Target branch: `integrate/competition-recoin-cloud-2026-12-05`

## Verified source findings

- `server/store.ts` constructs `RecursiveEarthStore` by loading a local JSON file and persists mutations through `persistToDisk()`.
- The local persistence path defaults to `.recursive-earth-state.json`, with a sibling `.last-good` file and local backup/quarantine directories.
- Startup migration logic mutates the loaded state and writes a pre-migration backup before writing the migrated state.
- The state object contains authentication-sensitive fields, including user `password_hash` values, Owner claim state, passkey metadata, revoked-session identifiers, and authorization policies. A raw JSON snapshot must therefore never be exposed to browser clients or copied into a generally readable table.
- `server/recoinSupabaseSync.ts` implements a distinct RECOIN snapshot contract, schema validation, and revision-aware commits through the server-side Supabase admin client. It is not a general application-state persistence adapter. The application adapter no longer uses the separate Edge Function bridge.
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

- The RECOIN adapter requires private runtime `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` values; Netlify currently has no application deployment and no runtime environment variables.
- `server/security.ts` now rejects production session signing when `SESSION_SECRET` is missing or shorter than 32 characters. A stable high-entropy value must be provisioned privately before deployment.
- The separate Edge Function bridge remains deployed but is not used by the current application adapter.
- The general application-state SQL in `docs/architecture/drafts/recursive-earth-app-state-supabase-draft.sql` remains a review draft, not a canonical migration, and has not been executed. No general application-state table or RPC has been installed.
- A standalone AES-256-GCM envelope primitive now exists in `server/appStateEnvelope.ts`, with random 96-bit nonces, authenticated key-ID metadata, canonical SHA-256 integrity checks, strict envelope parsing, and size bounds. It is not yet wired to the store or Supabase adapter. A fail-closed loader now requires `APP_STATE_ENCRYPTION_KEY_HEX` (exactly 32 bytes encoded as 64 hex characters) and `APP_STATE_ENCRYPTION_KEY_ID`; no production values have been provisioned. The serialization allowlist, identity exclusion, and key-rotation policy remain unresolved. Do not send plaintext state to the database draft.
- Netlify currently has no active deployment for this site.
- The application does not yet have a verified durable general-state adapter.
- The identity/session persistence boundary is unresolved; this must be solved before claiming seamless multi-device authentication.
- RECOIN's live private state and mutation journal remain empty; the RECOIN feature gate remains disabled and no snapshot has been seeded.
- No general application-state snapshot has been created or seeded.

## Explicit non-actions

This plan does not apply SQL, deploy code, change SSO, expose anonymous access, create paid branches/services, modify existing Supabase tables, modify `re_descendants`, alter protected roots, seed RECOIN, or enable cloud synchronization.


## Verification update — 2026-12-05

- Live Supabase verification confirms the separate RECOIN private schema, its two RLS-enabled tables, and restricted service-role-only RPC grants are installed. Both RECOIN tables currently contain zero rows.
- RECOIN adapter CI on commit `0efaa0aaeac0a1d48db6c37b042e8e92294dc709` passed all three workflows: Recursive Earth verification #689 and #256, and RECOIN economy validation #205.
- Production session-signing hardening was committed afterward as `20d642b08ac911ba0a2fa66de174034ad440c008`; its new CI workflows are pending/in progress at the time of this update.
- General app-state storage remains a separate future migration. It must use an explicit serialization allowlist and authenticated encryption; it must not copy credentials, passkeys, active sessions, or revocation secrets into a generic snapshot.
- No deployment, merge, general app-state SQL, data seed, RECOIN feature-gate change, or protected-root/descendant mutation was performed.


## Additional hardening progress — 2026-12-05

- Repaired the application-state SQL draft's malformed SHA-256 checks and removed duplicated fragments. Added contract tests for private-schema isolation, service-role-only grants, RLS, CAS/idempotency, bounded envelope storage, and duplicate-definition detection. The SQL remains draft-only and was not executed.
- Added the standalone AES-256-GCM envelope primitive and dedicated tests for round-trip encryption, nonce uniqueness, tamper/digest rejection, wrong-key rejection, malformed metadata, and payload bounds.
- Added a fail-closed private environment-key loader; missing, malformed, or weak-length key material and invalid key IDs are rejected. The secret itself has not been provisioned in Netlify or any deployment environment.
- Verification for the SQL-contract and encryption-helper commits: Recursive Earth verification #263 passed all four jobs (persistence/authorization tests, server/test TypeScript, production build, canonical TypeScript); verification #696 passed typecheck/build; RECOIN economy validation #212 passed.
- Latest helper commit: `3f107a4a2902715fe11fa1260b46192a4e92e69b`. These are helper-level tests only; they do not establish end-to-end cloud persistence or authorize activation.
- Remaining gates: define the exhaustive non-credential state serialization allowlist; decide how identity/session state is preserved separately; provision a stable private encryption key and key ID; integrate authenticated server-side repository operations; test shadow mode, recovery, CAS and multi-instance behavior.
