# Cycle 295 — fail closed on unavailable local offline state

## Scope and evidence

Read-only inspection of the production `main` branch identified two concrete failure paths in the offline persistence callers.

1. `src/lib/offlineSync.ts:listOfflineMutations()` deliberately returns `null` when IndexedDB cannot be opened or read. `App.tsx` treated that result as an array in `refreshOfflineQueue`, `loadEcosystem`, and `handleSyncReconcile` (using `.length` / `.some`). On storage failure this causes a secondary TypeError and can interrupt the UI/reconciliation path instead of reporting storage unavailability.
2. `loadOfflineSnapshot()` returns a discriminated result: `found`, `missing`, or `unavailable`. The `loadEcosystem` error path used `if (cached)`, which is true for all three object variants, then accessed `cached.data` and `cached.saved_at`. A missing/unavailable snapshot can therefore trigger another exception; additionally the offline branch could report `saved_locally` even if no snapshot was loaded.

The same inspection confirmed a separate security concern: the production IndexedDB mutation queue is global to the browser database, `OfflineMutation` has no account binding, and `App.tsx` submits all rows to `/api/sync/reconcile` after the currently authenticated session is attached. The server correctly derives the actor from `requireAuth`, but the queued row itself does not prove which account created it. A mutation left by Account A can therefore be presented while Account B is signed in and may be executed as B if B's current permissions/policy allow it. Existing server authorization is not equivalent to queue-origin/account binding.

## Root causes

- Nullable queue-read failure is not handled consistently at UI call sites.
- The snapshot read union is treated as a truthy record rather than narrowing on `status === 'found'`.
- The local queue schema and replay protocol lack a server-verifiable account/session-origin binding. The client queue is shared across accounts and server reconciliation attributes operations to the current authenticated actor.

## Implemented isolated correction

- Add `getOfflineQueueReadStatus()` to distinguish `unavailable`, `empty`, `pending`, `retry_required`, and `conflict_review`.
- Update queue refresh, ecosystem loading and manual/automatic reconciliation paths to fail closed on an unavailable queue read. No reconciliation request is sent when the local queue cannot be read; the UI reports retry-required rather than pretending the queue is empty.
- Narrow offline snapshot reads to `cached.status === 'found'` before accessing data.
- Only report `saved_locally` when a valid account snapshot was actually found; missing/unavailable snapshots produce a clear retry-required state.
- Add unit coverage for all queue-read status variants, including null versus genuinely empty.

## Account-binding security issue — not changed in this cycle

This issue requires a separate Owner-reviewed production migration. Proposed solution:

1. Extend queue records with immutable origin metadata: stable account/user ID, actor-session or offline-grant ID, schema version, transaction ID, and creation timestamp. Do not trust a bare client-supplied user ID as authorization.
2. Derive the authenticated account on the server from the verified session. Bind each queued mutation to a server-issued, short-lived, revocable offline grant with narrowly scoped operation/endpoint/sector/resource limits and expiry; where a grant cannot be securely issued, require online re-authentication before replay.
3. During migration, preserve every legacy row byte/structured-clone-equivalently in quarantine with original key and provenance metadata. Never silently assign legacy rows to whichever account next signs in, never discard duplicates, and never auto-replay unbound rows.
4. Add account-scoped IndexedDB indexes and transactionally migrate only after backup/export receipt and explicit Owner approval. Keep rollback snapshots and a recovery path.
5. On replay, server verifies grant signature, expiry, revocation, account binding, operation allowlist, resource scope, payload digest, idempotency key and current permissions; persist the replay receipt atomically with the mutation. Rejected or ambiguous rows remain preserved for Owner/user review.

Alternative: if offline grants are not yet available, quarantine all legacy/unbound rows and disable their automatic replay until the originating account re-authenticates and explicitly re-authorizes each mutation. This is safer but less convenient.

## Dependencies and approval

- Required: stable authenticated account identity; secure server-side offline-grant issuance and revocation; IndexedDB versioned migration; atomic server-side replay/idempotency persistence; account-switch lifecycle handling; audit events.
- Owner approval required before changing production queue schema, authentication/session semantics, replay routes, live queues or RECOIN settlement.
- No database/Supabase migration is required for the isolated UI fix. A future production account-binding design may require schema/storage changes and must be separately reviewed before implementation.

## Security and data preservation

The isolated UI correction prevents an unreadable queue from being mistaken for an empty queue or sent for replay, and prevents missing/unavailable snapshot objects from being read as if they contained data. It does not solve cross-account replay provenance. Legacy rows must be preserved and quarantined during any future migration. Do not clear queues, rewrite IndexedDB, modify live wallets/ledger, or alter account permissions as part of this proposal.

## Verification criteria

- Queue read unavailable: UI reports retry-required; no `/api/sync/reconcile` request; no queue deletion; no false empty/success state.
- Queue read empty: distinct empty/last-successful state.
- Pending, retry and conflict rows: existing status behavior preserved.
- Snapshot missing/unavailable: no data dereference; no false `saved_locally` claim.
- Snapshot found: authorized cached data continues to load.
- Cross-account tests for the future approved protocol: Account A row cannot be listed, replayed, cleared, or settled by Account B; legacy rows never auto-bind; invalid/expired/revoked grants rejected; matching durable receipts are account/payload bound.
- Exact implementation/test head: `3372640cb82fd816dcc3bba3de96cd9dd68e6a59`.
- GitHub Actions run `48506674475` completed successfully on that exact head.
- Persistence/authorization suite: **89 passed, 0 failed, 2 skipped** (91 total); new queue-read status regression passed.
- Canonical application/server TypeScript validation: passed.
- Server/test TypeScript validation: passed.
- Production build: passed.
- Additional workflow `48506674462` completed successfully on the same exact head.
- The documentation-only verification update is recorded separately; it does not change implementation or tests.

## Scope boundaries

This work is on a dedicated prototype branch based on `main`. No merge, deployment, production data, live IndexedDB, database/Supabase, backups, canonical roots, protected descendants, permissions, or RECOIN records are changed. Account-binding is documented as awaiting Owner approval, not represented as fixed.

## Status

UI null/unavailable handling: implemented; awaiting exact-head CI.
Cross-account replay-origin issue: identified and investigated; technically detailed remediation and safer alternative documented; awaiting Owner approval before production integration.
