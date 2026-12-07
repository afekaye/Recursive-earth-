# Offline Queue and Snapshot Application-Integration Verification

**Cycle:** 193  
**Scope:** verify actual queue/snapshot call sites, reconnect execution identity, logout/account-switch behavior, stale snapshot presentation and UI sync messaging.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** traced `DescendantForgeView` enqueue calls through `App.tsx` queue loading/reconciliation, online event, sign-out, `DesktopEnvironment` status UI and `OverviewSectorsView` snapshot indicator. No real queue item or snapshot was read; no account, network state, sync or production operation was changed.

## Positive controls confirmed

- The App saves ecosystem snapshots using `snapshot_<user.id>` and loads them using the currently authenticated user's ID. This is an effective caller-level per-user key, although the generic snapshot helper does not enforce identity itself.
- Desktop window-state snapshots use `window_state_<user.id>`; writes are serialized by a local revision queue so an older in-flight write cannot become the final snapshot.
- `restoreDesktopWindowSnapshot()` validates desktop window state before applying it; invalid/unavailable snapshots are left untouched.
- When the browser is offline and an ecosystem snapshot is loaded, the App displays an explicit banner: “Offline mode active: reading authorized local snapshot.”
- The sync status indicator can show `Retry Required` and `Conflict Review`.
- Offline queue integration is active for descendant create/evolve only. It is not an RECOIN financial queue.

## Correction to Cycle 191 / RE-300 — queue integration is active, not latent

The earlier Cycle 191 report incorrectly stated that no active enqueue call site was found. The repository trace now confirms:
- `DescendantForgeView` calls `enqueueOfflineMutation()` for offline descendant creation and evolution.
- The mutation record contains no creator/user ID.
- `App.tsx` calls `listOfflineMutations()` without a user filter and loads all entries when a user session is present.
- On browser `online`, the App automatically calls `handleSyncReconcile()`, which submits the entire queue using the currently active authentication token.
- `handleSignOut()` clears the auth token/user state but does not isolate, quarantine or clear the queue.
- The server reconciliation route executes mutations as the current authenticated actor and has no original-creator field to compare.

**RE-300 status update:** this is an active cross-account execution/misattribution risk in the code path, not merely a future design risk. If User A queues a mutation, signs out, and User B signs in before reconnect, the shared queue can be loaded and submitted under User B's authority when sync is triggered. A higher-privilege account could unintentionally execute a queued mutation created by a lower-privilege account. No live queue contents were inspected, so no claim is made that this sequence has occurred in the user's browser.

**Required resolution remains:** bind every queue item to immutable creator identity, namespace/filter by user, verify the same actor server-side, and preserve-but-isolate previous users' queues on sign-out/account switch. Do not delete queued work.

## Correction to Cycle 192 / RE-302 — snapshots are actively integrated and app-level keys are user-scoped

The earlier Cycle 192 report incorrectly described the snapshot helper as unintegrated. The App actively:
- saves a successful ecosystem response to `snapshot_<user.id>`;
- loads that snapshot for the currently authenticated user after API failure;
- restores cached sectors, descendants, RECOIN state, wallet list, LOVE contributions, value registry, ULVEES exchanges, economic intelligence and other ecosystem views into React state.

The per-user key mitigates direct cross-account snapshot loading in the current App. The generic record still lacks an embedded user ID, schema version, server revision, hash, maximum age and expiry. No direct snapshot-to-server write-back path was found; this is a stale-display risk, not a confirmed server-state overwrite.

## Finding RE-303 — stale ecosystem/RECOIN snapshot can be displayed without a reliable age or authoritative-state indicator

**Root cause:** on any ecosystem API failure other than 401, `loadEcosystem()` attempts to load the user's cached snapshot and populates the UI, including RECOIN wallet balances and economy overview. The cached `saved_at` is stored as `lastSyncedAt`, but `OverviewSectorsView` displays only `toLocaleTimeString()` (time of day, not date or age). Its status label uses browser `isOnline`, not API synchronization success; if the browser is online but the server request fails, it can display “Link Online” while cached data is shown. The top sync status may separately say `Retry Required`, but the overview panel does not clearly state that its data is cached/stale. No max-age or server revision comparison is applied.

**Impact/evidence:** users may see stale wallet balances, economy totals or governance data while the overview panel says “Link Online” and shows only a time such as 10:30 AM. The actual API failure sets `Retry Required`, which is a positive signal, but the separate overview panel can still mislead. A very old snapshot can remain displayable indefinitely. Financial actions still go through server APIs, so the inspected path does not itself permit an offline transfer or overwrite server state; the risk is decision-making from stale displayed data.

