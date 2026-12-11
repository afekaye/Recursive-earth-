# Persistence Caller Review: RECOIN and Composite Transactions

**Status:** read-only source audit and synthetic-test design. No production implementation.
**Source baseline:** main at `b26e12c1ec15377759ac540bac60be9c15c77473`.
**Reviewed source blob:** `server/store.ts` — `030aee399229c5a0a5975eac80343fec101173f3`.
**Scope:** remaining high-impact persistence callers after the session/security review.

No RECOIN was issued, awarded, transferred, redeemed or changed. No live wallet, credential, backup, database row, canonical root or descendant was accessed or modified. No new RE issue ID or 500-cycle number is assigned.

## 1. Executive disposition

The remaining source audit confirms two additional high-impact classes:

1. RECOIN wallet and ledger methods can return successful-looking results after unchecked persistence.
2. Several compound workflows persist related records in separate transactions. A crash or failed later write can leave a durable partial business object.

The root cause remains the void-returning `persistToDisk()` contract, compounded by nested calls to `recordAudit()`, which itself writes the whole state and starts remote audit synchronization without checking the local commit result.

These are conditional failure paths in the reviewed source, not evidence that a real balance changed incorrectly or that a live transaction was lost.

## 2. RECOIN award and transfer paths

### 2.1 `awardVerifiedRecoin()`

The method:
- Checks RECOIN access and policy.
- Applies anti-manufacturing, duplicate, daily-cap and Owner-approval rules.
- Ensures a user wallet, mutates wallet balances when status is awarded, optionally mutates an intelligence-pool wallet, appends a ledger entry and truncates the ledger to 300 entries.
- Calls `persistToDisk()` without checking a durable result.
- Returns `{ awardedAmount, entry }` regardless of the persistence outcome.

**Risk:** the caller can observe an award result while the updated wallet and ledger have not been durably committed. A restart can restore the prior state and the caller may have already treated the award as settled.

### 2.2 `awardLoginCoin()`

The method mutates the user wallet, RECOIN ledger, awarded-session idempotency list and per-user cooldown timestamp. It calls `recordAudit()` (which itself persists and starts remote audit sync), calls `persistToDisk()` again, and returns `awarded: true` without checking either commit outcome.

**Risk:** reward, deduplication marker, cooldown and audit are not represented by one verified transaction. Repeated login processing after a restart can disagree with what the caller was told.

### 2.3 `transferRecoin()`

The method validates access, destination type, frozen state and transferable earned balance. It then debits the source wallet, credits the destination wallet, appends a transfer ledger entry, calls `recordAudit()`, calls `persistToDisk()` again, and returns `{ ok: true }`.

**Risk:** source debit, destination credit, ledger entry and audit event are not governed by a single explicit commit receipt. The nested audit persistence may commit the state before the second persist, but if both persistence attempts fail the method still reports success. The duplicate writes do not establish an atomic transaction.

Existing policy checks must remain unchanged. In particular, this review does not authorize peer-to-peer transfers, new issuance, external redemption, or activation of any RECOIN capability.


### 2.4 Ledger retention silently removes accounting and anti-gaming evidence

Both `awardVerifiedRecoin()` and `awardLoginCoin()` prepend a ledger entry and then replace `this.state.recoin_ledger` with `slice(0, 300)`. No archival or immutable-history operation accompanies that truncation in either method. `transferRecoin()`, by contrast, appends a transfer entry without the same 300-entry truncation, so ledger retention is inconsistent across transaction types.

The same stored ledger is used by `awardVerifiedRecoin()` to:
- Detect a prior `dedupeKey` / `event_id`.
- Compute the recipient's daily awarded total for the daily cap.

The same stored ledger is also used by `getRecoinState()` to calculate aggregate balances from retained `awarded` entries. Its 80-entry return slice is only a display window; the separate 300-entry mutation-time truncation is the history-loss concern.

**Conditional consequences after more than 300 award entries:**
- An older same-day entry can fall out of the ledger used for daily-cap calculation, so the cap can undercount actual daily issuance.
- An older dedupe key can disappear, so a repeated event may no longer be recognized as a duplicate.
- Aggregate balances derived from retained ledger entries can understate historical awards.
- The user-facing ledger is not a complete accounting history even if the remaining 300 entries are internally valid.

This is a source-confirmed retention behavior, not evidence that the threshold was reached or that a real balance was misstated. Do not increase the cap arbitrarily or delete/rewrite any existing history.

**Required resolution:** preserve an append-only, generation-committed ledger or a separately durable archival ledger with verifiable totals; maintain a durable unique idempotency index and daily aggregate counters that are not derived from a truncated display window; provide bounded pagination for readers; reconcile wallet balances against the full authoritative ledger and explicit issuance/transfer semantics. Retention or archival policy must be approved and measured before implementation.

## 3. Compound workflow split-commit paths

### 3.1 LOVE contribution / ULVEES

