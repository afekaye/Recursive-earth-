# RECOIN Offline Synchronization and Conflict-Reconciliation Gap Audit

**Cycle:** 190  
**Scope:** offline RECOIN wallet/ledger mutation queue, reconnect reconciliation, idempotency, ordering, stale snapshots, replay and double-spend prevention.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `src/lib/offlineSync.ts`, `src/lib/api.ts`, `RecoinEconomyView.tsx`, `/api/sync/reconcile`, `reconcileOfflineMutations()`, Supabase sync gates and offline persistence tests. No offline mutation was enqueued/replayed, no sync was run, no wallet/ledger state was read or changed.

## Positive controls confirmed

- The generic offline queue uses IndexedDB transactions and reports unavailable storage rather than claiming a successful save.
- Queue reads return `null` when IndexedDB is unavailable, distinguishing an unreadable queue from an empty queue.
- Queued mutations are sorted by creation time and stable ID.
- Descendant reconciliation uses a transaction ID set, fixed batch base revision, role/policy checks and persistence-failure rollback before marking an item applied.
- Successful descendant transaction IDs are added to the in-batch set and retained in a bounded processed-ID list.
- Supabase cloud sync is explicitly disabled (`CLOUD_SYNC_ENABLED = false)); this audit did not enable or invoke it.
- These controls apply to descendant creation/evolution, not RECOIN wallet or ledger mutations.

## Finding RE-299 — RECOIN has no offline mutation queue or wallet/ledger conflict-reconciliation path

**Root cause:** the client `apiRequest()` performs a direct `fetch()` and throws on network failure; it does not enqueue RECOIN requests. `RecoinEconomyView` submits wallet transfers directly to `/api/economy/transfer`. The `/api/sync/reconcile` route calls `reconcileOfflineMutations()`, which accepts only descendant creation and descendant evolution endpoints; other endpoint/method combinations are returned as errors. The only sync revision in the inspected state is `sync_revisions.descendants`; no wallet/ledger revision, transaction outbox, balance reservation or RECOIN conflict resolver exists.

**Impact/evidence:** users cannot safely queue a RECOIN transfer or reward-related mutation while offline and reconcile it after reconnect. A direct transfer request simply fails on network loss; there is no durable pending transaction state, conflict review, or exactly-once commit for RECOIN. This is a missing offline-first capability, not a claim that current offline RECOIN transfers are being executed. The absence was confirmed in the inspected client, route and store code; no offline operation was attempted.

**Preferred solution:** implement a dedicated RECOIN transaction outbox and server reconciliation protocol:
1. Offline client may create a signed/identified **draft intent**, not a spendable or settled transaction.
2. Bind each intent to user ID, wallet ID, operation, exact amount/base units, destination, policy version, wallet revision, creation time, expiry and idempotency key.
3. On reconnect, server re-authenticates the actor, checks current Owner permission, wallet freeze, consent, source balance, destination policy, current wallet revision, full-ledger idempotency and supply/limit constraints.
4. Server returns explicit `accepted`, `already_committed`, `conflict_review`, `rejected` or `expired` status. Only `accepted` can proceed to one atomic ledger commit.
5. Prevent double-spend with server-side reservations/holds or strict serializable wallet version checks; offline drafts cannot decrement or promise the balance.
6. Preserve an append-only outbox receipt and reconciliation result; client removes a queued intent only after a durable server receipt.
7. Never automatically rebase a financial intent onto a new balance or destination without explicit user confirmation and renewed policy checks.

**Alternative:** keep RECOIN transfer/issuance online-only until the complete transaction engine, idempotency, immutable ledger and wallet revision model are approved and implemented. The UI should explicitly state that financial actions require connectivity and preserve only a non-executable draft.

**Dependencies/resources:** Owner approval for offline financial semantics; RE-286 immutable ledger; RE-287 idempotent transfer; RE-293 balance invariants; RE-295 fixed-point precision; RE-296 supply constitution; RE-298 loan subsystem remains separate; durable persistence result from RE-160.

**Security/data implications:** no offline balance mutation, automatic retry, transfer, reward or loan funding without server revalidation. Do not activate Supabase cloud sync as part of this design. Preserve current peer-transfer pause and Owner consent requirements.

**Verification criteria:**
- Network loss before request, during commit and after commit never creates duplicate or untracked transfers.
- Same idempotency key/request returns the same result; key reuse with different payload is rejected.
- Stale wallet revision becomes conflict review, not automatic spending.
- Concurrent intents cannot spend the same earned balance twice.
- Offline draft cannot change displayed confirmed balance or appear as settled.
- Queue is scoped to the authenticated user/device and cannot be replayed under another account.
- Server rechecks role, consent, freeze, limits and current balance at commit.
- Durable server receipt is required before client queue deletion.
- Restart, storage-unavailable, corrupted queue, expired intent and retry tests pass.
- Independent ledger replay confirms every accepted intent has exactly one balanced transaction.

**Approval/status:** offline RECOIN semantics and implementation require explicit Owner approval. Inspected; capability absence confirmed statically; preferred/online-only alternative designed; no source/state/sync/database/Supabase changes or runtime tests; not independently verified because no implementation exists.

## Revalidation — existing findings, not new IDs

- **RE-287:** online wallet transfer lacks a request idempotency key; this must be resolved before any offline retry path.
- **RE-286:** full immutable ledger and durable event-ID index are prerequisites for replay protection.
- **RE-160:** persistence success must be confirmed before an offline queue item is acknowledged/deleted.
- Descendant reconciliation's 2,000-entry processed-ID window is not treated as a RECOIN control; it is separate and does not establish financial idempotency.

## Remediation register and cycle acceptance

- RE-299: inspected; RECOIN offline queue/reconciliation capability absent; draft-intent/server-commit design and online-only alternative documented; Owner approval required.
- Existing descendant offline safeguards are preserved and explicitly scoped; cloud sync remains disabled.
- No offline queue operation, sync, transaction, wallet/ledger query, source/database/Supabase change or production action occurred.
- **Exact next action:** Cycle 191 — audit local offline queue identity isolation, persistence limits, queue corruption/recovery, payload size and logout/account-switch behavior. Read-only; do not enqueue or clear user queue data.
- **Meaningful cycles completed:** 131
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** a distinct offline economic capability gap has evidence, root cause, preferred design, safe alternative, dependencies, security/data implications, approval status and measurable verification criteria. No unimplemented offline transaction behavior is represented as complete.
