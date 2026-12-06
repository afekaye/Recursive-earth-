# Recursive Earth — Domain Schema Review and Identity/Session Boundary

**Status:** Domain inventory extended; isolated identity/session persistence module and unit tests added. The module is not yet wired into RecursiveEarthStore or authentication routes. No app-state repository wiring, live SQL, cloud writes, merge, deployment or feature-gate activation is included.

## Domain-by-domain review (2026-12-06)

| Domain | Existing contract | Decision / remaining gate |
|---|---|---|
| sectors | App State Projection V2 | Restricted descriptive catalogue only. Access is forced to owner_only; user allowlists and governance notes are omitted. |
| policies | App State Projection V2 | Descriptive release-channel metadata only. Authority-bearing switches and policy IDs are omitted. |
| desktop_preferences | Dedicated V1 validator | Conditional approval. Dynamic keys must resolve through a separately authenticated opaque identity mapping before hydration. |
| connection_channels | Dedicated V1 validator | Metadata-only. Connector credentials, active permissions and route state are excluded; hydrated channels are blocked and isolated. |
| hardware_profiles | Dedicated V1 validator | Descriptive metadata only. Hardware is forced disconnected and Owner approval required. |
| reverse_engineering_cases | No approved nested projection | Excluded: identity and clearance provenance require separate authorization checks. |
| quantum_experiments | No approved nested projection | Excluded pending nested gate/result validation and simulation/hardware separation. |
| anti_re_policy | No approved monotonic projection | Excluded until restrictive merge semantics are proven. |
| security_incidents, actor_isolations, ip_exceptions | No safe projection | Excluded due to PII, network identifiers and security authority. |
| ecosystem_configs, sandbox_simulations | No approved nested projection | Excluded pending resource bounds and safe execution-state constraints. |
| balance_reports | No approved projection | Excluded; RECOIN award fields belong to the transactional RECOIN adapter. |
| ecosystem_checkpoints | No approved projection | Excluded because nested snapshots contain DescendantApp records. |
| game_modules, game_sessions | No approved projection | Excluded pending identity/lineage references and contained-execution invariants. |
| os_profiles | No approved projection | Excluded pending capability non-escalation and Owner approval provenance. |
| social_communities, social_messages | No approved projection | Excluded due to member rosters, personal data, content and external-bridge authority. |
| launch_governance, sponsorship_records | No approved projection | Excluded pending monotonic state transitions, consent and publication controls. |
| creation_overrides, ucre_records, atomic_projects, digital_twins | No approved projection | Excluded pending lineage, identity, physical-safety and simulation-only constraints. |
| RECOIN wallets, ledger, loans, rewards and competition payouts | Dedicated transactional adapter | Never part of generic app-state snapshots. Preserve idempotency, CAS, complete ledger history and server-side authorization. |
| Descendants, roots and lineage | Dedicated protected persistence | Never included in generic app-state synchronization. |

The three dedicated V1 validators are isolated validation components, not a unified or activated repository. Their current safe projection contracts do not authorize synchronization by themselves.

## Identity/session persistence module added

Added server/identitySessionRepository.ts and tests/identitySessionRepository.test.ts.

The module provides a separate versioned authentication persistence document containing:
- Owner email and claim status.
- Stable local user ID, normalized email and scrypt password hash.
- Issued authentication session ID, bound user ID, issue/expiry timestamps and revocation timestamp.

It does not store application sectors, descendants, RECOIN state, preferences, audit history, connector credentials, passkeys or application payloads. It uses the existing two-file durable commit journal, validates exact record shapes, rejects duplicate/orphaned records and fails closed on corrupt identity data. Its one-time migration constructor can seed the separate file from a verified legacy local identity source.

The adapter is a local persistent-single-host implementation. It is not suitable as a production shared store on ephemeral or multi-instance hosting.

## Required integration gates — not yet complete

1. Wire the repository into RecursiveEarthStore; remove credential hashes, Owner claim state and session revocation data from application-state serialization while preserving read compatibility for one-time migration.
2. Make Owner claim, user creation and password changes persist identity records first and fail closed if that write fails.
3. Persist each locally issued session before returning its token; require active, user-bound, unexpired and non-revoked session state on every local-token request; persist logout/revocation before returning success.
4. Keep Supabase Auth sessions managed by Supabase. Do not mirror or mutate auth.sessions; map verified Supabase Auth UUIDs to local opaque IDs explicitly.
5. Resolve the legacy stateless-token transition. Existing tokens have no server-side active-session row, so strict enforcement requires reauthentication unless a bounded compatibility window is separately designed and tested.
6. Provide a durable shared production adapter before deployment. The local journaled file adapter is not sufficient for ephemeral/multi-instance runtime.
7. Add process-restart, multi-process, write-failure, crash-recovery, concurrent-login, logout, revocation, account-suspension and identity-mapping tests.
8. Only after those gates pass, design the general application-state repository. Keep domain allowlists independently gated.

## Non-actions

No live Supabase migration or data mutation, no identity/account edits, no root/descendant changes, no RECOIN seed or feature-gate activation, no PR merge and no deployment.
