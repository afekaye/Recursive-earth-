# Recursive Earth — Offline Mutation Account Ownership and Replay Boundary Audit

**Cycle:** 154  
**Main baseline:** `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Documentation branch:** `docs/recursive-earth-500-cycle-ledger-2026-12-06`  
**Scope:** read-only trace of active offline mutation producers, IndexedDB storage, client replay, authenticated server actor and idempotency state. No queue contents were accessed, replayed, cleared or changed.

## 1. Finding

**RE-241 — Offline mutations are not bound to their originating account before replay.**

The browser stores one shared mutation queue. Queue records contain no actor/account identifier. On replay, the server applies each operation using whichever account is authenticated at that time. The server's idempotency set is also global rather than actor- and payload-scoped.

This is an identity/integrity boundary issue. It is distinct from RE-225 (stale in-flight responses during account transitions) and related to RE-061 (idempotency receipt durability and scope).

## 2. Evidence and complete active call path

### Producers

- `src/components/DescendantForgeView.tsx`, blob `643ebae0148ed8e9a3fbdbccd37faa23fd746d85`, contains the two active `enqueueOfflineMutation` call sites:
  - create: stores a random `id` and `transaction_id`, base revision, endpoint `/api/descendants`, POST, payload, timestamp and label;
  - evolve: stores the same metadata for `/api/descendants/:id/evolve`.
- The component receives the current `user` prop, but neither queued record includes `user.id` or an immutable originating actor/session binding.
- The `OfflineMutation` interface in `src/types/recursiveEarth.ts`, blob `63d8080a99b1c85dc54f77008f1e11fa5ac2f216`, contains id, optional transaction_id/base_revision/retry metadata, endpoint, method, payload, created_at and label; it has no owner/account field.

### Storage

- `src/lib/offlineSync.ts`, blob `5c2e9fcdde96cc8904ac60a535406dcec0709e8f`, opens one IndexedDB database `recursive_earth_offline_v1`, version 1, and one `mutation_queue` object store keyed only by `id`.
- `enqueueOfflineMutation` stores the supplied record unchanged. `listOfflineMutations` returns the entire queue; `updateOfflineMutation` and `clearOfflineMutation` address records only by mutation ID. There is no per-account filter or compound key.
- No queue-clear operation is performed by the inspected sign-out handler. Existing entries therefore persist across sign-out, which preserves data but leaves the queue unpartitioned.

### Replay and sign-out

- `src/App.tsx`, blob `e8768b5032441361b394fa0307e70eda5b26eef1`, loads the entire queue through `listOfflineMutations()`.
- `handleSyncReconcile` sends all returned entries to `POST /api/sync/reconcile`; `apiRequest` attaches the token currently held in memory. On success it clears entries marked `applied` or `already_applied_idempotent`, and updates other entries by ID.
- The sign-out handler clears the in-memory auth token and user state but does not assign, partition or quarantine pending mutations.
- Thus, if account A queues an operation, signs out, and account B signs in on the same browser profile, the next replay can submit A's still-present record with B's current bearer token. No cross-account incident was reproduced.

### Server actor and idempotency

- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`, protects `POST /api/sync/reconcile` with `requireAuth` and passes the currently authenticated `req.authUser` to `store.reconcileOfflineMutations(mutations, user)`.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`, accepts that current actor and invokes `createDescendant(..., actor)` or `evolveDescendantVersion(..., actor)`. It does not compare the mutation with an originating actor field because none exists.
- The create path attributes descendant creation, creator metadata and its positive-creation RECOIN award to the actor passed at replay time. A replay under B can therefore be attributed to B rather than the user who queued it, if B passes current server policy. Evolution is checked against the current actor and the descendant's owner.
- The same store keeps `processed_tx_ids` as a shared state-level string array. Reconciliation checks whether `transaction_id` is already present before evaluating the requested operation; the key is not bound to actor or canonical payload. The list is truncated to 2,000 entries after successful operations. This overlaps the already tracked RE-061 idempotency/history concern and is not counted as a separate finding here.
- Existing WS-2.3 tests in `ws1_ws2_hardening.test.ts`, blob `7cf1b90aea6643c3f66468e8c3c8f52ebb370eb8`, test replay and restart using the same Owner actor. The inspected tests do not cover account A queueing then account B replaying, cross-actor transaction-ID reuse, or owner/payload-bound receipts.

## 3. Root cause and impact

The queue is treated as browser-global work rather than account-owned pending intent. The server authenticates the request but authenticates only the current caller; it has no verifiable evidence of the account that originated each queued operation.

Possible consequences include:
- a queued creation being created under a different user's identity, with its creator/ownership attribution and any associated reward attributed to that current user;
- an evolution being evaluated under a different user's permissions and rejected or accepted according to that user's authority rather than the originating user's authority;
- a rejected operation remaining in retry state because the client treats non-applied outcomes as retryable;
- a reused transaction ID from another actor being treated as already applied, causing the current client's queue entry to be cleared without an actor/payload-matched receipt.

No actual cross-account replay, unauthorized mutation, RECOIN misattribution or duplicate transaction was observed. These are code-path risks, not incident claims.

## 4. Preferred resolution

After Owner approval for queue schema and replay contract changes:

1. Introduce an account-scoped queue record and storage partition. The client must bind an entry to the authenticated account at creation; the server must independently verify that binding against the authenticated actor. Client-supplied identity alone is not a trust anchor.
2. Preserve all existing untagged entries. Treat legacy records without a trustworthy origin as **unattributed / manual review required**; never silently assign them to whichever account next signs in.
3. At login and before replay, list only records associated with the authenticated account. On sign-out, preserve records but detach them from the active UI and prevent replay until the matching account returns.
4. Bind idempotency receipts to authenticated actor ID, stable transaction ID and a canonical hash of method, endpoint and payload. Same actor + same key + same payload may return the prior receipt; same key with a different actor or payload must be rejected as a conflict, not reported as already applied.
5. For stronger protection against a modified browser forging an origin field, use short-lived, server-issued, narrowly scoped offline operation grants (actor, permitted operation, target/scope, payload constraints, revision and expiry) or prohibit offline replay for operations that cannot be safely authorized without a fresh server decision.
6. Clear a queue item only after the server returns a durable receipt that matches its account, transaction ID and payload hash. Preserve ambiguous, unattributed and mismatched items for explicit review.

## 5. Alternative if secure offline grants are not yet available

Keep the queue and all existing records intact, but block automatic replay of untagged legacy entries and disable new offline create/evolve queueing until the account-bound contract is approved. Require those operations to be online and authenticated. This reduces offline functionality but avoids silently executing one account's intent as another account.

## 6. Measurable acceptance criteria

- Account A queues create and evolve operations, signs out, and account B signs in: A's entries are not shown as B's work, not transmitted with B's token, and remain preserved.
- Account A signs back in: only A's entries become eligible for replay and the operation is attributed to A.
- Server rejects actor mismatch and invalid/expired offline grants; ordinary live authorization checks remain enforced.
- Same transaction ID + same actor + same canonical payload is idempotent across restart; same ID with another actor or different payload is a conflict/rejection and never clears the wrong queue item.
- Creation ownership, creator audit fields and any reward recipient match the verified originating actor.
- Evolution of another user's descendant remains denied unless the current authenticated actor independently has authority.
- Legacy entries without trusted origin remain preserved and visibly quarantined for review; no migration deletes or auto-assigns them.
- Tests cover sign-out/sign-in, two accounts in one browser database, offline/online transitions, duplicate/reordered responses, persistence failure and restart.
- Existing offline ordering, revision-conflict, persistence-failure and Owner authorization tests continue to pass.

## 7. Approval and status

**Status:** identified; active producer/storage/replay/server path inspected; root cause and impact documented; preferred and reduced-functionality alternatives specified; no queue accessed or changed; no replay, test, build or runtime request performed; not independently verified.

**Approval required:** Owner approval for queue schema, account/session binding, legacy-record quarantine, offline capability grants, idempotency receipt semantics and any source/API changes. No SQL/Supabase changes or deployment are included.

**Cross-references:** RE-225 (in-flight account transition state), RE-061 (idempotency/history scope), RE-239/RE-240 (server error handling). These remain separate findings.

**Exact next action:** prepare a minimal account-isolation design and test matrix for review; do not migrate or mutate existing queue entries until the Owner approves the data-preserving schema and legacy-entry handling.