`submitLoveContribution()` calls `awardVerifiedRecoin()` before it constructs and appends the related value-registry item, ULVEES exchange record and LOVE contribution. `awardVerifiedRecoin()` performs its own persistence. The outer method then mutates the other three collections, calls `recordAudit()` (another whole-state persistence), calls `persistToDisk()` again and returns `ok: true`.

A crash after the inner award commit but before the outer records commit can leave a RECOIN wallet/ledger award without the corresponding contribution/value/ULVEES records. Conversely, later persistence failures can make the returned outer success disagree with the durable state.

**Required atomic unit:** award or blocked-award decision, wallet effects, dedupe receipt, value-registry item, ULVEES exchange, LOVE contribution, audit and outbox item must be prepared in one candidate state and committed once. If any component fails validation or commit, none may be published as settled. Keep existing anti-gaming and policy decisions.

### 3.2 Atomic Earth project creation / UCRE

`createAtomicProject()` first calls `createUcreRecord()`. That helper appends UCRE DNA, calls `recordAudit()` (which persists), calls `persistToDisk()` again, and returns the UCRE record. The parent method then creates the project and digital twin, appends them, calls `recordAudit()`, calls `persistToDisk()` and returns all three.

A crash between the UCRE write and the project/twin write can leave an orphan UCRE record. A failed later write can also make the method return a project/twin object that is not present in the durable state.

**Required atomic unit:** UCRE record, Atomic Earth project, digital twin, matching audit and outbox item must be one candidate-state transaction. The UCRE provenance hash and all lineage/ownership/Owner-approval checks must be preserved.

### 3.3 Checkpoint restore

`restoreEcosystemCheckpoint()` correctly requires a pre-operation backup result and, for forced restore, archives displaced records before mutating live state. It then mutates descendants, UCRE, wallets, revision and seals; calls `recordAudit()`; calls `persistToDisk()`; and returns `ok: true` without checking a structured commit result.

The forced displaced-record archive is a separate durable artifact created before the state transaction. If the later state commit fails, the archive may remain as a valid but not-yet-reconciled displaced-record artifact while the state write is not committed. The in-memory state and seals are also mutated before the unchecked write.

**Required resolution:** prepare restored state and seals as detached candidates; bind the displaced archive receipt to the restore generation; commit state, audit and archive-reference metadata with one recoverable generation protocol; publish state/seals only after verification. Preserve the archive if commit fails and report it as an uncommitted/orphaned preservation artifact requiring reconciliation—never auto-delete it.

### 3.4 Offline reconciliation partial safeguard

`reconcileOfflineMutations()` is stronger than many other callers: after each permitted mutation it snapshots the pre-mutation state, calls `persistToDisk()`, checks `lastPersistError`, and restores the in-memory snapshot and descendant seals when that write reports an error.

This is a useful interim safeguard, but it is not the final contract:
- The result is based on mutable instance-wide `lastPersistError`, not a per-operation commit receipt.
- Primary and last-good are still separate writes; an error on the second can leave a split disk state even after the in-memory rollback.
- The final `OFFLINE_SYNC_RECONCILED` audit goes through `recordAudit()` after the per-mutation loop and is not checked before returning the batch result.
- A mutation may be durably applied while the final batch audit fails; the response and durable audit history can then diverge.

**Required resolution:** each mutation's state change, revision and processed transaction receipt commit together; batch/audit status must describe exactly which mutation receipts committed. Do not acknowledge uncommitted mutations. Do not turn a failed final audit into an apparent all-success batch.

### 3.5 Passkey metadata

`registerOwnerPasskeyMeta()` and `removeOwnerPasskeyMeta()` change the Owner passkey metadata list and report success without checking a durable commit. The source comments describe device-enclave-only metadata; this review does not find or claim server-side biometric material. The persistence risk is that registration/removal metadata can disagree with durable state after a write failure or restart.

**Required resolution:** metadata changes and their audit/outbox records must use the shared verified commit protocol. Keep biometric/private authenticator material outside the server as the existing design intends.


### 3.6 Route-level success propagation

The reviewed `server.ts` baseline exposes these store methods through authenticated routes:

- Both local and Supabase-fallback login flows call `awardLoginCoin()` and include its returned object in the successful login response. The login response does not gate on a durable RECOIN award receipt.
- The RECOIN transfer route calls `transferRecoin()`; if `out.ok` is true it returns the route success response. The store's current `ok: true` is not tied to a verified commit.
- The LOVE contribution route returns the contribution result when `out.ok` is true. It has no independent durable-commit verification.
- Atomic Earth project creation returns the project/twin/UCRE result from the store method; the route does not verify a common aggregate commit.
- Owner passkey POST/DELETE routes trust the store metadata methods' success values.
- Checkpoint restore returns success when the store method returns `ok: true`, which currently follows an unchecked `persistToDisk()`.

