# Local Snapshot Account-Isolation and Authentication Transition Audit — Cycle 135

**Finding:** RE-225 — asynchronous ecosystem loading is not bound to the authenticated session generation. A response initiated under one account can still update React state after sign-out or a subsequent account sign-in; user-scoped cached snapshots are also restored into shared in-memory state without a current-session generation check. This creates a stale-session race and potential cross-account data exposure in a shared browser session.

## Objective

Trace active snapshot read/write keys, authentication transitions, sign-out, account switching and asynchronous restore behavior. This is a read-only source audit. No login, logout, cross-account access attempt, snapshot read/write, queue replay, user data mutation or database operation was performed.

## Evidence and root cause

- `src/App.tsx`, blob `e8768b5032441361b394fa0307e70eda5b26eef1`:
  - Lines 263–265 maintain `userRef` as a mutable reference to the current React user.
  - Lines 267–269 start `loadEcosystem()` with an authenticated `GET /api/ecosystem/overview`.
  - Lines 270 onward apply the response to shared application state, including `setUser(data.user)` and the ecosystem collections, without checking that the session/user which initiated the request is still current.
  - Lines 338–353 save the response to a user-qualified snapshot key `snapshot_<data.user.id>`.
  - Lines 356–410 handle request failure by reading the snapshot for `userRef.current`, which may be a different account from the one that initiated the failed request.
  - Lines 548–561 sign-out posts logout, clears the in-memory token, sets user and policies to null, but does not invalidate in-flight ecosystem requests or synchronously clear the in-memory ecosystem collections.
  - Lines 566–593 allow a newly authenticated user to be placed into state; the app's load effect runs after the user change, so the prior account's in-memory collections may remain rendered while the new account's request is pending.
  - Lines 603–646 render the desktop using the shared ecosystem state.
- `src/lib/api.ts`, blob `9af1c2914ab0182128e90ed08d8208b9acaed2b2`: `apiRequest` captures the current in-memory token into the request headers when invoked, but has no AbortSignal or session-generation parameter and does not guard response application.
- `src/components/AuthGate.tsx`, blob `95ddd11385f7f5ba41172dfbd048d36ae825df26`, lines 80–100: successful login sets the in-memory token and invokes `onAuthenticated`; there is no shared session epoch invalidation in this component.
- Snapshot keys are user-qualified at the inspected active call sites: `snapshot_<user.id>` in `src/App.tsx` and `window_state_<user.id>` in `src/components/desktop/DesktopEnvironment.tsx`. This is a useful namespace convention, but it does not protect shared React state from stale asynchronous responses.

**Root cause:** account identity is represented by mutable React state and a mutable ref, while asynchronous operations are not associated with an immutable identity/session generation. Clearing the token and user does not cancel or invalidate already-started promises. The old response can therefore race with logout or a new login and still apply its payload. The fallback path's use of the latest mutable `userRef.current` also loses the identity of the request that failed.

## Security and data impact

- Potentially displays account A's previously loaded in-memory records to account B after a quick account switch, until B's fetch replaces them.
- A still-pending request initiated for A may complete after logout or B's login and repopulate the application with A's response, including resetting `user` to A.
- A failed A request may consult the mutable current user ref and load B's snapshot into a stale operation's shared state, making outcome/order difficult to reason about.
- This is a client-side isolation and session lifecycle weakness; server-side authorization remains necessary and is not replaced by client guards.
- No actual cross-account disclosure, unauthorized server access, data corruption or incident was reproduced or observed.

## Remediation

