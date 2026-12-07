# Offline Snapshot Freshness, Version Binding and Cache-Invalidation Audit

**Cycle:** 192  
**Scope:** IndexedDB snapshot identity, schema/version metadata, server revision binding, freshness/TTL, stale fallback, cache invalidation and overwrite safety.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `saveOfflineSnapshot()`, `loadOfflineSnapshot()`, `OfflineSnapshotRecord`, `apiRequest()`, AuthGate and repository call-site search. No snapshot was saved, loaded, restored, deleted or submitted; no server state was changed.

## Positive controls confirmed

- Snapshot writes resolve only after the IndexedDB readwrite transaction completes.
- Storage errors return `false` from save and a distinct `unavailable` result from load.
- The reader distinguishes a missing snapshot from an unavailable/malformed record.
- `apiRequest()` always uses the server fetch path; no automatic stale-snapshot fallback or snapshot-to-server restore path was found in the inspected API helper.
- `App.tsx` actively saves and loads ecosystem snapshots using per-user keys (`snapshot_<user.id>`); `DesktopEnvironment` separately saves per-user window-state snapshots. The app-level key mitigates cross-account cache loading, but the snapshot record itself is not versioned.

## Finding RE-302 — offline snapshots have no user identity, schema version, server revision or freshness contract

**Root cause:** `OfflineSnapshotRecord` stores only `key`, arbitrary `data` and `saved_at`. The active App currently constructs a per-user key (`snapshot_<user.id>`) and loads using the authenticated current user's ID, which mitigates cross-account access at that caller; the generic helper does not enforce this binding. The record has no schema version, server revision, source checkpoint or byte limit. `loadOfflineSnapshot()` checks only for a data property and string `saved_at`; it does not validate timestamp format/age, compare against a current server revision or validate the data schema. No snapshot expiry/compaction API was found.

**Impact/evidence:** the current App does load cached ecosystem data, including RECOIN state/wallets, after API failures. Its per-user key reduces cross-account exposure, but no maximum age or server revision is checked, so stale balances/metrics can be displayed without a reliable freshness guarantee. No direct snapshot-to-server write-back path was found; this is a current stale-display risk, not a confirmed server-state overwrite.

**Preferred solution:** define a versioned, user-scoped snapshot envelope containing user ID, dataset/key, schema version, server revision/ETag, source timestamp, local save time, integrity hash and expiry policy. On load, verify identity, schema, hash and age; label stale data explicitly and never treat it as authoritative. Any future write-back must use server-side compare-and-swap against the recorded revision and require conflict review—never blind overwrite. Add Owner/user-controlled invalidation and non-destructive export before expiry.

**Alternative:** keep snapshots read-only and disable restoration/write-back entirely until the versioned envelope and conflict protocol are approved. If a snapshot is stale or belongs to another account, refuse to load it into the active account and preserve it in a quarantined namespace for owner review.

**Dependencies/resources:** Owner-approved offline snapshot policy; stable user ID; versioned schema registry; server revision/ETag contract; RE-300 account-scoped queue design; RE-299 offline reconciliation; data export/quarantine UI.

**Security/data implications:** do not delete existing snapshots during migration or account switching. Do not store bearer tokens or credentials in snapshot data. Preserve the distinction between cached, stale, verified-current and server-authoritative state. No snapshot or user data was accessed.

**Verification criteria:**
1. Snapshot created by User A cannot be loaded by User B.
2. Unknown schema version, invalid hash, malformed timestamp or expired snapshot is rejected/clearly marked.
3. Server revision mismatch results in stale/conflict status, never silent overwrite.
4. Same revision and schema produce deterministic load.
5. A future restore/write-back uses server compare-and-swap and returns conflict if newer server state exists.
6. Account logout/switch isolates snapshots without deleting them.
7. Snapshot byte/key quotas and expiry are enforced non-destructively.
8. Tests cover unavailable IndexedDB, malformed record, stale version, schema migration, account switch and crash/restart.

