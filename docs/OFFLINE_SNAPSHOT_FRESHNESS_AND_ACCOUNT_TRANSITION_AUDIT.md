# Offline Snapshot Freshness, Version Binding and Account-Transition Audit

**Cycle:** 192  
**Scope:** cached ecosystem snapshot identity, account switching/sign-out, asynchronous request races, freshness/version binding, stale-read UI and cache recovery.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `src/App.tsx`, `src/lib/offlineSync.ts`, `src/components/AuthGate.tsx`, `src/components/OverviewSectorsView.tsx`, `server.ts`, and offline persistence tests. No real browser cache was read, no account was switched, no snapshot was restored or overwritten, and no production/API/database/Supabase operation was performed.

## Positive controls confirmed

- Successful online overview retrieval replaces the application state with the server response and saves a local snapshot keyed by the returned user ID.
- Offline fallback reads the snapshot key derived from the currently authenticated user's ID.
- The snapshot record stores a `saved_at` timestamp, and the UI receives that timestamp as `lastSyncedAt`.
- Offline fallback only populates client state; the inspected catch path does not POST the cached snapshot back to the server or use it as an authoritative write.
- Reconnection invokes a fresh authenticated overview request; successful server data is used to refresh the local snapshot.
- A local snapshot read failure is distinguished from a missing snapshot and is not treated as permission to overwrite or delete stored data.

## Supplementary finding (canonical ID RE-303) — account transition does not clear or gate previous user-scoped in-memory state

**Root cause:** `handleSignOut()` clears the bearer token, user and policies, but leaves user-scoped state arrays and objects (including RECOIN state/wallets, contributions, audit logs, descendants and other ecosystem data) in memory. The `AuthGate` success callback sets the newly authenticated user and policies without first resetting those data stores or gating the desktop. The `user` effect then starts asynchronous `loadEcosystem()`; until its request completes, the desktop can render using the previous account's state. The request completion path also applies the returned `data.user` and related state without checking that the response still belongs to the currently active session/account, so a late response from an earlier session can race with a subsequent account transition.

**Impact/evidence:** on a shared browser, a newly authenticated account may temporarily see the previous account's in-memory records while the new overview is loading. If the new request fails and no matching cache is available, the catch path does not comprehensively clear every prior state field. If an older request resolves late, it may repopulate state after the account has changed. This is a statically identified cross-account confidentiality/integrity risk; no browser reproduction or actual disclosure was performed.

**Preferred solution:** implement an explicit account-session transition boundary:
1. Increment a monotonically increasing session generation on sign-out and every successful authentication/account change.
2. Immediately clear all user-scoped in-memory data, last-sync metadata, selected user-specific views and pending derived state before mounting the next user's desktop. Preserve persisted per-user caches; do not delete another user's offline data.
3. Keep the desktop behind an authenticated-loading gate until a fresh server response or validated cache has a matching `data.user.id` and the current session generation.
4. Capture the generation and expected user ID when starting each overview request. Before applying success or error results, verify both still match the active session; discard late responses from prior sessions.
5. Validate cached snapshot identity against the requested user ID before applying any field. If it does not match, quarantine/report it without deleting it or showing its contents.
6. On 401, clear all user-scoped in-memory state and do not hydrate cached protected data into the unauthenticated UI.
7. Add a single centralized reset/hydration function so newly added sectors and RECOIN fields cannot be omitted from account-transition cleanup.

**Alternative:** use a keyed authenticated application subtree that unmounts completely on user ID/session-generation change, combined with a server-response identity check and per-user cache namespace. This reduces manual state-reset omissions but still requires stale-request cancellation/generation fencing.

**Dependencies/resources:** Owner approval for authentication/session lifecycle and client state changes; complete inventory of user-scoped App state; stable session generation; runtime test harness capable of delayed fetch responses and two synthetic users. No credential, permission or server authorization relaxation is needed.

**Security and data-preservation implications:** this is an account-isolation boundary. Never expose account A's cached or in-memory records in account B's UI. Do not delete account A's persisted snapshot as a shortcut; preserve it under its own identity and make it inaccessible to other accounts. Do not weaken server authorization. No actual user snapshot was inspected or modified.

**Verification criteria:** synthetic User A loads RECOIN and audit data; sign out; User B authenticates; assert no A data is rendered before B's matching server/cache hydration. Delay A's overview response until after B login and prove it cannot overwrite B's state. Repeat with B offline, no cache, malformed/mismatched cache, 401 and request failure. Verify every user-scoped state field is cleared/gated, A's persistent cache remains intact and isolated, and B's valid cache can be restored only after identity match.

**Approval/status:** authentication lifecycle and account-state isolation changes require Owner approval before implementation. Inspected; race and incomplete reset path confirmed statically; preferred and alternative remedies designed; no source/state/cache/account/permission/database/Supabase change; no runtime browser test; not independently verified.

