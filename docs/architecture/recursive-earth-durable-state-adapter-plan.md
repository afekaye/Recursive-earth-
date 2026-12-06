# Recursive Earth durable application-state persistence — implementation plan

Status: general application-state adapter remains design-only. The separate RECOIN private-schema migration and RPCs have been applied to the live Supabase project; this document does not describe or authorize changes to that RECOIN schema.

Target branch: `integrate/competition-recoin-cloud-2026-12-05`

## Verified source findings

- `server/store.ts` constructs `RecursiveEarthStore` by loading a local JSON file and persists mutations through `persistToDisk()`.
- The local persistence path defaults to `.recursive-earth-state.json`, with a sibling `.last-good` file and local backup/quarantine directories.
- Startup migration logic mutates the loaded state and writes a pre-migration backup before writing the migrated state.
- The state object contains authentication-sensitive fields, including user `password_hash` values, Owner claim state, passkey metadata, revoked-session identifiers, and authorization policies. A raw JSON snapshot must therefore never be exposed to browser clients or copied into a generally readable table.
- `server/recoinSupabaseSync.ts` implements a distinct RECOIN snapshot contract, schema validation, and revision-aware commits through the server-side Supabase admin client. It is not a general application-state persistence adapter. The application adapter no longer uses the separate Edge Function bridge.
- The current RECOIN cloud feature gate is `RECURSIVE_EARTH_RECOIN_CLOUD_SYNC`; RECOIN snapshot storage must remain separate from general application-state storage.

## Required architecture

1. Preserve local atomic persistence and its recovery path as a safety/fallback mechanism until cloud persistence has passed all acceptance tests.
2. Introduce a separate application-state repository interface. Do not route RECOIN mutations through a second, overlapping full-state write path.
3. Keep storage tables in the unexposed `recursive_earth_private` schema, but publish narrowly permissioned `SECURITY INVOKER` RPC entry points in `public` for the server's Supabase client. Revoke execution from `PUBLIC`, `anon`, and `authenticated`; grant only to `service_role`. This avoids requiring the private schema to be exposed through PostgREST.
4. Use a dedicated, non-exposed Supabase schema and a single-row-per-installation snapshot record with:
   - stable installation identifier;
   - monotonically increasing revision;
   - schema version;
   - encrypted payload (AES-256-GCM envelope with versioned key identifier and nonce/tag/ciphertext);
   - SHA-256 digest of the stored envelope;
   - mutation UUID for idempotency;
   - non-identifying action metadata and timestamps; actor attribution remains in the separate protected identity/audit plane and is not stored in the generic snapshot journal.
5. Permit database access only to the server's service role through a narrowly scoped server adapter/RPC. No `anon` or `authenticated` table grants, no browser-side service key, and no public Data API exposure. Keep RLS enabled as defense in depth where supported by the private-schema design.
5. Keep encryption keys and bridge credentials in server-side secret storage only. Missing keys, malformed envelopes, digest mismatch, or failed authorization must fail closed without replacing local state.
6. Separate identity/session credentials from ordinary ecosystem state. Never assume that copying `password_hash`, passkey metadata, active sessions, or revocation data into a generic JSON snapshot is an acceptable cross-device authentication strategy. Define a dedicated identity migration/adapter before moving those fields. Preserve current authentication until that work is independently tested.
7. Use compare-and-swap revision checks, unique mutation IDs, bounded payload size, schema validation, and immutable audit events. A stale writer must receive a conflict and must not overwrite a newer snapshot.
8. Preserve Owner authority on hydration: remote data cannot downgrade the Original Owner, widen permissions, enable external sharing/commercialization, enable hardware connectors, or alter protected root/lineage records without an independently authorized Owner action.
9. Do not automatically seed production from an empty or newly initialized local store. Initial import requires a verified backup, source snapshot digest, row/count reconciliation, explicit Owner approval, and a reversible pre-import backup.
10. Do not modify `re_descendants` or any of the three protected root records.

## Rollout stages

