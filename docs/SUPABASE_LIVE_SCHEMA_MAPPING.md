# Recursive Earth — Live Supabase Schema Mapping

Audit date: 2026-12-05  
Project: `nekhagvhliunivnqyeje`  
Status: read-only mapping proposal; no database changes.

## Guiding decision

Do not apply the three `re_*` migrations wholesale to the live database. The current live schema already contains a substantial application/identity/governance model. Creating a second copy of every concept would increase fragmentation and make Owner supervision harder.

The preferred direction is a **shared-core, additive-domain model**:
1. Reuse existing canonical identity, app, lineage, version, capability, and event tables wherever their semantics match.
2. Add a small bridge/mapping layer only where the current local application contract genuinely has no equivalent.
3. Add new domain tables only for capabilities that do not exist in the live schema (for example sectors, wallet ledger, sponsorship, or social communities).
4. Keep the local offline-first store as a durable cache/queue until bidirectional sync, conflict resolution, and data ownership are formally specified.
5. Preserve the three root registry records and all current rows.

This is a design recommendation, not approval to execute DDL.

## Live schema contract observed

The relevant live tables and their key fields include:

| Live table | Observed contract | Likely role |
|---|---|---|
| `identities` | `id`, `external_auth_id`, `identity_type`, `display_name`, `status`, `metadata` | Canonical internal identity, linked to Supabase Auth UUID |
| `app_owners` | `app_id`, `identity_id`, `ownership_level`, `granted_by` | Ownership relationships |
| `app_access` | `app_id`, `identity_id`, `access_level`, `permissions`, `status`, `expires_at` | Per-identity app access |
| `app_instances` | `id`, `parent_id`, `root_id`, `name`, `generation`, `instance_type`, `purpose`, `status` | Canonical root/descendant app instances |
| `app_versions` | `app_id`, `version_number`, `generation`, `architecture`, `capabilities`, `behavior` | Versioned app architecture |
| `generation_lineage` | `parent_app_id`, `child_app_id`, `generation`, `creation_request_id`, `creation_method` | Descendant lineage |
| `reverse_engineering_operations` | `source_app_id`, `analyst_app_id`, `objective`, `discovered_structure`, `discovered_behavior`, `confidence`, `status` | Reverse-engineering operations |
| `experiments` | `app_id`, `experiment_type`, `hypothesis`, `configuration`, `observations`, `result`, `success` | Quantum/classical and other experiments |
| `intelligence_sessions` | `app_id`, `input_id`, `objective`, `analysis`, `status` | Intelligence/AFEKAYE sessions |
| `system_blueprints` | `session_id`, `blueprint_name`, `architecture`, `components`, `dependencies`, `version`, `status` | Architecture/system blueprints |
| `app_capabilities` | `app_id`, `capability_id`, `version`, `configuration`, `enabled` | App capability assignment |
| `ownership_rules` | `app_id`, `rule_name`, `rule_definition`, `enabled` | Ownership governance |
| `generation_rules` | `app_id`, `rule_name`, `rule_type`, `rule_definition`, `enabled` | Generation governance |
| `cooperation_permissions` | `granting_app_id`, `receiving_app_id`, `permitted_operations`, `status` | App-to-app cooperation |
| `identity_events` | `identity_id`, `app_id`, `event_type`, `details` | Identity events |
| `evolution_events` | `app_id`, `parent_app_id`, `generation`, `event_type`, `changes` | Evolution events |
| `descendant_creation_events` | `creator_app_id`, `descendant_app_id`, `generation`, `creation_reason`, `creation_specification`, `status` | Descendant creation events |
| `recursive_earth_root_registry` | `root_id`, `canonical_root_id`, `record_role`, `approved_by_identity_id`, `approval_reference`, `approved_at` | Canonical root and historical-root classification |

## Mapping of the current application sync contract

