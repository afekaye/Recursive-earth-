# Offline Snapshot Integration, Startup and User-Facing Status Audit

**Cycle:** 193  
**Scope:** actual snapshot helper call sites, startup/overview hydration, offline preference behavior, stale-state indicators, RECOIN offline messaging and test coverage.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `src/App.tsx`, `src/lib/offlineSync.ts`, `src/components/OverviewSectorsView.tsx`, `src/components/desktop/DesktopEnvironment.tsx`, `src/components/desktop/RecoinEconomyView.tsx`, `src/lib/api.ts`, and `tests/offlineSyncPersistence.test.ts`. No browser storage was read, no offline action was submitted, no account was changed, and no source/runtime/production state was modified.

## Correction to Cycle 192 evidence

Cycle 192's report stated that no active application call site for `saveOfflineSnapshot()` or `loadOfflineSnapshot()` was found. That statement is incorrect. The inspected `src/App.tsx` contains both active call sites:
- after a successful `/api/ecosystem/overview` request, it calls `saveOfflineSnapshot(`snapshot_${data.user.id}`, data)`;
- when the overview request fails, it calls `loadOfflineSnapshot<EcosystemSnapshot>(`snapshot_${currentUser.id}`)` and hydrates multiple UI state fields from the returned snapshot.

The current application therefore does use the snapshot helper. The per-user key is a positive control for the current App call site, although the generic helper/envelope itself does not enforce user binding or verify `cached.data.user.id`. The Cycle 192 no-call-site statement is superseded by this correction. No real snapshot was accessed.

The Cycle 192 report's main freshness/schema concern remains valid. The supplementary Cycle 192 account-transition review also identified that sign-out/authentication does not comprehensively clear/gate user-scoped in-memory state and that late overview responses are not session-generation fenced; see `docs/OFFLINE_SNAPSHOT_FRESHNESS_AND_ACCOUNT_TRANSITION_AUDIT.md`. That is supplementary evidence within Cycle 192, not a separately counted cycle.

## Positive controls confirmed

- Online overview data is used as the source for the current App state and is saved to the user-keyed local snapshot.
- Offline fallback reads a key derived from the current authenticated user ID.
- When the device reports offline and a snapshot is loaded, the application sets `saved_locally` and displays an offline-mode message.
- When no readable snapshot exists, the UI reports that no local snapshot is available and that reconnection is needed.
- RECOIN write handlers use server API requests and surface request errors; they do not claim that a failed network request was settled.
- Offline queue storage tests cover IndexedDB-unavailable behavior and deterministic ordering. No actual financial queue or transaction replay is tested.

## Finding RE-310 — offline desktop preference edits are optimistic in-memory changes, not durable local mutations

**Root cause:** `handleUpdatePreferences()` updates React state immediately, then returns early when `navigator.onLine` is false. It does not call `saveOfflineSnapshot()`, enqueue a mutation, or write the preference patch to IndexedDB. A subsequent reload loses the optimistic preference change. The UI can therefore show a preference change that was never durably saved.

**Impact/evidence:** users can change desktop preferences while offline and see the change applied in the current session, but the change is not durable and disappears after reload/restart. This is a functional offline-first gap. The issue is distinct from RE-299: it affects ordinary local desktop preference persistence, not RECOIN settlement.

**Preferred solution:** implement a small, versioned, actor-scoped preference draft/outbox. Persist the preference patch and base preference revision in IndexedDB before displaying it as “saved locally”; distinguish “applied in this session” from “durably saved locally” and “synced to server”. On reconnect, use a preference-specific allowlisted endpoint with actor binding, stable operation ID and revision-aware conflict handling. If durable local persistence fails, revert the optimistic state or clearly mark it unsaved.

**Alternative:** disable preference editing while offline and show a clear “requires connection” message until durable local preference storage and reconciliation are approved. This is safer than presenting transient React state as saved.

**Dependencies/resources:** Owner-approved preference offline semantics; preference revision contract; actor-scoped queue from RE-300; existing IndexedDB error handling; UI status language; tests for quota/storage failure and restart.

**Security/data implications:** preference changes must remain scoped to the authenticated user. Do not write another user's preferences or silently overwrite newer server preferences. Preserve any future queued preference record on logout/account switch; do not store credentials or tokens in it.

**Verification criteria:** offline preference change is either durably stored and survives reload or is rejected/marked unsaved; quota/unavailable storage does not claim success; reconnect applies only the same user's patch; concurrent server changes produce conflict review; server acknowledgement is required before “synced”; sign-out/account-switch does not leak or replay preferences across users.

**Approval/status:** offline preference persistence and reconciliation require Owner approval before implementation. Inspected; optimistic-only path confirmed statically; preferred durable outbox and safe disabled-edit alternative designed; no source/state/cache change; no runtime test; not independently verified.

## Finding RE-311 — offline status messaging overstates local mutation durability and does not contextualize cached RECOIN data