- **A — adapter contract and threat model:** define serialization allowlist, encryption envelope, identity exclusion boundary, error states, and tests.
- **B — additive migration draft:** create only new private-schema objects and service-role-only RPCs; do not apply to the live project until separately approved.
- **C — server adapter:** implement read/commit with authenticated server context, encryption/decryption, digest checks, CAS, and idempotency.
- **D — shadow mode:** compare local and remote digests/revisions without changing the authoritative source or enabling writes.
- **E — controlled bootstrap:** verify the existing local backup and state inventory; Owner authorizes a single initial commit.
- **F — multi-instance verification:** test restart persistence, concurrent writers, duplicate mutation replay, stale revision rejection, malformed ciphertext, unavailable secrets, rollback/recovery, and permission invariants.
- **G — activation:** only after all acceptance tests pass, enable the relevant feature gate and monitor health.

## Acceptance tests (must pass before activation)

- No browser bundle, API response, log, or Git history contains service-role keys, bridge secrets, encryption keys, password hashes, or passkey secrets.
- Anonymous and ordinary authenticated database roles cannot read or mutate the private snapshot tables or execute privileged RPCs.
- Service-side reads return only authenticated, integrity-verified, decrypted state.
- A commit with the current revision succeeds once; replaying its mutation ID is idempotent; a stale revision is rejected.
- Concurrent commits cannot silently overwrite each other.
- Corrupt or undecryptable remote state never replaces the last known-good local state.
- Restarting a second application instance reads the same committed revision.
- Owner role, Owner authority, permission boundaries, RECOIN ledger totals, descendants, and protected root records reconcile exactly.
- Offline writes remain queued until server-side authorization and conflict checks succeed.
- All existing backup/restore and corruption-quarantine tests remain green.

## Current blockers

- The RECOIN adapter requires private runtime `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` values; Netlify currently has no application deployment and no runtime environment variables.
- `server/security.ts` now rejects production session signing when `SESSION_SECRET` is missing or shorter than 32 characters. A stable high-entropy value must be provisioned privately before deployment.
- The separate Edge Function bridge remains deployed but is not used by the current application adapter.
- The general application-state SQL in `docs/architecture/drafts/recursive-earth-app-state-supabase-draft.sql` remains a review draft, not a canonical migration, and has not been executed. No general application-state table or RPC has been installed.
- A standalone AES-256-GCM envelope primitive now exists in `server/appStateEnvelope.ts`, with random 96-bit nonces, authenticated key-ID metadata, canonical SHA-256 integrity checks, strict envelope parsing, and size bounds. It is not yet wired to the store or Supabase adapter. A fail-closed loader now requires `APP_STATE_ENCRYPTION_KEY_HEX` (exactly 32 bytes encoded as 64 hex characters) and `APP_STATE_ENCRYPTION_KEY_ID`; no production values have been provisioned. The serialization allowlist, identity exclusion, and key-rotation policy remain unresolved. Do not send plaintext state to the database draft.
- Netlify currently has no active deployment for this site.
- The application does not yet have a verified durable general-state adapter.
- The identity/session persistence boundary is unresolved; this must be solved before claiming seamless multi-device authentication.
- RECOIN's live private state and mutation journal remain empty; the RECOIN feature gate remains disabled and no snapshot has been seeded.
- No general application-state snapshot has been created or seeded.

## Explicit non-actions

This plan does not apply SQL, deploy code, change SSO, expose anonymous access, create paid branches/services, modify existing Supabase tables, modify `re_descendants`, alter protected roots, seed RECOIN, or enable cloud synchronization.


## Verification update — 2026-12-05

- Live Supabase verification confirms the separate RECOIN private schema, its two RLS-enabled tables, and restricted service-role-only RPC grants are installed. Both RECOIN tables currently contain zero rows.
- RECOIN adapter CI on commit `0efaa0aaeac0a1d48db6c37b042e8e92294dc709` passed all three workflows: Recursive Earth verification #689 and #256, and RECOIN economy validation #205.
- Production session-signing hardening was committed afterward as `20d642b08ac911ba0a2fa66de174034ad440c008`; its new CI workflows are pending/in progress at the time of this update.
- General app-state storage remains a separate future migration. It must use an explicit serialization allowlist and authenticated encryption; it must not copy credentials, passkeys, active sessions, or revocation secrets into a generic snapshot.
- No deployment, merge, general app-state SQL, data seed, RECOIN feature-gate change, or protected-root/descendant mutation was performed.


