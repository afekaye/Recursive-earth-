# RECOIN Supabase Synchronization — Draft Rollout

Status: migration installed in the existing live Supabase project; application sync is not activated, no cloud snapshot is seeded, and no application deployment has occurred.

## What is added

- `supabase/migrations/20261205200000_recursive_earth_recoin_transactional_sync.sql`
  - Creates a private `recursive_earth_private` schema.
  - Adds one global RECOIN state snapshot and an append-only idempotency journal.
  - Exposes two service-role-only RPCs: `read_recursive_earth_recoin_snapshot` and `commit_recursive_earth_recoin_snapshot`.
  - Uses PostgreSQL row locking and revision compare-and-swap so two devices cannot silently overwrite each other's financial state.
  - Rejects duplicate idempotency keys with different payloads, non-Owner bootstrap attempts, malformed snapshots, and payloads larger than 8 MiB.
  - Gives no direct table access to browser roles and changes no existing core, identity, root, descendant, or legacy tables.

- `server/recoinSupabaseSync.ts`
  - Validates the complete RECOIN snapshot before reads/writes.
  - Uses only the restricted Supabase RPCs; no browser Supabase key or direct table access is introduced.

- `server/store.ts`
  - Exports and hydrates RECOIN state without replacing unrelated application state.
  - Persists the cloud revision locally and restores the previous RECOIN snapshot if local durable persistence fails.

- `server.ts`
  - Routes wallet transfers, Loved Ones consent/verification/revocation, loans, repayments, Owner approvals, RECOIN policy changes, LOVE/ULVEES reviews, login rewards, value registry updates, NEGATIVE challenge/sandbox rewards, BALANCE rewards, and positive descendant rewards through one serialized cloud transaction coordinator.
  - Reads refresh from the authoritative cloud snapshot.
  - A stale revision returns a conflict and refreshes the local cache instead of applying a second spend.
  - Initial cloud seeding is a separate Owner-only action and requires explicit confirmation.

- `src/lib/api.ts`
  - Adds UUID idempotency keys to mutating API requests.

- `src/components/OwnerAuthorityView.tsx`
  - Adds an Owner status panel and an explicit one-time initialization control. It never seeds automatically.

## Snapshot contents

The version-1 snapshot contains RECOIN policy, wallets, the complete ledger, opening-balance initialization metadata, Loved Ones relationships, loans, LOVE contributions, Universal Value Registry entries with their UCRE references, ULVEES exchanges, NEGATIVE challenges, reinvestments, and login-reward deduplication state.

## Enablement sequence

1. Review the draft migration and code.
2. Test the migration against a disposable Supabase development project/branch.
3. Apply the migration only after separate approval for the target database.
4. Set `RECURSIVE_EARTH_RECOIN_CLOUD_SYNC=true` only after the migration exists and the app deployment is approved.
5. The Original Owner reviews the local wallet/ledger/relationship/loan counts, then explicitly initializes the empty cloud snapshot from the preserved local state.
6. Verify a two-device transfer/loan race, duplicate request replay, stale-revision conflict, restart hydration, and RLS/service-role isolation before declaring production sync live.

The feature gate is off by default. If it is off, existing local behavior remains unchanged. If enabled before the migration is installed, synchronized financial mutations fail closed. If enabled after the migration but before Owner initialization, reads remain available and financial mutations are blocked until the Owner seed is completed.

## Remaining validation and limits

- CI applies the migration to an ephemeral PostgreSQL 17 service, exercises Owner-only bootstrap, revision compare-and-swap, idempotent replay, stale-write rejection and role/RLS grants, then runs the TypeScript and application test/build suites. This is not a live Supabase project test.
- No Supabase development branch was created. Creating one can incur additional compute charges and needs separate cost approval.
- The first version stores a bounded JSON snapshot (8 MiB maximum). For long-term high-volume ledger growth, move ledger history to normalized append-only event rows with paginated hydration before approaching that cap.
- Offline RECOIN financial mutations remain blocked; they are not queued for later replay. This is intentional until an offline reservation/escrow protocol can guarantee no double-spend.

## Explicitly unchanged

The migration is now installed in the existing live Supabase project. The private sync-state and mutation-journal tables currently contain zero rows, so no cloud snapshot has been seeded and no live balance or ledger record has changed. No application deployment or PR merge has occurred. The migration does not modify `identities`, `app_owners`, `app_access`, `app_instances`, `app_versions`, `generation_lineage`, `recursive_earth_root_registry`, `re_descendants`, or any of the three preserved root records.

## Live infrastructure verification — 2026-12-05

- Existing Supabase project `nekhagvhliunivnqyeje` is `ACTIVE_HEALTHY` (PostgreSQL 17.12, `eu-west-2`).
- The RECOIN migration is present in the live migration history. Both private tables exist with RLS enabled. The live state table has 0 rows and the mutation journal has 0 rows; cloud revision is therefore uninitialized.
- Both public RPCs exist as `SECURITY INVOKER`. Execution is granted to `service_role` and `postgres`, and denied to `anon` and `authenticated`. The private schema and tables are inaccessible to browser roles; `service_role` has the required schema/table privileges.
- Edge Function `recoin-private-bridge` is active at version 2 with JWT verification enabled. It verifies a Supabase user JWT and checks `public.is_recursive_earth_owner()`, which resolves ownership against the preserved canonical app root. The function then uses the service role for the restricted RPC calls.
- **Server adapter path:** `server/recoinSupabaseSync.ts` now uses only the server-side Supabase admin client and the restricted RPCs. The deployed Edge Function bridge is not used by the application adapter. The application server must receive `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` through its private runtime secret store; neither may enter browser bundles or logs.
- Netlify site `recursive-earth-app` currently has no deployments and no site environment variables. Visitor SSO/password restrictions have been removed, but this only changes visitor access controls; it does not create or publish an application deployment.
- The repository's durable-state plan remains design-only. General app state is file-backed, `SESSION_SECRET` has an ephemeral development fallback, and production requires a stable server-side session secret. A durable shared-state adapter, encryption/decryption, and identity/session persistence boundary are not implemented.
- Cloud sync remains feature-gated OFF; no cloud snapshot has been initialized. Initial seeding must remain an explicit Owner-confirmed operation after verifying the exact local source counts and backup digest.
- No production deployment, merge, cloud seed, wallet/ledger mutation, paid Supabase branch, or modification to `re_descendants` or the three protected root records occurred during this verification.


### Production session-signing hardening — 2026-12-05
- `server/security.ts` now rejects production session signing when `SESSION_SECRET` is missing or shorter than 32 characters. A random in-memory fallback remains development-only.
- This is fail-closed: production authentication will not silently issue restart-unstable sessions. Configure a stable high-entropy value in the hosting provider's private secret store before deployment.
- CI is running for this change; production deployment remains blocked until durable shared application-state storage and the private runtime secrets are configured.