| Current `re_*` concept | Best existing live candidates | Mapping status |
|---|---|---|
| `re_profiles` | `identities` + `app_owners` + `app_access` | Partial. `identities.external_auth_id` is the Auth UUID mapping; email, clearance tier, and the complete local permission object have no directly observed columns. Do not map by email alone. |
| `re_sectors` | `capabilities`, `app_capabilities`, `system_blueprints` | No direct sector table. Capability assignment is not the same as sector governance. |
| `re_descendants` | `app_instances` + `generation_lineage` + `app_versions` + `app_owners` + `app_access` | Strong conceptual overlap, but one local row maps to several relational records. Preserve IDs and lineage explicitly. |
| `re_reverse_engineering_cases` | `reverse_engineering_operations` | Partial. Authorization scope/reference and Owner attestation need an explicit field/record contract. |
| `re_quantum_experiments` | `experiments` | Strong domain overlap. Quantum circuit, shots, qubit count, seed, Qiskit source, reproducibility hash, and result provenance need a defined JSON/column mapping. |
| `re_afekaye_sessions` | `intelligence_sessions` | Partial. Owner identity and sector focus are not direct fields in the live table. |
| `re_platform_policies` | `ownership_rules`, `generation_rules`, `cooperation_permissions`, `app_capabilities`, `app_resource_budgets` | Distributed policy model; no single global singleton equivalent. Needs policy scope/version and conflict precedence. |
| `re_audit_logs` | `identity_events`, `evolution_events`, `descendant_creation_events` | Partial. Domain events are not a complete immutable security audit trail. A unified append-only security event stream may still be needed. |

## Mapping of extension concepts

- Creation registry: compare `creation_requests`, `prototypes`, `derived_models`, `knowledge_objects`, and `system_blueprints`; do not duplicate without field-level proof.
- Game modules: no direct live game catalogue table was observed.
- WILL sessions: `intelligence_sessions` is a candidate, but owner/identity and safety-boundary fields need a contract.
- Social communities: no direct live community table was observed.
- Sponsorship records: no direct live sponsorship table was observed.
- OS profiles: `system_blueprints` is an architecture candidate, not a complete OS-profile equivalent.
- RECOIN ledger and wallets: `resource_allocations`, `resource_requests`, and `resource_loans` are resource-governance concepts, not a monetary ledger or wallet. Do not treat them as interchangeable.
- UCRE/value registry/atomic projects/digital twins: some overlap exists with `prototypes`, `derived_models`, `experiments`, and `system_blueprints`, but no exact equivalent was established.

## Canonical identity contract

The live schema already separates:
- Supabase Auth UUID: `identities.external_auth_id`
- Recursive Earth internal identity UUID: `identities.id`
- Ownership relation: `app_owners.identity_id`
- Delegated access relation: `app_access.identity_id`

Therefore, `auth.uid()` must be compared to `identities.external_auth_id`, never assumed equal to `identities.id`. The same distinction must be preserved in any local profile mapping. Email is an attribute, not the stable identity key.

## Migration decision gate

Before choosing a schema path:
1. Inspect every column, foreign key, unique constraint, index, trigger, RLS policy, grant, and existing row for each candidate live table.
2. Define stable ID mappings among local `EcosystemUser.id`, `identities.id`, `identities.external_auth_id`, `app_instances.id`, and the local descendant ID.
3. Define the source of truth and ownership rule for each field; specify which system wins on conflicts.
4. Prove that all existing app registry/root records and their descendants remain byte-for-byte or semantically unchanged.
5. Build a development-only adapter and test anonymous, Owner, Love, restricted, suspended, and service-role access.
6. Only then propose a small additive migration for genuinely missing capabilities.

No production schema change is authorized by this mapping document.


## Reconciliation against the original schema export and live schema (2026-12-05)

The recovered Library artifact `recursive-earth-schema.sql` is a PostgreSQL 17 dump created on 2026-12-02 at 05:51 UTC. Its SHA-256 is:

`3560a25703a04729f200d65d04a4554b9c08ee8e96171cb313e3ee6473b31cfe`

The export contains 39 `public` application tables and does **not** contain `recursive_earth_root_registry`. The live project currently contains 40 public tables; the root registry is present in live and must be treated as a later addition. The live migration ledger includes `recursive_earth_owner_auth_and_rpc_hardening_20261205` and `recursive_earth_child_creation_owner_scope_20261205`. Therefore, the December 2 SQL file is a valuable original schema snapshot, not the latest production schema and must not be replayed as a full restore/migration.

### Exact column corrections verified against live PostgreSQL

