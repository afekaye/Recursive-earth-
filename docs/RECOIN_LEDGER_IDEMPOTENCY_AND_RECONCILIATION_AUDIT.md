# RECOIN Ledger Integrity, Balance Reconciliation and Transaction Idempotency Audit

**Cycle:** 185  
**Scope:** reward issuance, login reward, wallet transfer, ledger retention, idempotency keys, intelligence-pool accounting and wallet/ledger reconciliation.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `awardVerifiedRecoin()`, `awardLoginCoin()`, `transferRecoin()`, `getEconomyOverview()`, `getRecoinState()`, all `intelligence_pool_id` call sites and transfer API route. No transaction, reward, transfer, replay, balance query against live state, database/Supabase action or production request was executed.

## Positive controls confirmed

- RECOIN access is checked against current Owner-granted permission; restricted/suspended users are denied.
- Peer-to-peer user transfers are paused until Verified Loved Ones relationship verification, recipient consent and Owner authorization are recorded.
- User-to-reserve/intelligence/descendant transfers are Owner-restricted; frozen wallets are blocked.
- Generosity balance is ring-fenced and only earned balance is transferable.
- `awardVerifiedRecoin()` accepts a server-provided `dedupeKey` and checks it against recent ledger entries; it also checks daily duplicate reason and daily user cap.
- Login reward has a session-ID duplicate guard and a per-user cooldown.
- The transfer API requires authentication and RECOIN access.

## Finding RE-286 — reward functions truncate the financial ledger to 300 entries

**Root cause:** both `awardVerifiedRecoin()` and `awardLoginCoin()` assign `this.state.recoin_ledger = ledger.slice(0, 300)` after prepending a new entry. No immutable archive or preservation copy is created before older entries are dropped. Other paths, such as `transferRecoin()`, append without the same cap, so a later reward can truncate prior transfer history too.

**Impact/evidence:** financial history beyond the newest 300 entries can be removed from the primary ledger. This makes the ledger non-immutable, prevents complete balance replay, and makes `getEconomyOverview()` issuance totals incomplete. The reward dedupe check and daily-cap calculation also read only the truncated ledger, so old event IDs/reasons and same-day awards can fall out of the guard window when overall ecosystem activity is high. No ledger was read or modified.

**Preferred solution:** stop truncating the authoritative RECOIN ledger. Use append-only immutable transaction history with stable IDs and verified archival; keep only a bounded recent view/index in memory. Deduplication and daily caps must use durable indexes/aggregates derived from the full verified history, not the latest 300 entries. Archive before any compaction and preserve all original entries.

**Alternative:** maintain an append-only transaction store plus materialized wallet snapshots and a verified event-ID index, with deterministic replay from a checkpoint. This requires explicit snapshot versioning and independent reconciliation.

**Dependencies/resources:** Owner-approved ledger retention contract; archive/index integrity from RE-281/282; balance replay specification; atomic persistence/transaction result from RE-160; immutable event ID policy.

**Security/data implications:** do not delete, rewrite or synthesize historical financial records. Existing balances and entries must remain intact. Any migration must preserve every ledger ID, amount, status, event ID, recipient and provenance field. No external financial commitment is authorized.

**Verification criteria:** synthetic ledger beyond 300 entries remains fully retrievable; reward/transfer append never removes older IDs; replay of archived event IDs is rejected; daily cap uses complete same-day history; wallet replay from genesis/checkpoint equals every wallet snapshot; restart and archive corruption tests preserve all transactions; independent reconciliation report matches total issued/transferred/burned and balances.

**Approval/status:** ledger schema/retention changes require explicit Owner approval. Inspected; truncation and limited dedupe basis confirmed statically; solution and alternative designed; no live ledger access or runtime tests; not independently verified.

## Finding RE-287 — wallet transfers have no request idempotency key and generate a new event ID on every retry

**Root cause:** `transferRecoin()` accepts only destination wallet, amount and note. The HTTP route does not require or pass an idempotency key. Each call creates a fresh random `event_id: xfer:<random UUID>`; it does not check a caller transaction ID or processed-transfer registry.

**Impact/evidence:** if a client sends a valid transfer, the server commits it but the response is lost, and the client retries the same request, the retry is treated as a new transfer with a new event ID and can debit/credit the wallets again. Sufficient earned balance permits repeated duplicate transfers. This is a confirmed static absence of request-level idempotency; no transfer was executed.

**Preferred solution:** require a caller-generated idempotency key for every transfer, scoped to actor and operation. Persist a unique transaction record with request hash, source/destination, amount, result and status. On retry, return the original result for the same key+same request; reject reuse of the same key with different request contents. The idempotency record and both wallet mutations plus ledger entry must commit atomically.

**Alternative:** derive a deterministic transfer ID from a client transaction ID and reject any duplicate ID already present in the durable full ledger/idempotency index. A bounded in-memory cache or recent-ledger scan is insufficient.

**Dependencies/resources:** Owner-approved transfer contract; durable idempotency index; atomic multi-wallet commit; client offline queue integration; RE-COIN ledger immutability from RE-286.