## Additional hardening progress — 2026-12-05

- Repaired the application-state SQL draft's malformed SHA-256 checks and removed duplicated fragments. Added contract tests for private-schema isolation, service-role-only grants, RLS, CAS/idempotency, bounded envelope storage, and duplicate-definition detection. The SQL remains draft-only and was not executed.
- Added the standalone AES-256-GCM envelope primitive and dedicated tests for round-trip encryption, nonce uniqueness, tamper/digest rejection, wrong-key rejection, malformed metadata, and payload bounds.
- Added a fail-closed private environment-key loader; missing, malformed, or weak-length key material and invalid key IDs are rejected. The secret itself has not been provisioned in Netlify or any deployment environment.
- Verification for the SQL-contract and encryption-helper commits: Recursive Earth verification #263 passed all four jobs (persistence/authorization tests, server/test TypeScript, production build, canonical TypeScript); verification #696 passed typecheck/build; RECOIN economy validation #212 passed.
- Latest helper commit: `3f107a4a2902715fe11fa1260b46192a4e92e69b`. These are helper-level tests only; they do not establish end-to-end cloud persistence or authorize activation.
- Remaining gates: define the exhaustive non-credential state serialization allowlist; decide how identity/session state is preserved separately; provision a stable private encryption key and key ID; integrate authenticated server-side repository operations; test shadow mode, recovery, CAS and multi-instance behavior.


## Serialization and identity boundary — finalized contract (2026-12-06)

This section closes the Stage A design decision at the **top-level state-property boundary**. It does not claim that a production serializer, identity adapter, migration, or cloud activation has been implemented. Nested object schemas must still be pinned to versioned validators before any payload is accepted.

### 1. Serialization rule

The cloud application-state snapshot is a **versioned projection**, never a raw serialization of `RecursiveEarthState`. It must be built from an explicit allowlist. Unknown keys, newly added store properties, credential-shaped keys, and unrecognized schema versions are rejected (not silently copied). The local atomic JSON store and its recovery/backup files remain intact and authoritative until the new path passes rollout acceptance.