These routes make the source-level store contract observable at the API boundary. They do not prove any real endpoint request experienced a write failure.

## 4. Shared remediation requirements

These findings must use the common transaction contract in `PERSISTENCE_REMEDIATION_DEPENDENCY_AND_ACCEPTANCE_MATRIX.md`, not route-specific patches.

1. Detached candidate state; no live mutation before commit.
2. One verified commit receipt per logical transaction.
3. Related balances, ledger, dedupe receipts, contribution/project records and audit events are committed as one unit.
4. No remote audit/profile/policy effect before local commit; enqueue outbox work in the same commit.
5. A failed or indeterminate commit returns a structured retryable error and retains the previous published state.
6. Idempotency keys are stable across retry and restart; no random new transfer identity on retry.
7. For multi-stage workflows, do not call a public method that independently commits a child record. Use a candidate-state helper that mutates only the supplied candidate and returns the constructed record.
8. Restore/checkpoint archive artifacts are retained when uncertain; reconciliation is explicit and non-destructive.
9. Keep existing authorization, freeze, Owner approval, anti-gaming, peer-transfer restrictions, lineage and containment checks intact.

## 5. Targeted synthetic test matrix

Use synthetic wallets and users only. These tests are protocol models, not execution of the live store.

| Test | Injected condition | Required result |
|---|---|---|
| R-01 | RECOIN award commit fails | No durable wallet delta or ledger entry; no awarded result |
| R-02 | RECOIN transfer commit fails | No source debit, destination credit or ledger entry |
| R-03 | Transfer retried with same idempotency key | Exactly one debit, credit and ledger receipt |
| R-04 | Transfer candidate has insufficient earned balance | No mutation; generosity balance remains ring-fenced |
| R-05 | LOVE contribution fails at aggregate commit | No award, value item, ULVEES record or contribution is published |
| R-06 | LOVE contribution succeeds | All related records share one committed generation |
| R-07 | Crash injected between logical child and parent steps | Candidate design has no externally visible partial child commit |
| R-08 | Atomic Earth project aggregate commit fails | No UCRE/project/twin record is published |
| R-09 | Atomic Earth project succeeds | UCRE, project and twin share one committed generation |
| R-10 | Checkpoint state commit fails after displaced archive creation | Prior state remains published; archive is preserved and flagged for reconciliation |
| R-11 | Offline mutation commit fails at primary or last-good boundary | Mutation is not acknowledged; previous committed state is authoritative after restart |
| R-12 | Final offline batch audit commit fails | Response distinguishes applied mutation receipts from audit failure; no false all-success claim |
| R-13 | Passkey metadata commit fails | No successful registration/removal response; prior durable metadata remains authoritative |
| R-14 | Remote audit adapter observes aggregate commit | Zero remote calls before local commit; post-commit outbox delivery is idempotent |\n| R-15 | More than 300 award entries exist; an old dedupe key and daily total are queried | Accounting and anti-gaming decisions use full authoritative history/aggregate indexes, not a truncated display window |\n| R-16 | Ledger pagination is requested | Page size is bounded while cumulative totals and idempotency evidence remain complete |

## 6. Resolution register and blockers

| Work item | Root cause | Remedy | Current disposition |
|---|---|---|---|
| RECOIN ledger history and anti-gaming retention | Award paths truncate persisted ledger history to 300 entries without an archival/index mechanism; dedupe, daily caps and derived balances depend on retained entries | Append-only/archived ledger plus durable idempotency and daily aggregates; bounded display pagination | Source-confirmed retention gap; no production fix |\n| RECOIN award/transfer durability | Void persistence result; live balance and ledger mutation before unchecked write | Candidate transaction for wallet, ledger, audit and idempotency receipt | Source-confirmed; no production fix |
| LOVE/ULVEES split commit | Inner award helper commits separately from parent contribution records | Candidate-only child helper and one aggregate commit | Source-confirmed; no production fix |
| UCRE/Atomic Earth split commit | UCRE helper persists before project/twin parent records | One aggregate UCRE/project/twin transaction | Source-confirmed; no production fix |
| Checkpoint restore commit | Live state/seals mutated before unchecked commit; displaced archive is a separate artifact | Detached candidate, archive receipt and recovery ledger | Source-confirmed; no production fix |
| Offline final audit gap | Per-mutation mutable error check but unchecked final batch audit | Per-mutation commit receipts and exact batch response semantics | Partial safeguard source-confirmed; no complete fix |
| Passkey metadata persistence | Metadata methods return success after unchecked write | Shared candidate commit | Source-confirmed; no production fix |

**Dependencies:** the real-store adapter is not implemented. PR #147 contains synthetic transaction models only; PR #148 remains a test plan. Any production implementation requires separate Owner approval after exact source diffs and real-store fault tests are reviewed.

No production code, RECOIN state, wallet, backup, database, credential, permission, canonical root or descendant was changed.
