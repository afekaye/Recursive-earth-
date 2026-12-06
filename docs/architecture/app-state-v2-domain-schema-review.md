# Application-state v2 domain schema and privacy review

Status: **reviewed inventory; serializer implementation remains blocked pending domain-specific, privacy-minimized schemas.**
Target: `integrate/competition-recoin-cloud-2026-12-05`
Reviewed source: `src/types/recursiveEarth.ts`, `server/store.ts`, and `server/appStateProjection.ts`.

This document is a safety gate, not permission to serialize these records. The current v1 serializer validates JSON shape and rejects many sensitive key names, but it does not validate each domain's nested TypeScript schema. It also rejects several legitimate stable-reference fields because their current names overlap with identity fields. Neither problem may be solved by broadly weakening the forbidden-key expression.

## Findings from current TypeScript interfaces

| Domain | Current type / shape | Sensitive or authority-bearing fields requiring a projection decision | v2 gate |
|---|---|---|---|
| `sectors` | `EcosystemSector[]` | `allowed_user_ids`, access policy, governance notes | Block until stable-reference and restrictive-merge schema exists |
| `reverse_engineering_cases` | `ReverseEngineeringCase[]` | `created_by`, `created_by_name`, authorization reference, Owner verification | Block pending identity-reference and authorization provenance rules |
| `quantum_experiments` | `QuantumExperimentRecord[]` | `created_by`, hardware verification, simulation result and gate structures | Block pending nested gate/result schema and hardware non-escalation checks |
| `hardware_profiles` | `QuantumHardwareProfile[]` | Provider/backend configuration and status | Block pending provider metadata allowlist and forced-disabled hydration |
| `connection_channels` | `ConnectionGovernanceChannel[]` | Connector/auth mechanism, endpoints, allowed user/sector/descendant IDs, read/write flags, status, Owner approval | Block; must never hydrate external access or credentials |
| `desktop_preferences` | `Record<user-key, DesktopUserPreferences>` | Dynamic per-user object keys | Block pending opaque identity-reference key validation and preference schema |
| `anti_re_policy` | `AntiReverseEngineeringPolicy` | Security controls and thresholds | Block pending monotonic restrictive-merge rules |
| `security_incidents` | `SecurityIncidentRecord[]` | Actor ID/email, source IP, endpoint and details | Block; require sanitized incident projection, no raw network identifiers |
| `actor_isolations` | `Record<actor-key, ActorIsolationState>` | Dynamic actor key, actor email, isolation decision | Block pending opaque-key mapping and monotonic isolation merge |
| `ip_exceptions` | `IpResearchException[]` | User ID/email, grantor, target descendant, exception scope and expiry | Block; requires independently authenticated Owner approval and privacy minimization |
| `ecosystem_configs` | `Record<positive|negative, EcosystemFaceConfig>` | CPU/memory/storage quotas, autonomous and destructive sandbox flags | Block pending bounded numeric and safe-production policy checks |
| `sandbox_simulations` | `SandboxSimulationRun[]` | `created_by`, findings and recovery steps | Block pending bounded result schema and no-runtime-handle rule |
| `balance_reports` | `BalanceComparisonReport[]` | `created_by`, recommendation, optional RECOIN award | Block; RECOIN value/award data belongs to its dedicated adapter |
| `ecosystem_checkpoints` | `EcosystemCheckpoint[]` | `created_by`, nested descendant snapshots | Block; nested descendants are explicitly outside this rollout |
| `game_modules` | `GameSectorModule[]` | Creator ID/name, lineage, access policy, sector ID, rules manifest | Block pending creator-reference mapping and strict contained-only checks |
| `os_profiles` | `OsInteroperabilityProfile[]` | Creator ID, capabilities, approval and authorization status | Block pending capability non-escalation and approval provenance |
| `social_communities` | `SocialCommunity[]` | Member IDs, creator ID, external bridge flag and visibility | Block; member roster and external bridge are not generic snapshot content |
| `launch_governance` | `LaunchGovernanceState` | Declaring actor and launch/sunset transitions | Block pending monotonic governance state machine |
| `sponsorship_records` | `SponsorshipRecord[]` | Creator ID, sponsor name and outbound status | Block pending consent, publication and external-action restrictions |
| `creation_overrides` | Record keyed by creation ID | Dynamic keys and lifecycle override authority | Block pending key and lifecycle validation |
| `ucre_records` | `UcreCreationDna[]` | Creator ID/name, parent and lineage references, permission summary | Block pending identity and lineage-reference schema |
| `atomic_projects` | `AtomicCreationProject[]` | Creator ID, validation status, materials and machine instructions | Block pending physical-safety and Owner-validation invariants |
| `digital_twins` | `DigitalTwinRecord[]` | Telemetry and hardware-related claims | Block pending strict simulation-only and sensor-connection constraints |

## Required v2 implementation rules

1. Every included domain must have a dedicated validator for its root shape, nested object shapes, required keys, optional keys, enums, numeric ranges, string bounds, array bounds and cross-field invariants.
2. Unknown nested keys are rejected. A generic recursive JSON validator is not a substitute for a schema.
3. Identity references are not identity authority. If a domain needs a stable user reference, its schema must explicitly name that field, require the opaque stable-ID format, and resolve it through the separately authenticated identity plane. Never serialize email, display name, credential, role, clearance, permission grants, session IDs or passkey data.
4. Dynamic map keys must be validated as opaque IDs. Arbitrary keys cannot be presumed safe.
5. Policy and capability domains require restrictive merge functions. A remote value cannot widen access, lower isolation, enable external bridges, enable hardware, approve exceptions, publish content, or trigger release/deployment.
6. RECOIN/economy domains, descendant lineage, social message bodies, live sessions, identity/session state and audit authority remain outside this generic projection.
7. Schema v2 must use a new schema version and explicit migration tests. v1 payloads are not silently reinterpreted.
8. Until each domain's validator and negative tests exist, that domain remains excluded. Do not weaken the global sensitive-field checks to make current records pass.
9. The serializer and hydration adapter remain disabled until real-state fixture tests prove safe inclusion, lossless handling of allowed fields, and rejection of forbidden fields.
10. No SQL migration, database write, seed, merge, deployment, or feature-gate activation is part of this review.

## Current implementation blockers

- Existing types expose identity, privacy, and authority fields in many proposed domains.
- Some records contain PII that cannot be made safe by merely permitting stable user IDs.
- `ecosystem_checkpoints` nests `DescendantApp[]`, which is explicitly excluded.
- `balance_reports` may contain RECOIN award values, which belong to the dedicated economy adapter.
- `policies` is excluded by the current projection although the architecture decision allows a future restricted governance projection. That projection must be a separate restrictive representation, not the raw `PlatformPolicies` object.
- The current v1 projection therefore must not be treated as a complete production-ready serializer.

## Acceptance gate

For each domain, add a versioned schema, positive fixture, malformed nested-object fixture, unknown-key fixture, sensitive-field fixture, and authority-escalation fixture. Add a representative sanitized fixture derived from the actual state shape. Run the complete project test, typecheck, lint and production-build workflows. Keep PR #32 draft and all cloud synchronization gates OFF until every included domain passes.
