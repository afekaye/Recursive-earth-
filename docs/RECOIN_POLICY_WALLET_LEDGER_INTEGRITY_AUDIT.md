# Recursive Earth — RECOIN Local Policy, Wallet Mutation and Ledger Integrity Audit

**Cycle:** 94  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source audit. No wallets, rewards, policy, balances or ledger entries were mutated.

## 1. Evidence inspected

- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3:
  - updateRecoinPolicy() around line 6095;
  - ensureWallet() around line 6165;
  - awardVerifiedRecoin() around line 6230;
  - awardLoginCoin() around line 6339;
  - transferRecoin() around line 8111;
  - createDefaultWallets() around line 330.
- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b:
  - Owner-only PATCH /api/owner/recoin/policy around line 2278;
  - authenticated RECOIN transfer route around line 2854.

## 2. RE-112 — Launch-day valuation policy accepts non-finite/unbounded numeric input

### Root cause/evidence
updateRecoinPolicy() clamps most numeric fields to finite upper bounds, but launch_day_project_valuation_units uses Math.max(0, patch.value) without Number.isFinite() or an upper bound. JSON.parse('{"v":1e400}') produces Infinity in JavaScript; Math.max(0, Infinity) remains Infinity; JSON.stringify serializes Infinity as null. The Owner-only API passes req.body directly to this method.

### Impact
An extreme numeric payload can replace the policy valuation field with Infinity in memory and null on disk/API serialization, corrupting policy data and potentially changing valuation displays or downstream calculations. No such request or corruption was observed.

### Solution
Require Number.isFinite(value), safe numeric range and explicit units/scale before accepting valuation updates. Reject invalid values rather than silently clamp to zero or null. Define a documented maximum and valuation basis; keep it an internal non-market reference unless separately approved.

### Alternative
Store valuation in a validated decimal/integer minor-unit type with a schema-defined maximum and versioned conversion.

### Dependencies/security/data
Policy schema, valuation units, migration/default compatibility and Owner approval. Do not represent this internal unit reference as external market value.

### Verification
Test NaN, ±Infinity, 1e400, negative, fractional, maximum, above-maximum and string values. Invalid values must be rejected and original policy bytes/state preserved. Verify valid values survive restart exactly.

**Approval:** policy semantics/source changes require Owner review. No change made.  
**Exact next action:** define the valuation unit and maximum, then add finite/range validation tests.

## 3. RE-113 — Verified awards can credit frozen wallets and do not reject non-finite amounts

### Root cause/evidence
awardVerifiedRecoin() checks hasRecoinAccess, policy.enabled and params.amount <= 0, but does not use Number.isFinite(params.amount) and does not check userWallet.frozen or intelligence pool frozen state before crediting. awardLoginCoin() and transferRecoin() do check frozen state. Freeze semantics therefore differ by issuance path.

### Impact
A NaN amount from an internal calculation passes the <=0 guard, can flow into wallet balances and JSON persistence (NaN becomes null). Also, a frozen wallet can receive verified awards while login awards and transfers are blocked. This may violate Owner freeze intent.

### Solution
Reject non-finite and unsafe amounts before any mutation. Define Owner-approved freeze semantics (block debits only vs all credits/debits). Apply the same rule consistently to awardVerifiedRecoin, awardLoginCoin, transferRecoin, reversals and any treasury/intelligence credits. If credits are allowed during freeze, record them in a segregated pending bucket that cannot be spent until Owner release.

### Alternative
Use a typed wallet state machine (active, debit_frozen, fully_frozen, suspended) with explicit allowed operation matrix.

### Dependencies/security/data
Owner freeze policy, typed amount/currency units, RE-060/073 durable transaction and audit. No wallet should be silently reinitialized.

### Verification
Test NaN/Infinity/unsafe integers; freeze each wallet type and exercise every issuance/transfer/reversal route; verify policy-consistent outcomes, no balance mutation on rejection and complete audit trail.

**Approval:** freeze semantics and wallet mutation changes require explicit Owner approval. No change made.  
**Exact next action:** Owner must define freeze semantics; meanwhile reject non-finite award amounts in the approved code-change proposal.

## 4. RE-114 — RECOIN ledger history is truncated to 300 entries in current main

### Root cause/evidence
awardVerifiedRecoin() assigns this.state.recoin_ledger = ledger.slice(0, 300). awardLoginCoin() also slices recoin_ledger to 300. This removes older ledger entries from persisted state. transferRecoin() prepends transfer entries without a cap, but later award/login calls can truncate them.

### Impact
The ledger is not an immutable complete financial history. Older transactions, awards and transfers can disappear after enough later entries. This also breaks historical audit, balance reconciliation and reward anti-farming calculations.

### Solution
Remove destructive ledger truncation only after a verified preservation migration. Keep the complete append-only ledger in durable storage; paginate UI reads without truncating authoritative history. Archive old events with sequence ranges, hash-chain/checkpoints and restore verification. Preserve all existing current/old backup bytes.

### Alternative
Move event history to an append-only database table with partitioning and immutable archival, while retaining a bounded materialized view for the UI.

### Dependencies/security/data
RE-060/073 persistence, RE-105 cloud snapshot versioning, event schema, archive integrity RE-088/089 and independent accounting review.

### Verification
Create >300 synthetic events across award/login/transfer; restart and restore; prove all event IDs remain, hashes/sequence are complete and UI pagination does not alter source history. Reconcile balances against the full event stream.