- `app_owners` has composite key `(app_id, identity_id)` and columns `ownership_level`, `granted_by`, `created_at`; it has **no `id` column**. Readiness probes must select its composite-key columns, not `id`.
- `app_access` has `id, app_id, identity_id, access_level, permissions, granted_by, status, created_at, expires_at`.
- `generation_lineage` has `id, parent_app_id, child_app_id, generation, creation_request_id, creation_method, similarity, differences, created_at`.
- `app_versions` has `id, app_id, version_number, generation, architecture, capabilities, behavior, created_at`.
- `experiments` has `id, app_id, proposal_id, experiment_type, hypothesis, configuration, observations, result, success, created_at, completed_at`.
- `reverse_engineering_operations` has `id, source_app_id, analyst_app_id, objective, discovered_structure, discovered_behavior, confidence, status, created_at, completed_at`.
- `intelligence_sessions` has `id, app_id, input_id, objective, analysis, status, created_at`.
- `recursive_earth_root_registry` has `id, root_id, canonical_root_id, record_role, reason, approved_by_identity_id, approval_reference, approved_at, created_at, metadata`.

The runtime readiness probe now validates actual required columns rather than assuming every table has a generic `id`. It includes both bridge relations as required schema objects. Until the bridge migration exists, readiness reports those exact missing relations rather than pretending the legacy `re_*` contract is present.

### Implemented typed adapter contract

The current TypeScript source now has `server/supabaseBridge.ts` and maps application projections into:
- `recursive_earth_sync_records` for versioned domain records (profile, sector, reverse-engineering case, quantum experiment, AFEKAYE session, global policy).
- `recursive_earth_sync_events` for append-only audit events.

The adapter:
- Resolves verified Supabase Auth UUID to the distinct internal `identities.id` through `identities.external_auth_id`; it rejects missing, malformed, or inactive identities.
- Preserves local record IDs as text bridge keys instead of coercing them to app-instance UUIDs.
- Uses schema version 1 and optimistic `record_version` compare-and-swap updates; concurrent updates fail as conflicts rather than silently overwriting each other.
- Inserts audit events only; it never upserts, updates, or deletes them.
- Does not write to or hydrate descendants, app instances, versions, lineage, or the root registry.
- Rejects unknown schema versions and malformed bridge rows.

### Production enablement remains deliberately gated

The adapter code is implemented, but `CLOUD_SYNC_ENABLED` remains false. The live project does not yet have the two bridge relations, and no development Supabase branch is available for a safe migration test. The proposed SQL remains a review artifact. No production DDL or data writes have been run.

After an isolated development schema exists, run contract tests for authenticated Owner identity resolution, inactive identities, duplicate delivery, stale revision conflicts, event append-only behavior, offline replay, and no descendant/root mutation. Only then apply the additive migration and separately authorize cloud-sync go-live.


### Live privilege boundary and RPC-only bridge access

A fresh read-only privilege query on 2026-12-05 confirms that `service_role` has no direct SELECT/INSERT/UPDATE privilege on the canonical application tables, including `identities`, `app_owners`, `app_access`, `app_instances`, `app_versions`, `generation_lineage`, and the domain tables. The authenticated role also has no direct SELECT on those core tables except the separately protected root registry. RLS is enabled on all 40 live public tables.

The adapter therefore does **not** attempt to query canonical tables directly using the service-role client. The proposed bridge migration adds two restricted SECURITY DEFINER RPCs with an empty search path and fully schema-qualified references:

- `resolve_recursive_earth_sync_identity(uuid)`: service_role-only EXECUTE; returns only the active internal identity UUID matching the verified Auth UUID in `identities.external_auth_id`. The live column has a unique index.
- `recursive_earth_sync_schema_status()`: service_role-only EXECUTE; returns only readiness and missing table/column names for the known contract. It returns no row data.

No direct table grants are proposed for canonical core tables. The only direct service_role grants in the proposed migration are on the two new bridge tables: SELECT/INSERT/UPDATE on sync records, and SELECT/INSERT on append-only sync events. PUBLIC, anon and authenticated are explicitly revoked from those bridge tables and RPCs. Audit events have no UPDATE/DELETE grants or functions.

This design preserves the live RPC-only privilege model instead of broadening access. The TypeScript adapter now uses the two RPCs; production writes remain disabled until the migration is tested in an isolated development database and a separate Owner go-live approval is recorded.