**Root cause:** the desktop connectivity control's offline tooltip says “Offline snapshot active — local mutations saved locally”, although the inspected App does not import/call `enqueueOfflineMutation()` and the preference handler above does not persist offline changes. The RECOIN window receives neither `isOnline`, `syncStatus` nor `lastSyncedAt`; its balance and transaction panels can display cached state without a local freshness label, while contribution/value/transfer/Owner-policy controls remain enabled except for their ordinary `busy`/balance conditions. Their handlers issue direct API requests and only show an error after the attempt. In addition, when `navigator.onLine` is true but the overview API fails, App may hydrate a cached snapshot and set `retry_required` without a clear banner that the displayed data came from cache. The overview card reports “Link Online” from `navigator.onLine` and renders only the time-of-day for `lastSyncedAt`.

**Impact/evidence:** users may infer that offline changes are durably queued when they are not, or treat a cached RECOIN balance as current while the server is unreachable. The global status badge helps, but the contextual RECOIN window does not identify cached/stale financial data or explain that writes are online-only. This is a user-facing correctness and trust issue, not evidence of a completed offline financial operation.

**Preferred solution:** make the UI status source explicit and consistent:
1. Replace “local mutations saved locally” with wording derived from an actually verified durable queue count and successful IndexedDB write receipts.
2. Pass connectivity, API health, snapshot source, snapshot age and sync status into RECOIN views.
3. Display “Cached balance — last server verification [full date/time]” when the view is backed by a local snapshot; never label it spendable/settled authority.
4. Disable financial writes while offline or when server health is unavailable until the dedicated RECOIN outbox is Owner-approved and implemented. Explain that the action was not submitted; retain the user's form as an unsaved draft only if that behavior is explicitly supported.
5. If an API request fails while `navigator.onLine` is true, surface “server unavailable; showing cached data” rather than only a generic retry status.
6. Show full date, time and age, not only local time-of-day. Do not infer server availability from `navigator.onLine` alone.

**Alternative:** until the UI is updated, make RECOIN financial controls read-only whenever current server data is not verified, and show one clear global banner that cached values may be stale and no offline transaction will be queued or settled.

**Dependencies/resources:** Owner approval for financial UI states and offline action policy; authoritative server-health state; cache provenance/age envelope from RE-302; RE-299 financial outbox remains a separate prerequisite; accessibility and mobile-layout review.

**Security and data-preservation implications:** never treat a cached balance as a live spendable balance; never claim an offline action is queued or settled without a durable operation record and server receipt; preserve form inputs without creating an implicit financial commitment; keep all Owner and consent gates intact.

**Verification criteria:** simulate device offline and server-unavailable-but-network-online separately; assert the UI identifies the correct source/status; cached RECOIN balance displays full last-verified date/time and stale label; financial controls are disabled or explicitly online-only; no failed API request is shown as queued/settled; local mutation messaging appears only after a durable write receipt; test screen-reader labels and mobile layout; test fresh online data clears stale indicators only after server response.

**Approval/status:** financial UI and offline preference behavior require Owner approval before source changes. Inspected; status/messaging mismatch confirmed statically; preferred and safe interim alternatives designed; no source/state/financial/cache/database/Supabase change; no runtime tests; not independently verified.

## Revalidation — existing findings, not new IDs

- **RE-299:** no dedicated RECOIN outbox/reconciliation path; direct API requests remain online-only.
- **RE-300/301:** generic queue actor isolation, validation, size and corruption recovery remain open; no active enqueue call site was found in the inspected App/Desktop/Recoin integration.
- **RE-302:** snapshot identity/version/freshness contract remains open; current App uses a per-user key but does not validate the cached payload identity or schema.
- **RE-303:** account-transition in-memory state reset and late-response fencing remains open.
- The Cycle 192 “no active snapshot call site” statement is corrected above. No actual cache or user data was accessed.

## Remediation register and cycle acceptance

- RE-310: inspected; offline preference update is optimistic-only and not durable; durable actor-scoped preference outbox and disabled-edit alternative documented; Owner approval required.
- RE-311: inspected; offline mutation tooltip and RECOIN cached-data context are insufficient; truthful status, cached balance labeling and online-only interim controls documented; Owner approval required.
- RE-299 through RE-303 revalidated without duplicate IDs.
- No browser cache, user account, queue, wallet, ledger, source state, database/Supabase or production operation occurred; no runtime tests were run.
- **Exact next action:** Cycle 194 — audit local offline snapshot confidentiality, at-rest protection, shared-device exposure, retention and user-consent controls. Read-only; do not inspect real browser storage or alter cached records.

**Meaningful cycles completed:** 135  
**Target:** 500  
**Last verified documentation checkpoint:** pending commit and ledger update.

**Cycle acceptance:** two distinct offline UX/durability defects have root causes, source evidence, preferred and alternative solutions, dependencies, security/data implications, Owner approval status and measurable verification criteria. Existing snapshot/RECOIN/queue issues are revalidated, not recounted.


> **Supplemental record:** This document is an uncounted Cycle 193 supplement. The canonical Cycle 193 report is `docs/OFFLINE_INTEGRATION_AND_STALE_DATA_AUDIT.md`. Its findings are now numbered RE-310 (offline preference changes are not durable) and RE-311 (offline status/RECOIN context is misleading). Descendant create/evolve queue integration is active; no claim that the entire offline queue is unused is made.
