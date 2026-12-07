# RECOIN Ledger History Pagination and Durability Revalidation

**Supplemental status:** non-counted RECOIN revalidation; Cycle 204 is reserved for backup-manager safety.  
**Scope:** current-main RECOIN transaction paths, ledger-history accessibility, idempotency receipts, wallet projection, durable commit behavior, pending approval state and regression coverage.  
**Baseline:** current source on docs/recursive-earth-500-cycle-ledger-2026-12-06.  
**Method:** read-only inspection of server/store.ts, server.ts, recursiveEarth.ts, RecoinEconomyView.tsx, economyAndAtomicAccess.test.ts and the progress ledger. No wallet, balance, policy, reward, contribution, loan, transfer or ledger data was read from a live deployment or modified. No financial operation or runtime test was run.

## Positive controls confirmed

- RECOIN access is explicitly checked before the status and transfer routes.
- Peer-to-peer user transfers remain paused pending Verified Loved Ones verification, recipient consent and Owner authorization.
- Transfer amounts are rounded and non-positive/invalid-to-zero inputs are rejected before balance mutation.
- Transfer destination checks reject self-transfer, frozen wallets and non-canonical Treasury destinations; non-Owner transfers to reserve/intelligence/descendant wallets are denied.
- Owner policy update route is Owner-only.
- The current test file covers access/privacy predicates, transfer guardrails and wallet bootstrap behavior. It contains no pagination or >80-entry ledger-history test and no complete financial persistence-failure/idempotency matrix.

## Finding RE-346 — RECOIN history is silently capped at 80 entries with no pagination or completeness indicator

**Root cause/evidence:** `getRecoinState()` returns `this.state.recoin_ledger.slice(0, 80)` for the Owner. For non-Owners it filters entries to the actor's own recipient/source/wallet scope and then applies `.slice(0, 80)`. The `GET /api/recoin/status` route returns this object without a cursor, page token, total count or has-more indicator. `RecoinEconomyView.tsx` renders only the returned `ledger.map(...)` and labels it “Auditable RECOIN Ledger ({ledger.length})”; no load-more or pagination control was found.

**Impact:** once the underlying ledger contains more than 80 relevant entries, older entries are not accessible through the normal status API or the inspected RECOIN UI, even while some of those entries remain in the local state array. The UI count is the returned page size, not the total historical record count. This is an additional visibility limit beyond the existing 300-entry truncation finding RE-286/RE-045; it is not a duplicate of the underlying ledger-retention defect.

**Preferred solution:** add cursor-based server-side pagination over a stable ordering key (monotonic journal sequence, or immutable created_at + id tie-breaker) with total_count/has_more and a consistent snapshot/revision token. Keep Owner-wide and actor-scoped queries separate; a non-Owner must only receive their own permitted entries. The future append-only journal must provide complete history and archive traversal without truncation. The UI must show page position and whether history is complete or archived.

**Alternative:** provide an Owner-approved, access-scoped statement export and a read-only archive browser until the full pagination API is implemented. Never silently imply that the first 80 entries are the complete ledger.

**Dependencies/resources:** Owner approval for API/UI and financial-history access contract; stable journal sequence/cursor; archive traversal; privacy/RLS-equivalent actor filtering; test fixtures with more than 80 events.

**Security/data implications:** no financial history was changed. Preserve all existing entries. Do not expose another user's ledger entries, email or counterparty data through pagination. Cursor tokens must be bound to the authenticated actor and query scope.

**Verification criteria:** create more than 80 isolated test entries for Owner and two users; retrieve all pages and prove no omissions/duplicates under stable snapshot; prove one user cannot request another user's cursor or see their entries; confirm total_count and has_more match the authoritative dataset; verify new entries arriving during paging do not reorder or duplicate previously returned rows.

**Approval/status:** Owner approval required before changing financial-history API/UI. Inspected; 80-entry cap and absence of pagination confirmed statically; preferred and alternative remedies documented; no source/ledger/wallet/permission change; no runtime test; not independently verified.

## Revalidation — existing RECOIN findings, not new IDs