## Supplementary analysis (canonical ID RE-302) — cached snapshots lack schema/version validation and an explicit stale-age policy

**Root cause:** `OfflineSnapshotRecord` contains only `key`, `data` and `saved_at`. `loadOfflineSnapshot()` validates only that `data` exists and `saved_at` is a string; it does not validate timestamp parseability, snapshot schema version, application compatibility, expected user identity or a maximum cache age. The App applies cached fields directly after a TypeScript cast. The overview includes a descendant sync revision, but the offline fallback does not compare it with a known server revision. The UI shows only `toLocaleTimeString()` for `lastSyncedAt`, without date, age or a stale-data warning.

**Impact/evidence:** a cache from an older application/schema version or an arbitrarily old successful sync can still be treated as a usable snapshot. The time-of-day alone cannot distinguish a recent snapshot from one saved days earlier. Cached RECOIN balances, audit records and ecosystem state may therefore be mistaken for current information even though the application is offline. No evidence shows that the cache is posted back to the server; the risk is stale/misleading client display and compatibility failure, not server-state rollback.

**Preferred solution:** define a versioned snapshot envelope with schema version, app compatibility range, authenticated owner/user ID, server snapshot timestamp, per-domain revisions (including future wallet/ledger revision once approved), content integrity metadata and a format migration policy. Validate the envelope and payload at runtime before applying it. Apply an Owner-approved age classification (fresh / stale / expired) and display full date/time, age and last verified server revision. For stale or expired data, permit read-only viewing with a prominent warning; disable any action that could imply current balance, eligibility or authority. Never auto-submit a cached snapshot to the server.

**Alternative:** until versioned validation exists, treat snapshots as best-effort read-only recovery, visibly label their age using the full saved timestamp, and refuse to hydrate incompatible/malformed data. Keep the original record untouched for recovery/export rather than silently replacing it.

**Dependencies/resources:** Owner-approved cache freshness/expiry policy; runtime schema validator; explicit schema migration registry; authoritative server revision contract; UI stale-state indicators; compatibility fixtures for prior schema versions.

**Security and data-preservation implications:** do not delete old snapshots automatically. A failed validation must not convert a cache read error into an empty snapshot or overwrite the original. Never present cached RECOIN balances as spendable/settled authority. The server remains authoritative.

**Verification criteria:** valid current snapshots hydrate; missing, invalid, future-dated, expired, wrong-user and unsupported-schema snapshots are rejected or clearly marked stale without mutation; previous schema versions migrate only through explicit tested adapters; UI shows full timestamp/age and disables consequential actions for stale financial data; reconnect fetches authoritative server state and only then writes a new versioned snapshot; no cached state is posted to the server.

**Approval/status:** schema, retention and stale-age policy require Owner approval; the read-only interim alternative can be specified without changing current data. Inspected; validation/freshness gap confirmed statically; solutions designed; no snapshot/cache/source/database/Supabase change; no runtime test; not independently verified.

## Revalidation — existing findings, not new IDs

- **RE-300:** offline mutation queue actor binding remains missing; this is separate from the in-memory snapshot transition issue.
- **RE-301:** queue schema/size/corruption controls remain open; no duplicate finding counted.
- No evidence was found that cached snapshots are posted back to the server. The inspected fallback hydrates client state only, and a successful reconnect fetches a fresh server overview.

## Remediation register and cycle acceptance

- RE-302: inspected; account-transition state leak/race risk confirmed statically; session-generation fencing, complete state reset and identity-gated hydration designed; Owner approval required.
- RE-303: inspected; no snapshot schema/version or max-age validation; stale financial display risk confirmed statically; versioned envelope and safe read-only fallback designed; Owner approval required.
- RE-299/300/301 remain open and are revalidated without duplicate IDs.
- No real cache, account, token, source state, database, Supabase or production operation occurred; no runtime tests were run.
- **Exact next action:** Cycle 193 — audit local offline snapshot confidentiality, at-rest protection, shared-device exposure, retention and user-consent controls. Read-only; do not inspect real browser storage or alter cached records.

**Meaningful cycles completed:** 134  
**Target:** 500  
**Last verified documentation checkpoint:** pending commit and ledger update.

**Cycle acceptance:** two distinct account-isolation and snapshot-freshness weaknesses have root causes, multi-file evidence, preferred and alternative solutions, dependencies, security/data implications, Owner approval status and measurable verification criteria. No actual disclosure, server rollback or cache corruption is claimed.


**Canonical numbering note:** This supplementary report was created while the authoritative Cycle 192 report was being reconciled. Its original internal RE-302/RE-303 labels are superseded: the canonical Cycle 192 register assigns RE-302 to snapshot freshness/version validation and RE-303 to account-transition state isolation. This document does not create or count an additional cycle.