| Current `RecursiveEarthState` property | Destination | Serialization decision / invariant |
|---|---|---|
| `owner_email` | Identity / Owner authority plane | Do not copy as an authority source into generic state. Resolve the authoritative Owner from the separately protected identity/Owner registry; a display/reference value may be derived after authentication. |
| `owner_claimed` | Identity / Owner authority plane | Exclude from generic snapshots. Never allow remote hydration to claim, unclaim, or replace the Owner. |
| `users` | Identity directory + app references | Exclude whole stored-user records from the generic snapshot. Identity service owns stable user IDs, normalized email, display name, role, clearance, and permissions. Generic records may retain stable user-ID references only. |
| `users[].password_hash` | Identity credential vault | Never serialize to generic state, browser payloads, logs, or ordinary backups exported for sync. Preserve locally under existing protected backup controls until a dedicated credential migration is independently designed and approved. |
| `policies` | Protected governance state | Eligible only in encrypted, validated governance projection. Hydration is restrictive: it cannot enable sharing, commercialization, external integrations, protected exports, hardware connectors, or bypass Owner approval. |
| `sectors` | Generic application state | Include through schema-validated projection; preserve IDs, ownership/access constraints, and Owner locks. Reject remote attempts to widen access. |
| `descendants` | Existing protected lineage domain | Do not include in the first general-state rollout. Existing dedicated lineage/Supabase handling remains separate. Never write `re_descendants` or alter the three protected root records as part of this work. |
| `reverse_engineering_cases` | Generic application state | Include only authorized case metadata and validated reports; preserve authorization references and Owner verification. |
| `quantum_experiments` | Generic application state | Include validated experiment definitions/results. Physical hardware execution remains disabled unless independently Owner-authorized. |
| `hardware_profiles` | Generic application state, restricted | Include configuration metadata only; no provider credentials, private keys, tokens, or capability escalation. Hardware connectors remain disabled by default. |
| `afekaye_sessions` | Runtime / identity session plane | Exclude. Do not replicate active sessions across devices or installations. Require fresh authentication on each device. |
| `audit_logs` | Audit domain | Include only through a bounded, append-only audit projection with actor references and integrity metadata; never treat client-provided audit rows as authoritative proof. |
| `revoked_session_ids` | Identity revocation plane | Exclude from generic state. Maintain revocation centrally in the identity/session authority; session identifiers and revocation markers are not app content. |
| `connection_channels` | Generic application state, restricted | Include validated governance metadata; external routes remain blocked unless separate Owner authorization exists. |
| `desktop_preferences` | Generic application state | Include validated per-user preferences keyed by stable user ID; exclude tokens, local paths containing secrets, and device-specific credentials. |
| `anti_re_policy` | Protected governance state | Include only as a versioned policy object; hydration cannot weaken protection or bypass clearance. |
| `security_incidents` | Security/audit domain | Include through restricted append-only incident records; sanitize secrets, tokens, credentials, and sensitive request bodies. |
| `actor_isolations` | Protected governance state | Include validated isolation decisions; remote state cannot relax isolation. |
| `ip_exceptions` | Protected governance state | Include only with provenance, expiry, scope, and Owner approval; reject unapproved exceptions. |
| `ecosystem_configs` | Generic application state, restricted | Include validated POSITIVE/NEGATIVE configuration; enforce resource ceilings and prohibit unsafe/destructive production behavior. |
| `sandbox_simulations` | Generic application state | Include bounded simulation metadata/results; exclude live process handles, machine paths, runtime secrets, and executable session state. |
| `balance_reports` | Generic application state | Include validated reports with provenance and timestamps; reports are not authority to mutate balances. |
| `ecosystem_checkpoints` | Recovery/checkpoint domain | Include only after checkpoint schema, provenance, digest, and conflict rules are versioned. Never allow a checkpoint to replace a newer or protected state without reconciliation. |
| `recoin_policy` | RECOIN adapter only | Exclude from generic snapshot; handled by the dedicated RECOIN snapshot contract. |
| `competitions` | RECOIN/economy adapter only | Exclude from generic snapshot because competition awards and payouts affect the economy; keep with the dedicated RECOIN/economy projection and its validation. |
| `recoin_cloud_revision` | RECOIN adapter metadata | Exclude from generic snapshot; revision belongs to the dedicated RECOIN compare-and-swap protocol. |
| `recoin_ledger` | RECOIN adapter only | Exclude from generic snapshot. No second write path or duplicated ledger copy. |
| `recoin_ledger_initialized_at` | RECOIN adapter only | Exclude from generic snapshot; preserve with the dedicated ledger snapshot. |
| `recoin_loved_ones_relationships` | RECOIN adapter only | Exclude from generic snapshot; preserve consent, verification, Owner authorization, and revocation states in the RECOIN contract. |
| `recoin_loans` | RECOIN adapter only | Exclude from generic snapshot; preserve loan accounting and authorization in the RECOIN contract. |
| `will_sessions` | Runtime/session domain | Exclude active session/runtime state. Persist durable user preferences or approved conversation artifacts only through their own explicit schemas, not session objects. |
| `game_modules` | Generic application state | Include validated module definitions and governance metadata; no executable secrets or live runtime handles. |
| `game_sessions` | Runtime/session domain | Exclude live session state; durable game results may be separately projected after schema and privacy review. |
| `os_profiles` | Generic application state, restricted | Include declarative interoperability profiles only. Exclude OS credentials, device secrets, privileged handles, and executable payloads. |
| `social_communities` | Generic application state, privacy-restricted | Include validated community metadata subject to access policy and privacy minimization. |
| `social_messages` | Separate social-content domain | Exclude from the first general-state snapshot. Requires dedicated retention, consent, deletion, access-control, and privacy rules. |
| `launch_governance` | Protected governance state | Include only as a versioned Owner-governed control object; remote hydration cannot authorize a release or bypass approval. |
| `sponsorship_records` | Generic application state, privacy-restricted | Include only validated campaign/contract metadata with access control; exclude payment credentials and private advertiser data not required by the app. |
| `sync_revisions` | Sync protocol metadata | Exclude from business payload. Keep repository revisions and cursors in the adapter's own metadata tables. |
| `processed_tx_ids` | Transaction idempotency domain | Exclude from generic snapshot; retain only in the owning transaction/economy adapter with bounded retention and replay protection. |
| `creation_overrides` | Protected creation-governance state | Include only with actor, decision, timestamp, provenance, and Owner authorization; hydration cannot silently approve a creation or change lifecycle rights. |
| `ucre_records` | Generic application state | Include validated registry metadata and provenance; preserve lineage references and immutable IDs. |
| `negative_challenges` | RECOIN/economy adapter only | Exclude from generic snapshot; its rewards/settlement consequences belong to the RECOIN projection. |
| `recoin_wallets` | RECOIN adapter only | Exclude from generic snapshot; never duplicate balances or create a second balance authority. |
| `love_contributions` | RECOIN adapter only | Exclude from generic snapshot; reward and accounting consequences remain in RECOIN. |
| `value_registry` | RECOIN/economy adapter only | Exclude from generic snapshot while it participates in RECOIN value/reward accounting. |
| `ulvees_exchanges` | RECOIN adapter only | Exclude from generic snapshot; exchange records remain in RECOIN's dedicated projection. |
| `atomic_projects` | Generic application state | Include validated project specifications and epistemic/physical-validation status; never imply physical capability from simulation data. |
| `digital_twins` | Generic application state | Include validated model metadata and provenance; exclude live credentials, device-control secrets, and privileged runtime handles. |
| `reinvestments` | RECOIN/economy adapter only | Exclude from generic snapshot; retain under the dedicated economy contract. |
| `owner_passkeys` | Identity credential vault | Exclude entirely from generic snapshots and ordinary application exports. Credential public keys/credential IDs and authenticator metadata remain in a dedicated WebAuthn identity store with strict access controls; private authenticator secrets are never exported. |
| `login_award_timestamps` | RECOIN adapter only | Exclude from generic snapshot; preserve in RECOIN's anti-replay/reward accounting contract. |
| `awarded_login_session_ids` | RECOIN idempotency domain | Exclude from generic snapshot. These are reward-deduplication markers, not portable login sessions; retain only in the RECOIN adapter with bounded retention. |
| `sync_conflicts` | Sync/reconciliation domain | Exclude from ordinary business payload; store conflict metadata in a dedicated reconciliation log with source revisions and resolution provenance. |
| `displaced_checkpoint_archives` | Recovery/archive domain | Exclude from first general-state snapshot. Keep in the existing protected backup/archive system until retention, restore, and integrity semantics are explicitly versioned. |

