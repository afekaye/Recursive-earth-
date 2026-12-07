# Recursive Earth — Offline Replay Atomic Commit and Persistence-Failure Audit

**Cycle:** 107  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source audit. No replay was submitted; no store, database, Supabase, descendant, wallet, backup or production data was changed.

## 1. Evidence inspected

- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`:
  - `reconcileOfflineMutations` snapshots state, calls descendant create/evolve with `skipPersist: true`, adds the transaction ID only after the nested operation returns, then persists and checks `lastPersistError`.
  - `createDescendant` creates the descendant, UCRE record and descendant wallet, then calls `awardVerifiedRecoin` for positive-face creation before its own final `skipPersist` check.
  - `awardVerifiedRecoin` mutates the RECOIN wallet/ledger and unconditionally calls `persistToDisk()`; it has no `skipPersist`/transaction-context option.
  - `createDescendant` and `evolveDescendantVersion` return `ok: true` after their final `persistToDisk()` call without checking `lastPersistError`.
  - `persistToDisk` returns void and reports failure through `lastPersistError`.
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`: normal create/evolve routes return 201/200 when store result says `ok`; offline reconcile route returns per-mutation result statuses.
- `server/supabaseSync.ts`, blob `5f69a4d45e490a9fe3b1f8289e4c3bf438cee363`: `syncDescendantToSupabase` explicitly returns false and records that descendant cloud synchronization is excluded by the Owner preservation boundary. No external descendant Supabase write was identified from this helper in the inspected code.
- `tests/offlineSyncPersistence.test.ts`, blob `8d398eaf53339da1e6b9b3563e7e0835b6cf1dea`, and `tests/economyAndAtomicAccess.test.ts`, blob `b3fb9c13159eaddf4f742736a7dcfe7d6f20ae9a`: no focused test for nested reward persistence during offline descendant replay or false success after a store write failure was found.

## 2. RE-159 — Nested RECOIN reward persistence escapes offline replay's skipPersist transaction boundary

### Root cause and evidence

The offline reconciler calls `createDescendant(..., { skipPersist: true })` to stage a descendant operation, then intends to append `processed_tx_ids` and persist the whole operation once. But `createDescendant` calls `awardVerifiedRecoin` before returning. `awardVerifiedRecoin` has no transaction/skipPersist parameter and unconditionally persists the entire shared state.

Therefore, for a positive descendant, the nested reward method can write the newly created descendant, UCRE record, wallet and RECOIN ledger before the outer reconciler writes the idempotency transaction ID. A process crash in this interval leaves the descendant/reward durable but the replay marker absent. The retained client queue can then replay the same operation after restart and create a second descendant/reward. If the outer write fails, the reconciler restores only in-memory state; it cannot undo the earlier nested disk commit. The final reconciliation audit write may sometimes overwrite the partial state, but a crash or continued write failure before that write remains a real failure window.

### Impact

One logical offline operation is not one durable transaction. Acknowledged/ambiguous replay can duplicate descendants, UCRE records, wallets and RECOIN rewards, or leave audit/idempotency state inconsistent. This directly undermines the no-duplicate/no-false-success requirement for offline recovery.

### Solution

Introduce one explicit transaction context for descendant creation and nested reward issuance. All nested mutators must stage state only and must not call persistence independently. The outer transaction must:
1. validate authenticated actor, policy, sector/parent access and operation identity;
2. stage descendant, UCRE, wallet, reward and audit changes;
3. bind stable transaction ID to actor and canonical payload hash;
4. add the durable idempotency receipt in the same candidate state;
5. persist the candidate once through a typed commit result;
6. publish success only after primary and required recovery copy are durably committed;
7. on failure, restore the prior in-memory state and ensure no nested side effect was already committed.

For ordinary online create/evolve, use the same operation envelope and receipt so a lost HTTP response can be retried with the same key.

### Alternative

