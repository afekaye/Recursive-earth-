# Recursive Earth — Offline Mutation Queue, User Isolation and Replay Audit

**Cycle:** 106  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only browser/server source audit. No live browser storage, user queue, production sync or data was accessed or changed.

## 1. Evidence inspected

- `src/lib/offlineSync.ts`, blob `5c2e9fcdde96cc8904ac60a535406dcec0709e8f`: one IndexedDB database named `recursive_earth_offline_v1`; snapshots keyed by arbitrary key; mutation queue keyed only by mutation `id`; list returns the entire queue; enqueue/update use `put`; no user partition or owner field in this module.
- `src/types/recursiveEarth.ts`, blob `63d8080a99b1c85dc54f77008f1e11fa5ac2f216`: `OfflineMutation` has id, transaction_id, base_revision, retry_count, last_error, status, endpoint, method, payload, created_at and label; no originating user ID or account namespace.
- `src/App.tsx`, blob `e8768b5032441361b394fa0307e70eda5b26eef1`: refresh loads all queue entries without filtering; sync submits the full queue under the currently authenticated Bearer token; sign-out clears token/user but leaves the global queue; preference update is optimistic in memory and returns immediately while offline.
- `src/components/DescendantForgeView.tsx`, blob `643ebae0148ed8e9a3fbdbccd37faa23fd746d85`: offline create/evolve entries receive random IDs and revision, but do not store the originating user ID. Online create/evolve requests do not first persist a stable idempotency operation or automatically enqueue on a network failure.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`: `reconcileOfflineMutations` applies only descendant create/evolve POST operations; it uses a global `processed_tx_ids` list truncated to 2,000 and attributes all operations to the currently authenticated actor.
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`: `POST /api/sync/reconcile` authenticates the current user and passes all submitted mutations to the store.
- `tests/offlineSyncPersistence.test.ts`, blob `8d398eaf53339da1e6b9b3563e7e0835b6cf1dea`: two tests cover unavailable IndexedDB and sort order. They do not exercise a real IndexedDB transaction, account switching, queue persistence/restart, online request ambiguity, replay, or server reconciliation.

## 2. RE-154 — Offline queue is not bound to the originating user/account

### Root cause and evidence

The IndexedDB mutation store is global to the browser origin and stores each mutation by its random ID. `OfflineMutation` has no `owner_user_id`/account namespace. `App.refreshOfflineQueue()` calls `listOfflineMutations()` without a user filter, and `handleSyncReconcile()` submits every entry under whichever user's current Bearer token is active. `DescendantForgeView` receives a `user` prop but does not include that identity in queued entries. Sign-out does not partition or quarantine pending mutations.

### Impact

If User A queues a descendant create/evolve operation offline, then signs out and User B signs in on the same browser profile, the application can submit User A's pending payload under User B's authenticated identity. The server will attribute and authorize it as User B. This can cause incorrect ownership/provenance, unexpected permission outcomes or cross-account disclosure of queued payloads. No actual cross-user replay was executed.

### Solution

Bind every offline mutation to the immutable server-issued user ID and account namespace at creation. Store queue entries under per-user IndexedDB keys/object stores and make `listOfflineMutations(userId)` return only that user's queue. Before submission, compare each mutation owner to the authenticated server user; reject/quarantine mismatches without replay. Legacy unbound entries must be held for explicit Owner/user review, never automatically attributed to the first subsequent login. Keep snapshots and queues consistently partitioned.

### Alternative

Use a separate IndexedDB database per user ID, with a versioned migration that quarantines the existing global queue. This provides stronger logical separation but still is not a security boundary against same-origin malicious script; browser profile/device access remains shared.

### Dependencies/security/data implications

Requires a versioned queue schema, user ID binding from trusted application state, migration/quarantine handling and tests for sign-out/account-switch behavior. Never trust a client-supplied actor ID as authorization; server identity must come from the authenticated session. Do not delete old queue entries during migration.

