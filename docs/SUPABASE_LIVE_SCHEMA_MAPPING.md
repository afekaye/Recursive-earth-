# Recursive Earth — Live Supabase Schema Mapping

Audit date: 2026-12-04  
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