### 2. Identity separation and cross-device authentication

The identity authority is a separate control plane, not a subset of the generic app-state blob:

- **Identity directory:** stable user ID, normalized login identifier, display profile, account lifecycle, role, clearance, and permission grants. These records require authenticated server-side APIs and an independently audited authorization policy.
- **Credential vault:** scrypt password hashes and WebAuthn credential metadata are stored only in the dedicated identity store. They are never included in the generic application-state snapshot, browser bundle, client response, or general cloud-state export.
- **Owner authority:** Owner claim state and the authoritative Owner identity are established by the protected Owner registry/identity control plane, not by a downloaded snapshot or client-supplied `owner_claimed` flag. Environment-held Owner claim secrets remain server-only.
- **Sessions:** bearer/session tokens are device/session scoped and are not synchronized. Each device must authenticate independently. `SESSION_SECRET` remains a private server secret with at least 32 characters; it must not be generated ephemerally in production.
- **Revocation:** session revocation is checked against a central server-side revocation authority or versioned session epoch. Do not copy local `revoked_session_ids` into app content or let an old snapshot restore revoked access.
- **Passkeys:** WebAuthn credential registration, challenge, counter/backup-state handling, and revocation stay in the identity service. Never copy an active challenge or authenticator secret between devices.
- **Migration safety:** keep current local authentication operational until a separate identity migration is implemented, backed up, tested, and reconciled. No password reset, credential rewrite, passkey re-enrollment, Owner re-claim, or session invalidation is part of this application-state project.

### 3. Snapshot shape and validation requirements

The future generic snapshot must be a versioned envelope around a typed projection, not `JSON.stringify(this.state)`. Required top-level envelope metadata: `schema_version`, stable installation ID, monotonic revision, mutation UUID, source digest, creation/update timestamps, and the existing AES-256-GCM envelope plus SHA-256 digest. The plaintext projection must contain only the allowlisted generic domains above and must be validated before encryption and after authenticated decryption.