**Approval:** financial history migration/schema/source changes require Owner approval. No change made.  
**Exact next action:** design an additive full-history preservation migration and ledger archive; do not alter live ledger now.

## 5. RE-115 — Reward deduplication and daily cap depend on the truncated 300-entry ledger

### Root cause/evidence
awardVerifiedRecoin() checks duplicate event_id/reason and calculates dailyTotal by scanning this.state.recoin_ledger. The same method truncates the array to 300. Once an entry is evicted, the dedupe key and that day's awarded amount may no longer be included in checks.

### Impact
After enough intervening ledger events (including awards to other users), earlier same-day awards or event IDs can fall outside the retained window. A replayed verified source may be awarded again, and per-user daily caps can undercount. This weakens anti-farming controls.

### Solution
Use a permanent unique event/idempotency index independent of UI history, with actor/source/event key, payload hash, status and expiry/retention policy. Maintain per-user per-day aggregates transactionally from the full event ledger. Reject same event ID with changed payload. Keep the event ledger append-only.

### Alternative
Use database unique constraints and transactional daily aggregate rows in a future approved RECOIN ledger schema.

### Dependencies/security/data
RE-114 full history, idempotency schema, atomic persistence, replay protection and accounting tests.

### Verification
Generate >300 events, then replay an old dedupeKey and verify no second award. Generate >300 global events while one user approaches daily cap; verify the cap remains accurate. Same key/different payload must conflict.

**Approval:** idempotency/accounting source or schema changes require Owner approval. No change made.  
**Exact next action:** add permanent idempotency index and daily aggregate to the proposed ledger design.

## 6. RE-116 — Transfer endpoint has no client-supplied idempotency key or stable transaction receipt

### Root cause/evidence
POST transfer route accepts destination wallet, amount and note, then calls transferRecoin(). The store creates a fresh random event_id for each call. No idempotency key or replay lookup is used for transfer. A retry after a lost response is treated as a new transfer.

### Impact
A network timeout followed by client retry can execute the same user-intended transfer more than once, provided the wallet has sufficient earned balance. The transfer may be to the canonical Treasury or Owner-authorized system wallet; duplicate retries still create duplicate financial effects.

### Solution
Require a client-generated stable idempotency key for each transfer intent; bind it to actor, source wallet, destination, amount and canonical payload hash. Persist a transaction receipt atomically with paired postings. Same key/same payload returns original receipt; same key/different payload conflicts. Keep retry-safe UI behavior.

### Alternative
Server-generated operation ID returned before commit plus a status lookup endpoint; client must reuse the operation ID after timeout.

### Dependencies/security/data
Typed durable persistence RE-060/073, full ledger RE-114, idempotency index RE-115 and transaction receipt schema.

### Verification
Simulate response loss and repeat same request; exactly one transfer effect and same receipt. Same key/different payload rejected. Concurrent duplicate requests cannot double-spend. Restart after commit and retry remains idempotent.

**Approval:** financial transfer contract changes require Owner approval. No change made.  
**Exact next action:** design idempotent transfer receipt and paired journal contract before enabling any additional transfer types.

## 7. RE-117 — Initial wallet balances have no explicit genesis ledger postings

### Root cause/evidence
createDefaultWallets() seeds Treasury, reserve, intelligence and user generosity balances directly in wallet records. ensureWallet() can create a user wallet with initialGenerosity and set balance/generosity_balance without adding a corresponding ledger event. The ledger may be empty while balances are non-zero.

### Impact
Wallet balances cannot be fully reconciled from the ledger; the source, authorization and timing of initial allocations are not represented as immutable financial events. This weakens auditability and treasury accounting.

### Solution
Create explicit, approved genesis/allocation events with stable IDs, source account, destination account, amount, unit, policy version, Owner authorization and timestamp. Reconcile all existing wallets to genesis entries using a read-only report first; do not manufacture entries or alter balances without Owner approval.

### Alternative
Maintain a separately signed opening-balance register with an independently verified cutover snapshot and reconciliation statement.

### Dependencies/security/data
Owner-approved opening-balance policy, complete wallet inventory, full ledger migration RE-114 and independent accounting verification.

### Verification
Every wallet's opening balance maps to an approved genesis event or signed opening-balance record; sum of source allocations equals destination balances; no unexplained balance; restore/replay reproduces balances exactly.

**Approval:** opening-balance valuation and genesis entries require explicit Owner approval. No change made.  
**Exact next action:** prepare a read-only wallet-to-ledger reconciliation report before proposing any genesis postings.

## 8. Cycle 92 correction — current-main ledger truncation

Cycle 92 incorrectly concluded that current-main recoin_ledger was not capped because its store.ts inspection used the draft PR #32 branch. Current-main blob 030aee399229c5a0a5975eac80343fec101173f3 explicitly truncates to 300 in awardVerifiedRecoin() and awardLoginCoin(). The draft PR #32 store branch removes that truncation. Cycle 90's original finding was correct; the Cycle 92 correction and statement in its report were incorrect and must be disregarded. The ledger and Cycle 90/92 documents are being corrected in this cycle. No production data was touched.

## 9. Cycle acceptance and preservation

Read-only current-main source audit. No wallet, reward, policy, transfer, ledger, database, backup, permission, secret, canonical root or protected descendant was changed. No financial tests or mutations were run.

RE-112 through RE-117 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. RE-092 pre-operation backup gap also applies to updateRecoinPolicy and remains open.

**Next cycle:** Cycle 95 — design an additive RECOIN full-history/idempotency/genesis accounting migration and read-only reconciliation report; do not modify balances or database.
