# Identity/session PostgreSQL integration validation

Status: disposable PostgreSQL integration, independent-connection durability, and transaction rollback checks passed on the current PR head; Supabase Auth provider integration remains pending.

## Scope

The GitHub Actions job `Identity and session PostgreSQL integration` provisions an ephemeral PostgreSQL 17 service for the duration of one CI run. It creates only disposable fixture roles, an `auth.jwt()` test shim, and a minimal `public.identities` fixture. It then applies the two proposal SQL files and executes the SQL assertions.

The workflow does not connect to the Recursive Earth Supabase project, use production credentials, create a Supabase branch, or modify any live database.

## Verified in PostgreSQL integration run #7

- Private session table creation and RLS activation.
- No private-schema usage or session-table SELECT for `anon` and `authenticated`.
- Service-role SELECT/INSERT/UPDATE and no DELETE privilege.
- No RPC EXECUTE for `anon`, `authenticated`, or PostgreSQL `PUBLIC`; service-role EXECUTE for all five RPCs.
- Verified Auth UUID resolves to the active internal identity UUID.
- Supabase-origin session issue and authorization.
- Rejection of an incorrect token fingerprint.
- Exact session revocation and subsequent authorization denial.
- Revocation of session records linked to one verified Auth session.
- Expired-session rejection.
- Rejection of inactive identities and mismatched Auth-user/identity bindings.
- Session issued through connection A is visible and authorizable through independent connection B.
- Session revocation through independent connection C is enforced when checked through independent connection D.

Run: https://github.com/afekaye/Recursive-earth-/actions/runs/47622400446

## Additional current-head checks

The current branch also runs a deliberate session-issue transaction rollback followed by an authorization check from a separate connection. The rollback test passes: the uncommitted session is not visible or authorizable after rollback. The session signing-key rotation test passes for temporary previous-key verification, active-key-only signing, previous-key retirement, and duplicate-key rejection. Provider outage/recovery tests verify fail-closed behavior and recovery on a later successful RPC response.

The key rotation procedure is documented in [SESSION_SIGNING_KEY_ROTATION.md](SESSION_SIGNING_KEY_ROTATION.md). The 12-hour overlap is an operational minimum measured from the last instance that signs with the old key; add rollout/clock-skew allowance.

## Limits and next gates

This is a real PostgreSQL execution of the proposed SQL, but the local `auth.jwt()` function is a test shim. It does not reproduce Supabase Auth, PostgREST JWT verification, the hosted Auth API, refresh-token rotation, or actual provider sign-out behavior.

The existing application tests separately verify that the Auth adapter requests local-scope sign-out and fails closed on provider errors. A disposable Supabase Auth environment is still required to validate actual password-login, sign-out, refresh-token rejection, and outage/recovery behavior end-to-end.

Runtime boundary: `server.ts` continues to instantiate `LocalSessionPersistence`. `SupabaseSessionRepository` remains intentionally unconnected until the live schema has been separately approved and the hosted Supabase Auth lifecycle is verified. The PostgreSQL CI result does not authorize production adapter activation.

No live migration, deployment, merge, identity/session production adapter activation, or general application-state repository work is authorized by this validation.