**Approval/status:** snapshot schema, retention and restore behavior require explicit Owner approval. Inspected; missing schema/server-version/freshness contract confirmed statically; app-level per-user key identified as a positive control; preferred/disabled-write-back alternatives designed; no live snapshot read/write or runtime test; not independently verified.

## Remediation register and cycle acceptance

- RE-302: inspected; snapshot helper lacks user scope, schema/server revision, freshness and expiry contract; versioned read-only snapshot design and disabled-write-back alternative documented; Owner approval required.
- RE-300 queue identity issue remains separate; RE-299 RECOIN offline reconciliation remains absent.
- No snapshot was read/written/deleted, no restore/sync/network operation occurred, and no source/state/database/Supabase/production change was made.
- **Exact next action:** Cycle 193 — audit offline queue and snapshot integration coverage, application startup behavior, stale-state indicators and UI messaging to determine whether users can mistake cached or missing data for current authoritative data. Read-only; do not load or alter stored snapshots.
- **Meaningful cycles completed:** 134
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** a distinct offline snapshot privacy/freshness weakness has root cause, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Current dormant status and absence of direct server overwrite are explicitly stated.


## Post-audit correction and supplementary finding — 7 December 2026

A subsequent cross-file integration review found that the original statement above saying no active `saveOfflineSnapshot()` / `loadOfflineSnapshot()` application call site was found is incorrect and is superseded. The active `src/App.tsx` source (blob `e8768b5032441361b394fa0307e70eda5b26eef1`) calls `saveOfflineSnapshot(`snapshot_${data.user.id}`, data)` after a successful online overview request and calls `loadOfflineSnapshot<EcosystemSnapshot>(`snapshot_${currentUser.id}`)` after an overview request fails. The current App caller therefore uses a per-user key; the helper/envelope still does not independently enforce user identity or validate the cached payload's user ID/schema. No real browser snapshot was accessed.

### Finding RE-303 — sign-out/account change does not isolate previous account's in-memory application state

**Root cause/evidence:** `src/App.tsx` `handleSignOut()` clears the bearer token, user and policies but leaves user-scoped data state (including RECOIN wallets/ledger, contributions, audit logs and other sector records) intact. The AuthGate success callback sets the next user and policies without clearing/gating those fields. The user effect starts asynchronous `loadEcosystem()`, and the response path applies overview data without a session-generation or expected-user check. A late response from an earlier account can therefore race with a later login. If the new request fails, the fallback does not comprehensively reset all old fields. This is a statically identified cross-account display risk; no browser reproduction or actual disclosure was performed.

**Preferred solution:** fence every account transition with a monotonically increasing session generation; clear or gate all user-scoped in-memory state before rendering the next account; apply online/cache data only when response and cached payload user IDs match the active session; discard late responses from prior generations; on 401 clear protected in-memory state. Preserve each user's persisted snapshot in its own namespace—do not delete it as a shortcut.

**Alternative:** unmount/remount the entire authenticated application subtree keyed by user ID and session generation, with server-response and cached-payload identity checks before hydration.

**Dependencies/resources:** Owner approval for authentication lifecycle/state changes; complete user-scoped state inventory; synthetic two-user delayed-response test harness.

**Security/data implications:** prevents another account from seeing prior account's RECOIN, audit or ecosystem state during loading/error transitions. Do not weaken server auth or delete existing user caches.

**Verification criteria:** User A loads private state, signs out, User B logs in; no A data is rendered before B hydration. Delay A's response until after B login and prove it cannot overwrite B. Repeat with offline/no-cache, malformed/mismatched cache and 401. Verify all state fields are gated and A's persisted cache remains preserved and inaccessible to B.

**Approval/status:** Owner approval required before implementation. Inspected; race/incomplete reset path confirmed statically; remedy and alternative designed; no source/state/cache/account change; no runtime test; not independently verified.

This supplementary finding is within Cycle 192's account-isolation/freshness scope and does not increase the cycle tally. See also `docs/OFFLINE_SNAPSHOT_FRESHNESS_AND_ACCOUNT_TRANSITION_AUDIT.md` for the expanded cross-file trace.