**Preferred solution:** add a distinct data-authority state to the snapshot envelope and UI: `server_current`, `cached_offline`, `cached_api_error`, `stale`, `expired`, `unavailable`. Show full date/time, age and source revision. Set a maximum age per dataset; RECOIN balances should be marked “cached/unconfirmed” and not represented as current or spendable when stale. When browser is online but API fails, replace “Link Online” with “Server Sync Failed — Showing Cached Data”. Do not silently clear valid cached data.

**Alternative:** allow cached view only in an explicit offline/read-only mode. If the browser is online and API fetch fails, display a clear stale-data warning and require a user acknowledgement before showing cached financial values.

**Dependencies/resources:** RE-302 versioned snapshot envelope; wallet/ledger revision from RE-299; sync status contract; Owner-approved dataset-specific TTL; UI accessibility/localization.

**Security/data implications:** preserve per-user snapshot keys and do not expose another user's snapshot. Do not permit cached data to authorize transfers, rewards, permission changes or other mutations. No live cache was loaded or changed.

**Verification criteria:** simulate browser offline, server 500, timeout and stale revision; cached state always carries visible cached/stale status and full age; “Link Online” is never shown as proof of server data freshness after API failure; RECOIN controls remain server-authoritative; per-user snapshot isolation remains intact; expired snapshots are not silently treated as current; no snapshot is written back to server without compare-and-swap.

**Approval/status:** UI state/TTL contract requires Owner approval. Inspected; stale snapshot display behavior confirmed statically; preferred/read-only alternatives designed; no source/snapshot/runtime changes; not independently verified.

## Cycle acceptance and corrections

- RE-300: active queue integration confirmed; prior latent classification corrected; no live queue contents inspected.
- RE-302: active snapshot integration confirmed; per-user caller key recorded as a positive control; version/freshness gap remains.
- RE-303: inspected; cached financial data can be shown with insufficient age/authority indication; solution designed; Owner approval required.
- RE-299 remains: RECOIN itself is not queued/reconciled offline.
- No queue, snapshot, account, token, source, state, database/Supabase or production operation occurred.
- **Exact next action:** Cycle 194 — audit descendant offline mutation actor authorization, server revision semantics, automatic reconnect retry behavior, conflict handling and whether a queued mutation can be applied after the creator's permissions change. Read-only; do not enqueue or replay mutations.
- **Meaningful cycles completed:** 134
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** a distinct stale-data presentation weakness is documented, and two prior offline findings are corrected with direct call-site evidence. Active versus latent behavior and the absence of direct snapshot server overwrite are explicitly distinguished.


## Supplementary findings — Cycle 193 (no additional cycle count)

### RE-318 — offline desktop preference changes are optimistic-only, not durably saved

`handleUpdatePreferences()` updates React state, then returns immediately when `navigator.onLine` is false. It does not write a durable local preference record or enqueue the patch. A reload loses the apparent change. Preferred solution: Owner-approved actor-scoped preference outbox with revision-aware reconciliation; safe alternative: disable offline preference edits and label them unsaved. Verify persistence across reload, storage failure behavior, account isolation and conflict handling. No code or preference data was changed.

### RE-319 — offline status and RECOIN controls do not accurately communicate mutation coverage

The desktop tooltip says “local mutations saved locally”, but the active offline queue is limited to descendant create/evolve operations. Desktop preference updates are not queued, and `RecoinEconomyView` receives no connectivity/cache-age props; contribution, value-registration, transfer and Owner-policy controls remain enabled and fail only after a direct API request. Preferred solution: derive “saved locally” only from a verified durable queue receipt; pass connectivity/cache provenance into RECOIN; label cached balances and mark financial writes online-only until RE-299's approved outbox exists. Safe alternative: disable those writes offline and show a clear explanation. The API-error cached-source indicator issue is already RE-303 and is not recounted. Owner approval required for UI/financial-state changes. No transaction was attempted.

**Evidence:** `src/App.tsx` blob `e8768b5032441361b394fa0307e70eda5b26eef1`; `src/components/desktop/DesktopEnvironment.tsx` blob `edf0466e844272e5d5706a2acba6a3163c30c905`; `src/components/desktop/RecoinEconomyView.tsx` blob `0f6d16cdcbd5d0da52a48eece3613b4e290c9aa8`; `src/components/DescendantForgeView.tsx` blob `643ebae0148ed8e9a3fbdbccd37faa23fd746d85`.

**Status:** statically inspected; solutions and safe alternatives documented; no source/state/queue/financial/cache change; no runtime tests. These supplementary findings do not change the Cycle 193 tally.
