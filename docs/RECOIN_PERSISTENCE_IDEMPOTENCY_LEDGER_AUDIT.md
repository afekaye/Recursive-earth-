# Recursive Earth — RECOIN Persistence, Idempotency and Ledger-Retention Audit

**Cycle:** 52  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source audit; remediation design only. No RECOIN state or financial operation was executed.

## 1. Executive finding

The current local-store RECOIN path has a serious correctness gap: persistence failures are swallowed by the shared store persistence method, while several RECOIN mutation methods return success after calling it. This can cause an API caller to receive an apparent successful reward/transfer even though the mutation was not durably saved. The transfer API also generates a fresh random event ID on every call and accepts no client idempotency key, so a retry after an ambiguous response can perform a second transfer. Several idempotency records are bounded/truncated, weakening long-term replay protection.

These are source-level findings on current main, not evidence that a live transaction has been lost or duplicated.

## 2. Evidence inspected

Repository: afekaye/Recursive-earth-  
Main: b26e12c1ec15377759ac540bac60be9c15c77473

| File | Blob SHA | Relevant source |
|---|---|---|
| server/store.ts | 030aee399229c5a0a5975eac80343fec101173f3 | persistToDisk around line 2570; awardVerifiedRecoin around 6230; awardLoginCoin around 6339; LOVE contribution around 7953; transferRecoin around 8111 |
| server.ts | 3342b3c8422bfbcc060c236d071ca68e5b3f853b | POST /api/economy/transfer around line 2843 |
| src/components/desktop/RecoinEconomyView.tsx | 0f6d16cdcbd5d0da52a48eece3613b4e290c9aa8 | transfer request around line 222 |
| tests/economyAndAtomicAccess.test.ts | b3fb9c13159eaddf4f742736a7dcfe7d6f20ae9a | existing access, privacy, Treasury/peer-transfer tests; no persistence-failure/idempotent-transfer contract test found in inspected file |

## 3. Mandatory remediation register

### RE-060 — RECOIN mutations can report success after persistence failure

**Root cause:** store.persistToDisk() returns void. It catches atomic write errors, sets lastPersistError, records a non-persisted audit event and logs the failure, but does not propagate a failure result to the caller. The method also returns early when persistence is blocked by corruption without signaling failure to callers.

**Evidence:**
- server/store.ts persistToDisk (around line 2570) catches exceptions and does not rethrow or return a success/failure result.
- awardVerifiedRecoin (around line 6230), awardLoginCoin (around line 6339), submitLoveContribution (around line 7953) and transferRecoin (around line 8111) call persistToDisk and then return successful result structures.
- server.ts POST /api/economy/transfer (around line 2843) returns HTTP success when transferRecoin reports ok.
- The transfer UI displays a successful transfer message after a successful HTTP response.

**Impact:** a failed state write can leave mutated in-memory wallet/ledger values that are lost after restart while the client was told the operation succeeded. This violates RECOIN transaction integrity and the no-unverified-financial-value rule.

**Solution:** introduce an explicit durable-commit contract for financial mutations. A RECOIN operation must prepare a candidate state and durable journal/idempotency record; commit the authoritative state using a write path that propagates failure and verifies the committed version/hash; only then return a committed receipt. If the primary commit succeeds but last-good replication fails, report the transaction as committed with a clearly surfaced degraded-redundancy status and block additional high-risk operations according to policy. If the primary commit fails or the persistence layer is blocked, do not report success and do not retain an uncommitted in-memory mutation as authoritative. A rollback/restore of in-memory candidate state must itself be tested against crash boundaries.

**Alternative:** move RECOIN to a transactional database with append-only double-entry journal, unique idempotency constraint and durable commit acknowledgements. This requires a separately approved migration and cannot be activated now.

**Dependencies:** explicit persistence result type; candidate-state transaction boundary; durable journal/outbox; hash/read-back verification; idempotency index; deterministic fault-injection tests; clear degraded-storage behavior.

**Security/data implications:** never claim a transfer/reward is committed before durable acknowledgement. Preserve all existing state, backups and audit history. Do not silently discard or rewrite prior RECOIN entries. Failure paths must not leak internal paths or secrets.

**Implementation steps:** (1) map all RECOIN mutation callers; (2) design a typed persistence outcome and financial commit wrapper; (3) test primary write failure, last-good failure, corruption-blocked persistence, crash between journal and snapshot, and restart; (4) implement only after Owner approval; (5) migrate with verified backup and reconciliation plan; (6) canary and independently compare balances to journal totals.

**Verification:** fault-inject write/rename/fsync/read-back errors; assert HTTP response never claims committed when primary durability is absent; assert balances and ledger are unchanged or recoverable after restart; assert committed receipts match durable journal entries; test degraded last-good behavior; reconcile every wallet balance against immutable ledger history.

**Approval:** production source changes, financial-state changes and database migration require explicit Owner approval. No change made.