The first rollout deliberately excludes: all identity records/credentials/sessions/revocations; the complete descendants/lineage collection; all RECOIN/economy properties already owned by `server/recoinSupabaseSync.ts`; social message bodies; live game/WILL sessions; sync cursors/conflict queues; and displaced checkpoint archives. These exclusions are intentional boundaries, not data deletion. The existing local store and domain-specific repositories continue to own them.

### 4. Hydration and authority invariants

- Hydration is a merge proposal, not a replacement of local state. Verify envelope digest, AEAD authentication, schema version, installation identity, revision, source provenance, and all nested validators before considering any record.
- Unknown fields, malformed values, stale revisions, invalid references, and disallowed state transitions fail closed and are recorded as sanitized diagnostics.
- Never hydrate Owner identity/claim state, user roles, clearance, permission grants, credentials, passkeys, sessions, or revocation state from the generic snapshot.
- A generic snapshot cannot enable external sharing, commercialization, external integrations, protected exports, quantum hardware, public access, or release/deployment.
- RECOIN balances, ledger, loans, rewards, competitions, and loved-ones relationships are reconciled only by the dedicated RECOIN adapter. No double-write or fallback copy in general app-state storage.
- Never mutate `re_descendants` or the three protected root records. Descendant lineage stays under its existing dedicated controls.
- Any schema expansion requires a reviewed allowlist change, schema-version increment, migration test, and Owner approval before production rollout.

### 5. Decision and implementation status

**Stage A contract decision: documented and closed at the top-level property boundary on 2026-12-06.** This closes the previously unresolved design question about what may cross the generic serialization boundary and how identity is separated.

**Not yet implemented or verified:** a production serializer/allowlist validator; identity directory or credential-vault adapter; session-revocation service; generic application-state repository; encryption-key provisioning/rotation; shadow-mode comparison; generic app-state SQL; initial snapshot import; multi-instance and recovery tests; and general application-state activation. The current envelope helper remains standalone. No production data is copied or seeded by this document.

**Next safe engineering sequence:** implement pure projection/validation tests against the current `RecursiveEarthState` shape; add negative tests proving excluded fields cannot cross; review nested type schemas and privacy-sensitive content; then implement the identity/session plane independently. Only after these pass should the generic repository adapter and shadow mode be built. General-state migration, initial import, and activation remain separate Owner approval gates.


## Executable projection guard — implementation update (2026-12-06)

The branch now contains `server/appStateProjection.ts` and `tests/appStateProjection.test.ts`, and the new test file is included in `npm test`.

### Implemented guard

- Builds a version-1 projection from an explicit top-level allowlist; it does not serialize the raw store object.
- Rejects unknown top-level state keys so a future store-field addition cannot silently enter the cloud payload.
- Ignores known excluded domains, including users/password hashes, Owner claim data, sessions, revocations, passkeys, descendants, RECOIN/economy records, social message bodies, runtime sessions, sync metadata, and recovery archives.
- Recursively rejects credential/runtime-shaped property names, including snake_case and camelCase password, secret, token, credential, passkey, authenticator, bearer, session, signing-key, API-key and access-key fields.
- Rejects non-plain objects, non-finite numbers, excessive nesting and excessive node counts; clones the selected values and produces a deterministic SHA-256 digest.
- Provides a validator that checks the schema version, domain allowlist, nested JSON constraints and digest.

### Current projection allowlist

The initial executable allowlist is deliberately narrower than the complete architecture catalogue: `sectors`, `reverse_engineering_cases`, `quantum_experiments`, `hardware_profiles`, `connection_channels`, `desktop_preferences`, `anti_re_policy`, `security_incidents`, `actor_isolations`, `ip_exceptions`, `ecosystem_configs`, `sandbox_simulations`, `balance_reports`, `ecosystem_checkpoints`, `game_modules`, `os_profiles`, `social_communities`, `launch_governance`, `sponsorship_records`, `creation_overrides`, `ucre_records`, `atomic_projects`, and `digital_twins`.