**Preferred:** add a monotonically increasing authenticated-session generation (or opaque session instance ID) owned by the top-level auth state:
1. Increment/invalidate it synchronously before logout clears the token/user, and on every successful authentication/account transition.
2. At the start of every identity-bound load, capture the immutable user ID and generation. Apply the response, cached fallback, warnings and snapshot writes only if both still match the current authenticated session.
3. Never call `setUser(data.user)` from a request unless its captured identity and generation are still current and the response identity matches the expected user.
4. Add AbortController support to `apiRequest` and abort in-flight identity-bound requests on logout/account change; retain the generation check because abort is best-effort and a response may already have completed.
5. On auth transition, synchronously clear or quarantine all account-derived in-memory state before rendering the next account's desktop. Do not delete IndexedDB snapshots or offline mutations as a side effect.
6. Make cached fallback use the request's captured user ID and generation, not a mutable ref. Revalidate session generation after the IndexedDB read before applying cached data.
7. Audit the offline mutation queue before enabling multi-account use: `OfflineMutation` currently has no owner/account field, and `listOfflineMutations()` returns the whole queue. Ensure any mutation enqueue/replay path is account-bound and cannot replay one account's work under another account's token. No queue data should be cleared or replayed during this audit.

**Alternative:** if request cancellation cannot be introduced immediately, implement a centralized auth-transition epoch and response-application guard in `src/App.tsx` first. This prevents stale responses from mutating state even when network requests continue. Keep a strict per-user state boundary and hide/reset account-derived UI during transitions.

## Dependencies and approval

Owner approval is required before changing authentication/session lifecycle, API request contracts, queue schema or in-memory data reset behavior. Dependencies include a central auth-session coordinator, API abort support, identification of all identity-bound asynchronous operations, and an approved policy for pending offline mutations on logout/account switch. No SQL/Supabase migration or stored-snapshot deletion is required for the initial client-side fix.

## Measurable acceptance criteria

1. Start a delayed ecosystem request as user A, sign out, then resolve it: no A response field may update user, policy, collection, desktop or snapshot state after invalidation.
2. Sign in as B while A's request remains pending: resolve A and B in both possible orders; only B's current-generation response may be applied.
3. A delayed A request that fails after B signs in must not read or apply B's snapshot through the stale request path.
4. On account transition, no A-derived collection or desktop UI is rendered under B while B's data is loading.
5. Abort is attempted on transition, but generation checks still reject late results when abort loses the race.
6. Snapshot writes are permitted only for the captured authenticated identity and current generation; a stale response must not overwrite even its own user's latest snapshot.
7. Offline queue records are explicitly scoped to the authenticated account before any replay; cross-account queue replay tests must prove zero wrong-account submissions.
8. Server-side authorization tests remain passing; client-side guards must not be treated as an authorization substitute.
9. Existing per-user snapshots remain intact and readable by their rightful authenticated user; no logout cleanup deletes snapshots or queues.

## Mandatory fix-or-solution status

- **Root cause/evidence:** documented above from current main-branch source.
- **Immediate correction:** not applied; authentication/session transitions and API request behavior are security-sensitive and require Owner approval under the project's change boundary.
- **Actionable solution:** immutable session generation + request cancellation + guarded response/snapshot application + account-state reset/quarantine.
- **Alternative:** centralized generation guards first if API cancellation is deferred.
- **Containment:** do not attempt cross-account testing against live data; preserve server-side auth; avoid rapid multi-account use on a shared browser until the race is corrected and verified. Existing user-qualified snapshot keys are preserved.
- **Approval blocker:** Owner decision to authorize changes to auth lifecycle, client API contract, in-memory state transition behavior and offline queue account-binding schema.
- **Next action:** Owner review of the proposed session-generation guard. After approval, implement an isolated test harness with deferred promises and mock users before applying the guarded lifecycle to the application.
- **Verification:** static source inspection only. No runtime test, build, login/logout flow, cross-account access attempt or snapshot operation was executed.
- **Change boundary:** documentation only; no production source, IndexedDB contents, offline queue, SQL/Supabase, database, backup, permission, canonical root, descendant or RECOIN balance was changed.

**Cycle acceptance:** distinct session-generation/account-isolation defect with source evidence, root cause, technical remedy and alternative, security/data implications, dependencies, measurable acceptance tests, approval blocker and next action.