**Exact next action:** inspect all RECOIN mutation entry points and their tests; prepare a minimal patch proposal and isolated persistence-failure fixture for Owner review.

### RE-061 — Wallet transfer has no caller-stable idempotency key

**Root cause:** transferRecoin input accepts only destination, amount and note. It creates event_id using crypto.randomUUID() inside each invocation. The API route accepts no Idempotency-Key or stable request ID, and the UI sends no stable identifier. Repeating the same request after a timeout can create a second transfer.

**Evidence:** server/store.ts transferRecoin around line 8111 creates a fresh xfer UUID; server.ts transfer route around line 2843 forwards only destination, amount and note; RecoinEconomyView.tsx around line 222 sends those fields only.

**Solution:** require a caller-generated, stable idempotency key for every transfer; bind it to actor, source wallet, destination wallet, integer amount and canonical note hash. Persist the key and final result in the same durable transaction as both wallet postings and the ledger event. Same key/same payload returns the original receipt; same key/different payload is rejected. Retain dedupe keys for at least the full financial-history retention period, not a short in-memory window.

**Alternative:** use a server-issued transfer intent ID created before confirmation, then confirm it once; the same intent must remain idempotent across retries and app restarts.

**Dependencies:** typed request schema, API/UI changes, durable unique constraint or persistent index, commit receipt contract and migration/retention policy.

**Security/data implications:** bind key to authenticated actor and exact payload; prevent cross-user key reuse; do not trust client-provided actor identity; retain audit provenance; no peer transfers are enabled by this proposal.

**Verification:** send the same transfer request repeatedly and after simulated timeout/restart; assert exactly one debit, one credit and one journal event. Reuse key with altered amount/destination/note and assert rejection. Test concurrent duplicate requests and persistence failures.

**Approval:** production code and any persistence/schema changes require explicit Owner approval. No change made.

**Exact next action:** draft API contract and test cases; do not execute live transfers.

### RE-062 — Bounded financial/idempotency history can weaken replay protection and audit completeness

**Root cause:** awardVerifiedRecoin truncates recoin_ledger to 300 entries; awardLoginCoin truncates the same ledger to 300 and awarded_login_session_ids to 500. Other paths return only limited views, which is acceptable for pagination, but persisted financial history and dedupe evidence must not be pruned as a side effect of a reward operation.

**Evidence:** server/store.ts around lines 6334, 6411 and 6413. The duplicate check in awardVerifiedRecoin searches the currently retained ledger for event_id/reason. Login idempotency checks the retained session ID array. No immutable archival/index path for these removed entries was established by the inspected call paths.

**Solution:** separate immutable financial journal and permanent idempotency index from bounded UI projections. Archive with verifiable hash chains/manifests and stable transaction IDs; maintain unique event/idempotency keys across archive boundaries. UI history can paginate or show recent entries without deleting authoritative financial history.

**Alternative:** store authoritative financial journal in an append-only transactional database and retain local signed checkpoints/verified exports; this still requires migration and reconciliation design.

**Dependencies:** retention policy, archive format, stable IDs, integrity manifests, pagination, backup/restore tests and Owner approval.

**Security/data implications:** preserve current files and backups; never prune existing records until archive is independently verified and an explicit retention policy is approved. Financial audit and dispute resolution depend on full history.

**Verification:** generate more than 300 reward events and more than 500 login-session events in isolated test data; prove full journal and idempotency protection survive restart, backup/restore and archive rotation. Reconcile wallet totals to the full journal.

**Approval:** changes to financial retention and database/storage architecture require explicit Owner approval. No change made.

**Exact next action:** inventory every code path that slices or replaces RECOIN history and locate any archive counterpart before proposing a migration.

## 4. Existing safeguards observed

- RECOIN access is checked server-side through hasRecoinAccess; Owner role and explicit user permission are handled in the store.
- Peer-to-peer user transfers are paused pending Verified Loved Ones relationship verification, recipient consent and Owner authorization.
- Frozen wallets are rejected in transferRecoin.
- Transferable earned balance is checked separately from ring-fenced generosity balance.
- Existing tests cover access isolation and prohibited peer/system transfers.
- The inspected LOVE path uses a dedupe key for reward issuance, but the durable ledger and persistence failure semantics still need the corrections above.

These safeguards should be preserved and expanded, not replaced.

## 5. Scope and cycle acceptance

This was a read-only source and test audit. No code, SQL, Supabase, database, production state, wallets, transactions, user permissions, backups, canonical roots or protected descendants were changed. No live RECOIN operation was executed. No test suite was run in this cycle; none is claimed.

Cycle acceptance is by distinct, evidence-backed findings and complete remediation paths for RE-060–RE-062. These remain open and approval-gated; they are not marked fixed.

**Next cycle:** inspect all RECOIN mutation and persistence call sites, archive behavior, and existing test harness to produce an exact change proposal and isolated regression-test plan for RE-060–RE-062. Continue with other safe independent audits if implementation approval is not available.