### Verification

Queue distinct mutations as User A, sign out, sign in as User B and reconnect. Assert B never sees, submits, clears or changes A's queue. Re-authenticate as A and verify A's entries remain intact. Test Owner/non-Owner switches, suspended/revoked account, legacy unbound entries, same mutation ID under two accounts and restart between sign-out and sign-in.

**Approval:** queue schema, identity and server replay contract changes require Owner review. No code changed.  
**Exact next action:** design a per-user queue namespace and a safe quarantine/migration for existing unbound entries.

## 3. RE-155 — Desktop preference edits are not durably queued while offline

### Root cause and evidence

`handleUpdatePreferences` applies an optimistic React state update, then returns immediately if `navigator.onLine` is false. It does not call `enqueueOfflineMutation` or `saveOfflineSnapshot`. When online, a failed PATCH is caught and ignored; the optimistic value remains in UI but is not queued for retry. The general snapshot save occurs during successful ecosystem loading, not at the moment of this preference edit.

### Impact

A preference change made offline, or an online PATCH that fails after the optimistic update, can appear to have succeeded but disappear after refresh/restart and never reach the server. This contradicts the expected offline-first durable queue behavior for desktop preferences.

### Solution

Create a user-bound preference mutation with stable operation ID, base revision and payload; persist it before showing “saved locally”. Replay through an explicitly allowed, authenticated server endpoint with idempotency and conflict policy. If IndexedDB write fails, revert or clearly mark the change unsaved; never display a durable-save status. For online requests, persist the operation ID before sending so an ambiguous response can be retried with the same key.

### Alternative

For low-risk preferences only, write a user-scoped durable local snapshot and reconcile a versioned preference patch after reconnect. This still needs conflict handling and a stable operation ID.

### Dependencies/security/data implications

User-bound queue from RE-154, preference version/revision, server allowlist, persistence result handling and UI status distinction. Do not merge preference changes across users.

### Verification

Test offline preference edit, IndexedDB failure/quota, online network loss before request, server commit with lost response, duplicate replay, account switch and reload. Confirm UI distinguishes pending/local-only from server-committed.

**Approval:** offline preference behavior and API changes require Owner review. No code changed.  
**Exact next action:** include preferences in the user-bound outbox design with explicit local-save and server-commit states.

## 4. RE-156 — Rejected unauthorized mutations are treated as retryable forever

### Root cause and evidence

The server returns `rejected_unauthorized` when a mutation endpoint is unsupported or the operation is rejected by policy. In `App.handleSyncReconcile()`, only `applied` and `already_applied_idempotent` are cleared, and only `conflict_review` receives its own state. Every other result, including `rejected_unauthorized`, is updated to `retry_required`. The `OfflineMutation.status` type has no terminal rejected state.

### Impact

A permanently unauthorized or unsupported mutation can remain in the queue and be retried on every reconnect, while the user cannot distinguish a policy rejection from a transient transport error. This can create repeated requests and misleading “retry required” status.

### Solution

Add an explicit terminal `rejected_unauthorized`/needs-user-action state with the server reason, preserve the mutation and payload for review, and exclude terminal rejections from automatic replay. Provide an authorized resolution path (edit, discard with confirmation, or request Owner review) that preserves an audit record. Retry only transient errors and eligible conflict resolutions.

### Alternative

Keep a separate immutable rejected-mutation archive and remove the item from the active retry queue only after verified archival and user acknowledgement.

### Dependencies/security/data implications

Versioned status enum, UI review workflow, audit event and clear policy for user-confirmed discard. Never silently delete a rejected mutation or retry it as a different user.

### Verification

Test unsupported endpoint, revoked permission, malformed payload, transient 5xx, conflict and auth expiry. Assert permanent rejection is not auto-retried, transient failure is retried, and user data remains available for review.

