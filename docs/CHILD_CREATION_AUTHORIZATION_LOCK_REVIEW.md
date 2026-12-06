# Child-creation authorization lock review

Date: 2026-12-06

## Finding

The live `public.create_child_app(uuid,text,text,text,jsonb)` function locks the parent `app_instances` row with `FOR UPDATE`, but its Owner and delegated-access authorization checks previously used unlocked `EXISTS` subqueries over `app_owners` / `app_access` joined to `identities`.

A concurrent grant revocation, Owner-grant deletion, or identity deactivation can therefore race with authorization unless the qualifying authorization and identity rows are locked as part of the creation transaction.

## Required correction

Within the non-service-role branch, replace the unlocked authorization predicates with explicit row-locking checks:

- Owner path: select the qualifying `app_owners` row joined to its active `identities` row using `FOR SHARE OF o, i`; capture `FOUND`.
- Delegated path, only when the Owner path did not authorize: select the qualifying `app_access` row joined to its active `identities` row using `FOR SHARE OF a, i`; preserve the existing active status, access-level / JSON permission, and non-expired grant conditions.
- Reject if neither path authorizes. Preserve the existing service-role bypass, parent lock, canonical-root checks, autonomy limits, inserts, and function grants.

The lock is held until the caller's transaction commits or rolls back. A concurrent UPDATE or DELETE of a locked grant/identity row must wait; if revocation commits first, the subsequent authorization statement must observe the revoked/inactive state and deny creation.

This is a proposed correction, not yet applied to the hosted database.

## New isolated PostgreSQL lock-contract CI

Added:
- `tests/sql/child-creation-lock-bootstrap.sql`
- `tests/sql/child-creation-lock-concurrency.sh`
- `.github/workflows/child-creation-lock-contract.yml`

The fixture verifies:
1. Revocation-first denies delegated creation without a partial insert.
2. Creation-first holds the delegated grant and identity locks until commit; revocation waits.
3. Identity deactivation waits for a creation transaction holding the identity lock.
4. Owner-grant deletion waits for a creation transaction holding the Owner grant lock.

The fixture uses an isolated test schema and disposable PostgreSQL service. It does not connect to or write to the Recursive Earth hosted project.

## Verification status and limitations

The files have been committed to the existing Draft PR #33 branch. The CI workflow has not yet reported a run for the new head, so the concurrency contract is **pending**, not passed.

The test fixture exercises the exact row-locking pattern and transaction ordering, but it is not yet an end-to-end execution of the complete live `create_child_app` function. Before applying a migration, the complete function replacement must be reviewed and tested against the full disposable schema, including parent-lock ordering, service-role behavior, generation/child limits, and all five writes.

No live Supabase migration, data change, child creation, deployment, merge, canonical-root change, or `re_descendants` write was performed.
