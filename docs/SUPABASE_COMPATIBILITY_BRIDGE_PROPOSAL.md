# Recursive Earth — Supabase Compatibility Bridge Proposal

**Date:** 2026-12-05  
**Project:** `nekhagvhliunivnqyeje`  
**Status:** implementation proposal only — not applied to Supabase and not enabled in production.

## Decision

The live database and the current application sync contract are different schemas. The live database has 40 public tables, all with RLS enabled, and none of the seven `re_*` tables expected by `server/supabaseSync.ts`. The existing schema is not a drop-in replacement for those tables.

Do not create seven duplicate `re_*` tables and do not point the current adapter at similarly named tables. The existing canonical model must remain authoritative for identities, ownership, app instances, versions, and lineage.

The least-fragmenting compatibility path is:

1. Resolve local users to `identities.id` through the verified Supabase Auth UUID in `identities.external_auth_id`. Never equate local user IDs, Auth UUIDs, and internal identity UUIDs.
2. Continue using existing canonical tables for app instances, ownership, access, versions, lineage, experiments, reverse-engineering operations, and intelligence sessions only where the field mapping is lossless and semantics match.
3. Add one narrowly scoped JSONB bridge for application-owned records with no lossless live equivalent: sector catalogue/governance, local policy projection, user permission projection, and domain-specific payloads not represented by the canonical tables.
4. Add a separate append-only event bridge for local audit events. Existing identity/evolution/descendant events are not a complete replacement for the app's security audit contract.
5. Keep descendant writes/hydration excluded. The canonical descendant and root registries remain authoritative and untouched.
6. Keep local offline-first storage as the source of truth for queued changes until an explicit Owner-approved sync rollout and conflict-resolution test.

## Verified live mapping

| Local contract | Existing live model | Compatibility treatment |
|---|---|---|
| Profile identity | `identities`, `app_owners`, `app_access` | Resolve by `external_auth_id`; keep local clearance/permission projection in bridge; do not map by email |
| Sectors | `capabilities`, `app_capabilities`, `system_blueprints` | Not equivalent to sector governance; bridge projection required |
| Descendants | `app_instances`, `generation_lineage`, `app_versions`, ownership/access tables | Canonical model only; no adapter writes or hydration until a separately approved lossless mapping |
| Reverse engineering | `reverse_engineering_operations` | Partial; authorization attestation and full report need bridge fields or a reviewed composite mapping |
| Quantum experiments | `experiments` | Store experiment linkage in canonical table only after a tested field mapping; preserve circuit, seed, shots, Qiskit source and reproducibility evidence in bridge payload |
| AFEKAYE sessions | `intelligence_sessions` | Partial; bridge preserves sector focus, voice/collective metadata and structured analysis |
| Platform policies | `ownership_rules`, `generation_rules`, `cooperation_permissions`, `app_capabilities`, budgets | Distributed policy model; preserve local global-policy projection in bridge until precedence/versioning is designed |
| Audit logs | `identity_events`, `evolution_events`, `descendant_creation_events` | Not equivalent to immutable security audit; use append-only event bridge |

## Proposed bridge contract

### `recursive_earth_sync_records`

Composite key: `(record_type, record_id)`. A JSONB object preserves the local domain payload without pretending that it is a canonical app-instance row. `identity_id` is an optional foreign key to the internal identity, not the Supabase Auth UUID.

Allowed record types:
- `profile_projection`
- `sector`
- `reverse_engineering_case`
- `quantum_experiment_projection`
- `afekaye_session_projection`
- `platform_policy_projection`

The bridge must not accept descendant records. Descendants remain explicitly excluded.

### `recursive_earth_sync_events`

Append-only event envelope with an internal actor identity FK, actor email as event-time display metadata, event/severity/resource/outcome fields, JSONB details, and event timestamp. No update/delete grants are proposed.

## Proposed SQL

The companion file `SUPABASE_COMPATIBILITY_BRIDGE.proposed.sql` is a review artifact, not a migration to run automatically. It creates only the two bridge tables, enables RLS, and grants least-privilege access. It does not alter existing tables, functions, root records, descendants, identities, app ownership, or existing policies.

Before applying it, verify the current `public.is_recursive_earth_owner()` definition and run Supabase advisors. Apply only after the Owner approves the exact SQL and backup state.

## Required adapter behavior before cloud sync can be enabled

- A readiness probe checks the two bridge relations and the required canonical tables/columns; it must not report missing `re_*` relations as the live contract.
- All writes use a server-only service-role client. No service-role key enters browser code.
- The server resolves and validates the internal identity using the verified Auth UUID and checks active Owner authority before global policy/sector writes.
- Each record uses an explicit serializer/deserializer with schema versioning. Unknown versions fail closed; no blind casts from database rows to TypeScript interfaces.
- Use optimistic concurrency with `record_version` and `source_updated_at`. A stale write is rejected and queued for reconciliation; last-write-wins is not acceptable for Owner policies, identity permissions, or audit events.
- Audit events are inserted, never upserted or deleted.
- Hydration is staged and validated before it can replace any local state. It must never hydrate canonical descendants or root-registry data into a parallel store.
- Local offline queue remains active if the bridge is unavailable. Cloud sync must not silently claim success.
- Test Owner, Steward, Love, Restricted, suspended, anonymous, and service-role paths against the actual RLS/grants before enabling any domain.

## Enablement gates

| Capability | Status | Why |
|---|---|---|
| Local/offline application operation | Keep enabled | Does not depend on the missing cloud tables |
| Live Supabase connectivity/read-only diagnostics | Can be enabled | Existing project is reachable; probes must use real live table names |
| Identity lookup by verified Auth UUID | Can be enabled after adapter tests | Canonical mapping exists; never infer by email |
| Domain cloud writes/hydration | Disabled pending bridge + adapter + RLS tests | Current seven-table contract is absent |
| Descendant cloud sync | Disabled | Explicit preservation boundary |
| Quantum hardware connectors | Disabled unless separately Owner-authorized | Hardware capability is a separate safety/permission gate |
| External sharing/commercialization | Disabled by policy until authorized | Not a database compatibility setting |

## Rollout sequence

1. Review and approve the proposed SQL; retain a fresh backup.
2. Apply the additive bridge migration in a development Supabase branch first.
3. Implement the typed adapter and contract tests against that branch.
4. Verify RLS, grants, owner identity resolution, conflict handling, idempotency, offline replay and audit immutability.
5. Run a read-only production compatibility check.
6. Only after a separate explicit Owner go-live approval, apply the migration to production and enable the approved domains one at a time.

**No production database change, data write, migration, sync enablement, or deployment was performed while preparing this proposal.**