**Security/data implications:** preserve current Owner and Verified Loved Ones constraints, frozen-wallet checks and earned-balance ring-fence. Do not change transfer permissions or enable peer-to-peer transfers as part of this fix.

**Verification criteria:** same request/key replayed repeatedly produces exactly one debit, one credit and one ledger event; same key with altered amount/destination is rejected; concurrent duplicate requests produce one commit; crash between staging/commit is recovered idempotently; independent wallet reconciliation matches the ledger; no duplicate transfer on client retry.

**Approval/status:** API/transaction contract change requires Owner approval. Inspected; no idempotency key or duplicate check confirmed statically; solution and alternative designed; no transaction/runtime test; not independently verified.

## Finding RE-288 — intelligence-pool rewards increase both recipient and pool balances for one ledger entry

**Root cause:** when `awardVerifiedRecoin()` receives `intelligence_pool_id`, it increments the recipient's `balance` and `earned_balance`, and also increments the intelligence pool's `balance` and `intelligence_balance` by the same `finalAmount`. It creates only one ledger entry, whose `wallet_id` is the recipient wallet. `getEconomyOverview()` includes intelligence wallet balances in `total_circulating`.

**Impact/evidence:** for the four inspected call sites that supply an intelligence pool, one reward event can increase the sum of wallet balances by twice the ledger amount, while the ledger records only the recipient credit. The intelligence pool credit has no corresponding ledger entry or source debit. This creates an accounting/reconciliation mismatch and can overstate circulating supply. No reward was issued and no live balances were read.

**Preferred solution:** define whether intelligence pools are actual wallets or non-monetary attribution counters. If they are wallets, use a balanced transfer/issuance transaction with explicit source debit and separate ledger legs, and ensure total supply changes only by the authorized issuance amount. If they are attribution counters, store them in a separate non-wallet metrics structure and exclude them from wallet balances/circulating supply. Do not increment both monetary wallets for one issuance.

**Alternative:** represent each reward as a balanced multi-leg journal entry (debit source/issuance account, credit recipient, and optional non-monetary attribution dimension) and calculate supply from the accounting model rather than summing duplicated counters.

**Dependencies/resources:** Owner-approved accounting model for intelligence pools; chart of accounts; double-entry/reconciliation rules; migration design; RE-284/285 genesis and provenance policy.

**Security/data implications:** do not change current balances or move funds until the Owner approves the accounting interpretation. Preserve all existing wallet/ledger history and mark unverified amounts separately; do not treat duplicate pool credits as confirmed value.

**Verification criteria:** a single reward of amount A changes total monetary supply by exactly the approved amount; all wallet balance changes have matching ledger legs; intelligence attribution counters do not inflate wallet totals; replay from ledger matches every wallet; reports distinguish monetary balances from non-monetary metrics; independent reconciliation has zero unexplained difference.

**Approval/status:** accounting semantics and any balance correction require explicit Owner approval. Inspected; double-credit/no-pool-ledger mismatch confirmed statically; preferred/alternative solutions designed; no live reward/balance/ledger access or runtime tests; not independently verified.

## Revalidation — existing RECOIN findings and durability

- **RE-284:** startup migration and `ensureWallet()` can create default non-zero wallets; `getEconomyOverview()` calls `ensureWallet()`, so a missing user wallet can be seeded during a read path. This expands the existing automatic-seeding finding; no duplicate ID.
- **RE-285:** seeded balances have no corresponding genesis ledger entries; remains open.
- **RE-160:** reward/transfer methods call void `persistToDisk()` and can return success without checking durable commit result. Transfer also calls `recordAudit()` (which persists) then `persistToDisk()` again; this is duplicate write amplification plus the existing durability issue, not a new ID.
- `awarded_login_session_ids` is capped at 500 and `processed_tx_ids` at 2000; these bounded replay indexes need a durable-retention policy, but no public direct login-session replay path was established in this review. Track as a dependency, not a confirmed exploit.
- Offline descendant reconciliation does add successful IDs to the in-batch processed set after durable persistence; no same-batch duplicate bug was found.

## Remediation register and cycle acceptance

- RE-286: inspected; authoritative ledger truncation and bounded dedupe basis confirmed; immutable archive/full-history solution designed; Owner approval required.
- RE-287: inspected; wallet transfer lacks request idempotency; atomic idempotent transfer solution designed; Owner approval required.
- RE-288: inspected; intelligence pool double-credit without matching ledger leg confirmed; accounting-model alternatives designed; Owner approval required.
- RE-284/285/160 revalidated; no duplicate IDs.
- No wallet/ledger state was queried, no reward/transfer/replay was executed, and no database/Supabase/production/source change occurred.
- **Exact next action:** Cycle 186 — audit RECOIN reward eligibility and evidence validation at every issuance call site, including internal source verification, duplicate-source binding, Owner approval thresholds and anti-gaming checks. Read-only; do not trigger or issue rewards.
- **Meaningful cycles completed:** 126
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** three distinct RECOIN accounting/idempotency defects have root causes, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Related seed/durability issues are revalidated without double-counting.