Make the offline reconciler use a dedicated staged-state clone and transaction-scoped store facade; nested operations mutate only the clone. Commit the clone plus receipt in one durable write. This is safer but requires careful handling of descendant seals and audit records.

### Dependencies and security/data implications

Owner-approved RECOIN transaction semantics, transaction-scoped store API, stable operation receipt, payload hashing, persistence result type, atomic backup/last-good contract and isolated failure-injection harness. Do not use a compensating RECOIN transfer to hide a partial commit. Preserve all existing ledger history and backups. No Supabase descendant write was identified; keep the existing explicit cloud-sync exclusion intact.

### Verification

Inject a crash immediately after nested reward mutation, after nested persistence, before receipt insertion, during outer persistence, after primary write but before last-good write, and after durable commit before HTTP response. Restart from disk and replay the same transaction. Assert exactly one descendant, one UCRE record, one wallet, one reward event and one transaction receipt; no partial audit state; same-key/same-payload returns the original result; same-key/different-payload or different actor is rejected. Test positive and negative ecosystem descendants, RECOIN disabled/pending/blocked policies and persistence failure.

**Approval:** Owner approval required before changing descendant creation, RECOIN issuance or transaction persistence.  
**Exact next action:** prepare a transaction-context design and fault-injection test plan; do not modify production code before approval.

## 3. RE-160 — Normal descendant create/evolve can report success after persistence failure

### Root cause and evidence

After calling `persistToDisk()`, both `createDescendant` and `evolveDescendantVersion` return `ok: true` without checking `lastPersistError`. The normal API routes then return HTTP 201/200 based on `ok`. The offline reconciler has an outer check for its final persistence call, but the ordinary online routes do not.

### Impact

A disk failure can produce a success-shaped response even when the operation is not durably stored. The client may clear user intent or display a successful descendant evolution while a restart loses the change. For create, a nested reward write may make only part of the operation durable.

### Solution

Use a shared typed commit receipt and return success only after durable persistence is confirmed. On failure, restore the pre-operation state and return a retry-safe server error with the same stable operation ID so the client can query/retry without duplication. Do not let route handlers infer durability from `ok` alone.

### Alternative

Wrap each method in a store-level transaction helper that snapshots the full state, runs mutations without nested persistence, persists once, restores on failure and emits a typed error.

### Dependencies/security/data implications

Same transaction/persistence contract as RE-159; preserve existing audit evidence and avoid false financial/creation success. No production write was attempted.

### Verification

Force primary state write failure, last-good write failure, fsync/rename failure and process crash. Assert HTTP status is non-success until durable receipt exists, memory and disk remain consistent, and a same-ID retry creates exactly one operation.

**Approval:** Owner approval required for source/persistence/API changes.  
**Exact next action:** include ordinary create/evolve endpoints in the transaction-context proposal.

## 4. Existing safeguards and limitations

- Offline reconciliation rechecks server-side authorization by invoking the same descendant create/evolve policy methods under the currently authenticated actor.
- The reconciler restores its in-memory snapshot when its final persistence call reports failure.
- The descendant Supabase helper is currently a deliberate no-op under the protected preservation boundary; this audit does not claim an external descendant write.
- The reconciler returns per-mutation results, so a batch can partially succeed by design. The client handles per-item statuses; this is not treated as an all-or-nothing batch contract.
- The global 2,000-entry transaction-ID retention limit and missing permanent actor/payload binding remain separately tracked under RE-075/RE-154/RE-157.

## 5. Cycle acceptance and preservation

Read-only source/test inspection. No live mutation, replay request, RECOIN issuance, descendant creation/evolution, SQL, Supabase write, backup, permission, canonical root or protected descendant change. No tests run.

RE-159 and RE-160 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Neither is marked fixed.

**Next cycle:** Cycle 108 — inspect persistence atomic-write and last-good/rollback failure paths, especially crash ordering and recovery selection; verify failed candidate state can never replace the last verified checkpoint. No recovery or file mutation on live data.