**Approval:** queue lifecycle and user-resolution UI changes require Owner review. No code changed.  
**Exact next action:** define terminal queue statuses and retry eligibility rules.

## 5. RE-157 — Online-to-offline transition can leave an ambiguous operation without a durable retry key

### Root cause and evidence

`DescendantForgeView` queues a mutation only when `isOnline` is already false before submission. If the browser reports online, it sends a normal POST. On network failure it displays an error and does not enqueue a stable transaction ID. The server route does not receive a stable operation ID for the normal online request. A server commit followed by a lost response is therefore indistinguishable in the client from a request that never committed.

### Impact

The user may retry manually with a new request, creating a second operation or an inconsistent evolution attempt. The offline queue's stable `transaction_id` does not cover the online path, so online and offline retries do not share one idempotency contract.

### Solution

Generate one operation ID before either online or offline submission and persist the operation to the user-bound outbox first. Send that same ID and canonical payload hash on the online request; on a network ambiguity, retain the same queue entry and retry with the same key. Server returns the original durable receipt for same-key/same-payload and rejects same-key/different-payload or different actor.

### Alternative

Use a server-issued operation receipt before applying the mutation, followed by an explicit commit/status query. This is more complex and still requires durable idempotency.

### Dependencies/security/data implications

RE-060/073 durable commit receipt, RE-075 permanent idempotency, RE-154 user-bound queue, canonical payload hashing and transaction-safe server persistence. Do not treat an HTTP timeout as proof of failure or success.

### Verification

Inject disconnect before request, after server receive, during persistence, after durable commit before response and during response delivery. Retry with same key and confirm exactly one state transition and a stable receipt. Test actor/payload mismatch and process restart.

**Approval:** API transaction semantics and persistence changes require Owner approval. No code changed.  
**Exact next action:** define one shared online/offline operation envelope and receipt contract.

## 6. RE-158 — Existing offline tests do not verify real queue durability or replay invariants

### Root cause and evidence

The current offline persistence test file has two cases: IndexedDB unavailable behavior and sort order. It does not use a real/fake IndexedDB implementation to test transaction completion, queue insert/update/delete, account partitioning, restart, quota failure, concurrent enqueue, server replay, idempotency retention or partial reconciliation. The tests do not exercise the above findings.

### Solution

Add isolated browser-storage integration tests with a deterministic IndexedDB test adapter, plus server reconciliation tests using temporary store files. Cover user partitioning, storage transaction failure, restart, operation receipt/idempotency, conflict and rejection states, lost-response replay and account switching. Keep all fixtures synthetic and isolated from production data.

### Alternative

Use Playwright with isolated browser contexts and a temporary test server for end-to-end offline/online transitions, supplemented by fast unit tests for queue logic.

### Dependencies/security/data implications

Test-only IndexedDB adapter or browser automation, temporary state/backup roots, deterministic network fault injection and CI integration. Never point tests at the real Recursive Earth state file, Supabase project or production account.

### Verification

Run the existing offline test file plus the new queue integration suite; report exact command, interpreter/runtime versions, test count and pass/fail. Include a test proving no real project file, database or network endpoint is touched.

**Approval:** test-only isolated harness and CI integration may be proposed; no workflow or test code changed in this cycle.  
**Exact next action:** create a synthetic user-partitioned queue fixture and fault-injection test plan before implementation.

## 7. Cycle acceptance and preservation

Read-only source/test inspection. No IndexedDB database, live user queue, real user data, API, production sync, database, backup, permission, canonical root or protected descendant was accessed or changed. No tests run.

RE-154–RE-158 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Existing queue storage failure reporting, deterministic ordering, server authorization and conflict states are preserved as positive controls. RE-075's bounded 2,000-ID dedupe limitation remains separately open.

**Next cycle:** Cycle 107 — inspect server-side offline mutation authorization, descendant creation/evolution invariants and atomic persistence failure paths; ensure batch replay cannot partially commit or report false success. No live mutations.