- **RE-045 / RE-286:** reward/login issuance truncates the mixed ledger to 300; transfer rows are single-sided and can later be removed by truncation.
- **RE-046 / RE-160:** transfer, award and login paths call void persistence and can return success-shaped results without a durable receipt.
- **RE-061 / RE-287:** transfer request has no caller-stable idempotency key; a retry generates a fresh random event ID.
- **RE-048:** awardVerifiedRecoin() can create pending_owner_approval entries, but current-main store/server/UI contains no approve/reject/release workflow for those entries.
- **RE-065:** LOVE contribution status can be set to verified while the associated reward remains pending Owner approval.
- **RE-050:** awardVerifiedRecoin() does not consistently enforce frozen-wallet semantics.
- **RE-213 / RE-293:** Owner balance projections sum awarded credits without subtracting sender debits and do not reconcile against all wallet buckets.
- **RE-214:** transfer note is unbounded persistent input under the 10 MB JSON body limit.
- **RE-218 / RE-219 / RE-295:** transfer and reward unit precision/rounding policy remains unresolved.
- **RE-288:** intelligence-pool reward credit can be double-counted and lacks a separate ledger posting.
- **RE-289–RE-292:** reward evidence, LOVE approval, negative-challenge validation and ULVEES Treasury settlement gaps remain open.
- **RE-296 / RE-297:** Treasury reserve enforcement and total-supply reconciliation remain open.
- **RE-298 / RE-299:** borrowing/lending lifecycle and durable RECOIN offline outbox remain unimplemented.

## Current-main transaction-path matrix

| Path | Current observed behavior | Existing remediation IDs |
|---|---|---|
| Transfer | Updates source/destination balances; one recipient-side ledger row; random event ID; no stable retry key; audit + second persistence call | RE-045, RE-046, RE-061, RE-160, RE-287 |
| Verified reward | Mutates wallet and ledger; pending threshold can create an unreleasable pending row; no consistent frozen-wallet check; optional intelligence pool credit | RE-048, RE-050, RE-065, RE-288, RE-289 |
| Login reward | Has session/day controls but ledger and dedupe history are bounded; persistence result is not propagated | RE-046, RE-128, RE-160, RE-286 |
| LOVE contribution/ULVEES | Description-derived score and reward/approval state are not cleanly separated; settlement and ledger legs are not one durable transaction | RE-065, RE-290, RE-291, RE-292 |
| Read/report | Owner balance is credit-ledger-derived; user and Owner ledger responses are capped at 80; no page cursor | RE-213, RE-293, new RE-346 |
| Offline | No durable RECOIN mutation outbox/replay receipt | RE-299 |

## Evidence and test status

- `server/store.ts` blob `030aee399229c5a0a5975eac80343fec101173f3`: `getRecoinState()` caps both Owner and actor-scoped ledger arrays at 80; `transferRecoin()` writes a fresh random event ID and one recipient-side ledger row; it calls `recordAudit()` and then `persistToDisk()`.
- `server.ts` blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`: `GET /api/recoin/status` returns `getRecoinState(user)`; `POST /api/economy/transfer` accepts destination, amount and note but no idempotency key.
- `src/components/desktop/RecoinEconomyView.tsx` blob `0f6d16cdcbd5d0da52a48eece3613b4e290c9aa8`: ledger renders the returned array; no pagination/load-more/cursor control found.
- `tests/economyAndAtomicAccess.test.ts` blob `b3fb9c13159eaddf4f742736a7dcfe7d6f20ae9a`: five named tests cover access, privacy, transfer guards and wallet bootstrap; no ledger pagination, transfer idempotency or transfer/reward/login persistence-failure test found.
- Source SHAs are unchanged from prior RECOIN audits; this is a revalidation of existing defects plus the distinct 80-entry history-access finding. No tests were executed.

## Remediation register and cycle acceptance

- RE-346: inspected; normal RECOIN history API/UI silently caps results at 80 without pagination or completeness metadata; cursor pagination and archive traversal designed; Owner approval required.
- Existing RE-045/046/048/050/061/065/160/213/214/218/219/286–299 revalidated; no duplicate IDs assigned.
- No code, financial data, wallets, ledger entries, policy, database/Supabase or production state changed.

**Meaningful cycles completed:** 149 (raw tally; provisional)  
**Target:** 500  
**Last verified documentation checkpoint:** pending report commit and ledger update.  
**Exact next action:** Cycle 204 — audit the backup-manager no-delete correction path, immutable backup-manifest verification and archive-inclusion design; read-only, no backup create/delete/restore.

**Cycle acceptance:** one distinct financial-history access defect has a root cause, code/test evidence, preferred and alternative solutions, dependencies, security/data implications, Owner approval gate and measurable verification criteria. Existing RECOIN defects are revalidated, not recounted.


> **Cycle reconciliation:** this report is a supplemental RECOIN revalidation, not Cycle 204. Its distinct 80-entry history visibility issue is RE-346. It does not increment the cycle tally; Cycle 204 remains reserved for the backup-manager safety audit.