The general `policies` object is deliberately excluded from this first executable allowlist because it carries platform-wide authority and requires its own restrictive merge/approval contract. `descendants` remain excluded. No RECOIN-owned domain is included.

### Limits — do not overstate readiness

This guard is **not yet wired** to `server/appStateEnvelope.ts`, a repository adapter, Supabase RPCs, or application hydration. It is a pure projection utility only. It does not yet provide complete domain-specific nested TypeScript validators, semantic authorization checks for each record type, an identity/session migration, or cloud activation. Recursive secret-key detection is defense-in-depth, not proof that arbitrary free-text fields contain no secrets.

The next gate is to add domain-specific validators and authorization invariants for every included domain, then tests against representative real store fixtures. Only after those pass should the projection be connected to encryption and a server-only repository in shadow mode. The existing local persistence path remains unchanged.


## Verification and deployment checkpoint — 2026-12-06

- Latest Recursive Earth verification on commit `18657faea767738baf5f1bc8807f5bffaad54e51` passed all four jobs: production build, canonical application/server lint, server/test TypeScript validation, and persistence/authorization tests. Workflow run: https://github.com/afekaye/Recursive-earth-/actions/runs/47601584793.
- Latest RECOIN economy validation on the same commit passed. Workflow run: https://github.com/afekaye/Recursive-earth-/actions/runs/47601584776.
- The serialization projection and its structural guard are committed, but they are not a complete set of domain-specific nested validators and are not wired into encryption, the local store, Supabase, or application hydration. General application-state cloud synchronization therefore remains disabled and unseeded.
- Netlify project discovery identified the intended site as `recursive-earth-app` (site ID `539b7356-3083-46fc-aae7-3b4dfac42310`). Its current published deploy is empty/no active application deploy, and its site environment-variable list is empty. No deployment was triggered.
- Before a RECOIN application deployment can safely run, the private runtime values `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and a stable `SESSION_SECRET` (at least 32 characters) must be provisioned through a secure secret-entry flow. The application-state encryption key and key ID are additionally required only for the later general-state adapter. Secret values must never be committed or pasted into source files.
- PR #32 remains open and draft; no merge, public access change, anonymous grant, deployment, feature-gate activation, or data seed was performed. RECOIN's live snapshot and mutation journal remain empty pending secure runtime configuration and a controlled Owner bootstrap.



## Live permission and security-advisor review — 2026-12-06

- Supabase project `nekhagvhliunivnqyeje` is `ACTIVE_HEALTHY`. The live private RECOIN tables `recursive_earth_private.recoin_sync_state` and `recursive_earth_private.recoin_sync_mutations` both have RLS enabled and zero rows. The three recorded migrations include the RECOIN transactional sync migration `20261205200740`. The existing `recoin-private-bridge` Edge Function is ACTIVE with JWT verification enabled.
- Read-only privilege inspection confirms the four Supabase advisor findings for authenticated-callable `SECURITY DEFINER` functions are not anonymous grants: `create_child_app`, `is_recursive_earth_owner`, `is_recursive_network_owner`, and `is_recursive_network_loan_owner` are executable by `authenticated`; none of the four showed an `anon` EXECUTE grant. All four pin an empty search path. The child-creation function also checks canonical-root membership, active parent status, autonomy limits, and caller ownership/delegated permissions. These functions are retained pending a dedicated authorization test review; do not blanket-revoke them because they support existing authenticated application flows.
- The private RECOIN tables have RLS enabled with no direct table policies. This is intentional for the current private-schema, server-only RPC design; direct browser/table access is not the access path. Do not add broad client policies to silence the advisor.
- Supabase security advisors additionally report leaked-password protection disabled. This is a worthwhile Auth dashboard hardening item, but it is independent of RECOIN sync and was not changed here. Performance advisors report 61 unindexed foreign keys and three unused indexes across the broader existing schema; these are not part of this sync rollout and were not altered.
- No database writes, grants, policy changes, migration, seed, or deployment were performed during this review. Preserve the distinction between intentional authenticated helper execution and prohibited anonymous access.
- Workflow run `47601757704` and RECOIN economy run `47601757687` passed on this documentation commit; workflow run `47601757702` was pending when checked and must be rechecked before claiming every latest run is green.

