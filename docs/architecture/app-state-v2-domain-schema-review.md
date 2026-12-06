# Recursive Earth — Domain Schema Review and Identity/Session Boundary

**Status:** Domain inventory extended. The isolated identity/session repository is integrated into the local store and local-token authentication paths. Integration tests are authored. Production shared persistence is deliberately not enabled. General application-state repository construction remains blocked pending the production identity adapter and final verification.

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

## Identity/session persistence — integrated local boundary

Added and integrated:
- `server/identitySessionRepository.ts`
- `tests/identitySessionRepository.test.ts`
- `tests/identitySessionStoreIntegration.test.ts`

The repository is stored separately at `<application-state-file>.identity.json`, with its own last-good mirror and commit journal. It stores Owner claim state, local account IDs, normalized emails, scrypt password hashes, verified Supabase Auth UUID mappings, and issued session records. Password hashes, Owner claim authority and revoked-session state are scrubbed from ordinary application-state writes; compatibility-shaped fields remain null/false/empty for legacy readers.

Integration now:
1. Migrates existing local credentials once into the separate repository before scrubbing the in-memory application state.
2. Reads local credentials from the identity repository for Owner and Love/Steward authentication.
3. Persists Owner claim and password credentials in the identity repository before reporting success.
4. Persists local sessions before issuing local signed tokens; every local signed token must map to an active, unexpired, non-revoked session bound to the token's user ID.
5. Persists logout revocation; password rotation atomically changes the credential and revokes that identity's existing sessions; suspension revokes sessions before applying the role change.
6. Keeps Supabase Auth as the authority for Supabase JWT sessions. Verified Supabase Auth UUIDs are explicitly linked to the local identity record; the local repository does not copy Supabase access or refresh tokens.
7. Rejects malformed, duplicate, orphaned and corrupt identity/session records and refuses to recreate identities from legacy application state when the separate identity file is corrupt.

**Legacy token transition:** pre-boundary local stateless tokens have no session record and are rejected. Affected users must authenticate again to receive a registered session. Supabase JWT verification remains a separate path.

**Backup preservation:** pre-migration backups are not rewritten or deleted. Historical backups created before this boundary may still contain legacy password-hash and session fields. New application-state backups are created from scrubbed state; the identity repository has its own journal and last-good copy.

## Production boundary — deliberately fail-closed

The current identity repository is a local file adapter. It is suitable for development and a persistent, single-process host only. In `NODE_ENV=production`, startup is blocked unless `RECURSIVE_EARTH_IDENTITY_STORE_MODE=local-persistent` is explicitly set. That opt-in does not make the file adapter suitable for ephemeral or multi-instance hosting.

Before production deployment, implement and test a durable shared identity/session adapter using a private server-only store. Do not mirror or mutate Supabase `auth.sessions`; do not grant anonymous/client access to identity credentials or session records. No live Supabase identity schema has been created or changed by this work.

## Integration gates still required

1. Add a durable shared production identity/session adapter and choose its private schema/RPC contract; require service-side authorization and deny anonymous/client access.
2. Test multi-process concurrency, crash recovery, write failure, session expiry, logout, revocation, account suspension, Supabase identity mapping conflicts and credential rotation against the production adapter.
3. Reconcile pre-migration backup contents under the existing preservation policy without deleting or rewriting historical backups.
4. Complete CI on the latest PR head and review all changed-file patches.
5. Only after these gates pass, design the general application-state repository. Keep each domain allowlist independently gated.

## Non-actions

No live Supabase migration or data mutation, no identity/account edits, no root/descendant changes, no RECOIN seed or feature-gate activation, no PR merge and no deployment.
