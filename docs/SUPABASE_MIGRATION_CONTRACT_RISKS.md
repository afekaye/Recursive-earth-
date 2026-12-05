# Recursive Earth — Supabase Migration Contract Risks

Audit date: 2026-12-04  
Repository: `afekaye/Recursive-earth-`  
Branch: `audit/supabase-application-reconciliation`  
Status: analysis only; no database changes made.

## Confirmed contract defects in the unapplied `re_*` SQL design

These are findings in repository SQL/code. The corresponding `re_*` tables are absent from the live database, so these are not claims that the defects are currently active in production.

### 1. Owner identity cannot be reliably resolved by the current sync payload

- `001_recursive_earth_rls.sql` defines `re_profiles.id` as a generated/local UUID and a separate nullable `auth_user_id`.
- Its `re_is_owner()` function checks `auth_user_id = auth.uid()` and `role = 'owner'`.
- `server/supabaseSync.ts::syncProfileToSupabase` upserts `id`, email, display name, role, clearance, permissions, and timestamps, but does not send `auth_user_id`.
- `EcosystemUser` in `src/types/recursiveEarth.ts` has no Supabase Auth user ID field.

Therefore the current source contract does not populate the column on which the proposed RLS Owner identity check depends. A profile can sync while the RLS owner helper still fails to recognise the Owner. The fix requires an explicit, trusted mapping from the verified Supabase Auth identity to the local ecosystem profile; do not infer it from email alone.

### 2. UCRE/RECOIN read policies compare unlike identity fields

`003_recursive_earth_ucre_recoin_atomic.sql` checks `re_profiles.id = auth.uid()` in policies for UCRE records, value registry, atomic projects, digital twins, and wallets. The schema separately defines `re_profiles.auth_user_id` as the Supabase Auth identity field, while `id` is independently generated. The policy comparisons are inconsistent with the profile identity model and need to be corrected to a verified auth-user mapping before the migration is used.

### 3. The proposed Owner helper itself needs hardening

`001_recursive_earth_rls.sql` defines `re_is_owner()` as `SECURITY DEFINER` but does not pin `search_path`. It also does not require the profile to be active. The live database's `is_recursive_earth_owner()` has an empty search path but also omits the identity active-status predicate. The live function is used by many Owner-only RLS policies, so any correction must be tested against all dependent policies and the actual Owner sign-in path.

### 4. The extension migration depends on the live Owner helper

`002_recursive_earth_extensions.sql` uses `public.is_recursive_earth_owner()`, which is present in the live database. It does not use the new `re_is_owner()` helper from migration 001. This creates a cross-schema dependency that must be intentional and documented if both schema families are retained.

### 5. The current sync API does not cover all migration fields

The sync payload and database schema must be reconciled field by field before applying migrations. At minimum, profile/Auth identity linkage is missing as described above. A migration should not be considered ready merely because all required table names exist.

## Required correction before any migration

1. Define the canonical identity contract: Supabase Auth UUID, local ecosystem profile UUID, and app-registry identity UUID must have explicit, stable relationships.
2. Add the verified Auth UUID to the server-side profile model and sync payload only after it is obtained from a validated Supabase session/JWT—not from client-supplied arbitrary data.
3. Update Owner and self-access policies to use the canonical Auth mapping and active/suspended status rules.
4. Pin `search_path` on every `SECURITY DEFINER` function and schema-qualify referenced objects.
5. Review function EXECUTE grants together with all RLS policies that invoke those functions.
6. Align UCRE/RECOIN policies with the same identity mapping; verify wallet ownership and recipient IDs.
7. Run tests as anonymous, authenticated Owner, authenticated Love, suspended identity, and service role in an isolated development database.
8. Only then prepare a non-destructive production migration with backup, preflight assertions, postflight assertions, and rollback strategy.


## Repairs now committed to the isolated audit branch

The following code/migration-source corrections have been committed on `audit/supabase-application-reconciliation`; none has been applied to the live database:

- Supabase fallback login now checks that the returned Auth user's normalized email matches the requested account and passes only the server-verified Auth UUID into profile synchronization.
- The Supabase password-fallback login path persists the verified Auth UUID into `re_profiles.auth_user_id` when that table is available. Per-request bearer authorization deliberately does not perform profile writes.
- `re_is_owner()` now uses an empty search path, schema-qualified references, and is executable by authenticated/service roles rather than PUBLIC/anon.
- Owner-helper policies in migrations 001/002 are scoped to `authenticated`, matching the function's EXECUTE grants and avoiding anonymous policy-evaluation errors.
- UCRE/RECOIN policy corrections are repeatable: only their migration-owned named policies are dropped and recreated with the corrected Auth-ID predicates.
- UCRE and wallet read policies now resolve the Auth UUID through `re_profiles.auth_user_id`, not by comparing it to the independent local profile UUID.
- Extension policies now use the same `re_is_owner()` helper rather than a second live-schema Owner helper.
- Game, community, OS-profile, WILL-session, and RECOIN-ledger read policies now require a mapped eligible application profile; WILL and RECOIN self-access is resolved through the local profile UUID rather than assuming it equals the Supabase Auth UUID.
- Supabase readiness now distinguishes missing tables from other verification errors and reports both categories.
- Startup no longer invokes the write/read-back/delete connectivity probe or an anonymous write probe. RLS checking is read-only; anonymous write denial is explicitly reported as untested.
- The explicit Owner connectivity probe now attempts exact-ID cleanup after a failed read-back and does not report success when cleanup fails.

These are source-level corrections, not proof of runtime correctness. The branch still requires TypeScript/build tests and isolated Supabase integration tests. The live project remains unchanged.

## Non-negotiable preservation

Do not alter the existing `app_instances`, `identities`, `app_owners`, `app_access`, or root registry records during identity reconciliation. Preserve the canonical root and both historical duplicate records. Do not modify `re_descendants` without explicit approval.
