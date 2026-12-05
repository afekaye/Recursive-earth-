# Supabase Performance Review — Recursive Earth

Project: `nekhagvhliunivnqyeje`  
Status: read-only; no index changes applied.

## Advisor findings

The Supabase database advisor reported:
- 61 unindexed foreign-key warnings.
- 2 unused-index warnings.

A separate read-only inspection of all public foreign-key constraints using a strict leading-column coverage check independently confirmed the same result: **61 of 74 foreign keys lack a valid, ready, non-partial index whose leading key columns cover the FK columns**. This confirms the advisor count at the current schema snapshot.

## Observed scale at review time

- `app_instances`: 3 estimated rows.
- `recursive_earth_root_registry`: 3 estimated rows.
- `app_owners`: 3 estimated rows.
- `identities`: 1 estimated row.
- Most other candidate tables were estimated at zero rows; affected table sizes were generally 16–64 kB.

These are very small tables today. Creating dozens of indexes now could add write overhead and storage without a measurable query benefit. However, FK indexes also reduce parent-row delete/update checks and should be staged before high-volume descendant creation or network activity. Prioritize only measured and near-term high-growth paths.

## Candidate priority for workload-based review

1. `app_instances.parent_id` and `app_instances.root_id` — descendant traversal and root scoping.
2. `generation_lineage.child_app_id` and `generation_lineage.creation_request_id` — lineage traversal and creation audit.
3. `app_owners.identity_id` and `app_access.identity_id` — identity-to-app authorization checks.
4. `app_access.app_id` and `app_owners.app_id` — per-app ownership/access lookup.
5. `resource_allocations.network_root_id`, `resource_loans.allocation_id`, and resource request/loan references — network resource operations.
6. `reverse_engineering_operations.source_app_id` and `analyst_app_id`; `experiments.app_id`; `intelligence_sessions.app_id` — domain-specific history lookup.

This is a review queue, not an instruction to index every listed column. Existing unique and composite indexes, query plans, cardinality, and workload must be checked first.

## Unused indexes

Do not drop the two advisor-reported unused indexes based only on their current statistics. Confirm:
- the observation window covers a representative production workload;
- no infrequent Owner, backup, restore, or maintenance path depends on them;
- no foreign-key or uniqueness requirement depends on them;
- query plans and read latency remain acceptable after a staged change.

## Recommended safe process

1. Capture exact index definitions and advisor details.
2. Compare each FK's ordered columns with valid, ready, non-partial indexes and identify existing composite coverage.
3. Inspect `pg_stat_user_tables`, `pg_stat_user_indexes`, table sizes, and representative `EXPLAIN (ANALYZE, BUFFERS)` plans in a development clone.
4. Add only indexes justified by measured access paths or expected near-term scale.
5. Use `CREATE INDEX CONCURRENTLY` in a separately managed migration where supported; do not run it inside a transaction.
6. Recheck advisor output and query plans after each small batch.

No indexes were created or dropped in the connected production project.
