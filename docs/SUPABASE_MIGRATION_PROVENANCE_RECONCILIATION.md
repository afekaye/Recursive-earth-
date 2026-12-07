# Recursive Earth — Supabase Migration Provenance and Live Schema Reconciliation

**Cycle:** 89  
**Repository baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Supabase project:** Recursive app / nekhagvhliunivnqyeje  
**Status:** Read-only inventory only. No SQL, migrations, schema, rows, grants or RLS policies changed.

## 1. Live project status

- Project status: ACTIVE_HEALTHY.
- PostgreSQL: 17.12.0.000 (engine 17).
- Live migration history contains seven entries:

| Live version | Recorded migration name |
|---|---|
| 20261205091402 | recursive_earth_owner_auth_and_rpc_hardening_20261205 |
| 20261205091437 | recursive_earth_child_creation_owner_scope_20261205 |
| 20261205200740 | recursive_earth_recoin_transactional_sync_20261205 |
| 20261206130613 | fix_child_app_delegated_access_expiry |
| 20261206130935 | index_child_creation_authorization_and_audit_fks |
| 20261206131037 | modernize_child_app_jwt_role_claim |
| 20261206131355 | complete_child_creation_foreign_key_indexes |

Read-only table inventory shows recursive_earth_private.recoin_sync_state and recursive_earth_private.recoin_sync_mutations exist, both with RLS enabled and zero rows. This does not establish cloud sync is enabled or that data was seeded.

## 2. Repository migration-source reconciliation

### Main branch
A recursive tree inventory of main at b26e12c1ec15377759ac540bac60be9c15c77473 found no files under supabase/migrations/ and no other migration SQL path.

### Related branches inspected
The following current branch heads were inspected recursively; none contained migration SQL:
- audit/supabase-application-reconciliation — 15cc0f126a25ef1a1cf4a7ccfdd653b7d4582753
- fix/provider-fail-closed-and-supabase-rpc-diagnostics — f985eb9999a0fe1b57b234d062d1e02e984617e5
- repair/supabase-canonical-schema-probe-2026-12-05 — d95f859b43cfcb358f29c392ff2c7b7fc889473b
- repair/supabase-field-mapping-adapter-2026-12-05 — 09b65a8a919a2d9518275c3935085784e16942b6
- repair/supabase-live-schema-bridge-proposal-2026-12-05 — 62f2a5eafbf9a4c89caa64b91a4bdc29072008f3
- repair/supabase-live-schema-readiness-2026-12-05 — 6af2824ab799bbe73fb8bce009b4d91083f0b4bd

PR #1 changes documentation and application files but no migration SQL. Draft PR #32 contains one migration file:
supabase/migrations/20261205200000_recursive_earth_recoin_transactional_sync.sql
(blob ffbf96ea45eab80e67892b29b950507c3d8e5e30 on branch integrate/competition-recoin-cloud-2026-12-05).

The live migration history records the same migration name with version 20261205200740, not the source file's 20261205200000. This is a version mismatch; the draft file is not proof of the exact SQL applied to production. PR #32 remains Draft and cloud sync remains gated off.

## 3. RE-104 — Six applied migration sources are missing; one migration source has a version mismatch

### Root cause and evidence
The live migration history lists seven applied versions. Current main has no migration directory. Six related Supabase repair/audit branches also have no migration SQL. The only matching migration name found is in draft PR #32, but its timestamp prefix differs from the live recorded version.

### Impact
The exact SQL, review history, checksums and reproducible provenance for the live schema cannot be reconstructed from the current main branch or the inspected related branches. Future migrations may be based on incorrect assumptions, duplicate existing changes, or fail to reproduce the live schema. Migration history cannot be safely repaired by guessing SQL from the current schema.

### Solution
1. Preserve the live schema and migration history unchanged.
2. Obtain exact historical migration source files from the original authoring workspace/CI artifacts or Supabase migration deployment artifacts.
3. Compare exact SQL and checksums against the live schema, catalog objects and migration metadata.
4. For the RECOIN migration, resolve the 20261205200000 vs 20261205200740 discrepancy from authoritative deployment evidence; do not rename/reapply by assumption.
5. If exact source cannot be recovered, create clearly labelled reconstruction files in a separate recovery branch, with source provenance, object-by-object comparison, explicit non-equivalence warning and Owner approval. Do not pretend reconstructed SQL is the original applied migration.
6. Reconcile future migration baseline using a reviewed, documented procedure only after the Owner approves it.

### Alternative
Maintain an immutable schema snapshot and object-level provenance report as the recovery baseline while leaving missing migration source unresolved. This is safer than fabricating historical migration files but does not restore full migration reproducibility.

### Dependencies/security/data implications
Access to original authoring/CI artifacts, deployment records, exact migration SQL, schema diff tooling, independent DBA review and Owner approval. No DDL, data writes, grants, RLS changes, root-registry updates or protected descendant access is authorized by this plan.

### Verification
- Every live migration version maps to exact original SQL bytes and a verified checksum, or is explicitly labelled unrecovered/reconstructed.
- Object-by-object schema diff confirms all relevant tables, columns, constraints, indexes, triggers, functions, grants and RLS policies.
- RECOIN migration SQL matches the live private tables/functions/grants exactly before any future rollout.
- Reconstructed migrations are not marked original.
- No production schema/data change occurs during provenance reconciliation.

**Approval:** any migration-history repair, baseline change, DDL, grants, RLS or migration application requires separate explicit Owner approval. No changes made.  
**Exact next action:** recover the six missing source files and authoritative timestamp evidence for the RECOIN migration; if unavailable, prepare a labelled reconstruction report without applying it.

## 4. Preservation and current cloud-sync posture

- The private RECOIN state/mutation tables are present but empty in the read-only inventory.
- No cloud snapshot or transaction was seeded.
- Feature gate remains off; no cloud sync activation is inferred from table presence.
- Protected canonical roots, historical duplicates and descendant records remain untouched.
- No SQL, migration, DDL, row, grant, RLS, deployment, service-role credential or project setting was changed.

## 5. Cycle acceptance

The seven live migration records were reconciled against main, six related branches, PR #1 and draft PR #32. The source-provenance gap and version mismatch are documented with a credible recovery plan and exact next action.

**Next cycle:** Cycle 90 — inspect the draft RECOIN migration and live private-schema contract side-by-side (read-only) to determine what can be safely inferred, what remains unverified, and what tests are missing; do not apply or repair migrations.
