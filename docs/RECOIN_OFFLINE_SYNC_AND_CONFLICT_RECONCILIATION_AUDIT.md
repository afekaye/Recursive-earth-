# RECOIN Offline Synchronization and Conflict-Reconciliation Audit

**Cycle:** 190  
**Scope:** RECOIN offline mutation capture, durable queuing, authenticated replay, idempotency, wallet/ledger conflict handling, and test coverage.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; additive audit on `docs/recursive-earth-500-cycle-ledger-2026-12-06`.  
**Method:** read-only inspection of the active RECOIN UI, shared API helper, offline IndexedDB helper, App synchronization coordinator, offline reconciliation HTTP route/store method, type definitions, and test script/test file. No network request, wallet read, contribution, reward, transfer, ledger mutation, queue mutation, database/Supabase operation, or runtime test was performed.

## Positive controls confirmed

- The shared `apiRequest()` helper sends authenticated fetch requests and throws an `ApiError` for unsuccessful responses; it does not falsely report a failed HTTP request as successful.
- The App synchronization coordinator checks whether IndexedDB queue reads are unavailable and avoids treating an unreadable queue as empty or clearing queued work.
- The existing server reconciliation route requires authentication.
- The backend rejects malformed entries, checks a base revision, blocks reconciliation while persistence is corruption-blocked, and rolls back the in-memory candidate if the persistence attempt reports an error.
- The generic offline replay allowlist is narrow: only descendant creation and descendant version evolution are eligible. Arbitrary endpoints are rejected rather than replayed.
- RECOIN transaction APIs continue to enforce their existing access predicates; this audit did not weaken or bypass them.

## Finding RE-299 — RECOIN writes have no durable offline transaction path

**Root cause:** the RECOIN UI submits LOVE contributions, value-registry entries, transfers, and Owner policy updates directly through `apiRequest()`. The API helper performs ordinary `fetch()` and reports failures; it has no offline outbox integration. The offline mutation type and reconciliation handler are descendant-oriented, and the backend allowlist only recognizes `POST /api/descendants` and `POST /api/descendants/:id/evolve`. No RECOIN mutation receipt, wallet revision, ledger revision, or financial conflict-resolution protocol is present in the inspected path.

**Impact/evidence:** while offline or after a network interruption, a RECOIN write is not durably queued for later settlement by this path. The user sees an error, and the form generally retains its in-memory fields, but there is no durable transaction record that can be safely resumed after reload/device restart. Conversely, simply adding RECOIN endpoints to the existing generic descendant replay allowlist would be unsafe: financial mutations need stricter source/recipient, consent, balance, and ledger invariants than descendant metadata changes. This is a missing capability against the agreed offline-first RECOIN requirement, not evidence that an existing transaction was lost or that an unconfirmed transaction succeeded.

**Preferred solution:** design and implement a separate Owner-governed RECOIN transaction outbox, only after explicit approval of the financial protocol:
1. Define a versioned immutable operation envelope with a cryptographically strong stable operation ID, authenticated actor ID, operation type, canonical payload hash, creation time, policy version, and explicit consent/approval evidence.
2. Persist pending operations in an actor-partitioned durable queue. Never store a confirmed/settled status locally before server acknowledgement.
3. Add server-side durable idempotency receipts bound to actor, operation ID, payload hash, and operation type. Reuse of an ID with a different payload must be rejected, not treated as an idempotent success.
4. Introduce authoritative wallet and ledger revisions (or an equivalent serialized transaction version) and compare-and-swap conflict handling. Stale operations must enter Owner/user review; never auto-merge balances.
5. Execute each approved operation as one atomic financial transaction: validate authorization, recipient, available balance, limits, frozen status, consent, evidence and policy; write balanced immutable ledger legs and wallet projections; persist the idempotency receipt in the same commit boundary.
6. Preserve pending/rejected/conflict/retry states across restart, sign-out, multiple devices and network loss. Keep queue partitions isolated by actor; do not replay one account's pending operations under another account.
7. Expose truthful UI states such as Draft, Queued Locally, Awaiting Server, Conflict Review, Rejected, and Confirmed. Only server-verified receipts may display Confirmed or settled RECOIN.
8. Keep the current descendant reconciliation route separate; do not broaden it to financial endpoints as a shortcut.

**Alternative / safe interim:** keep RECOIN write operations online-only and explicitly label them as requiring a live connection. Preserve the user's unsent form values as a local draft if that storage behavior is separately approved, but do not queue or replay financial intent. Continue allowing read-only cached displays with a clear last-updated timestamp and stale-data warning. This is safer than attempting financial replay without transaction receipts and revision control.

**Required resources and dependencies:** Owner approval of the RECOIN offline transaction constitution and conflict policy; the already proposed append-only event-ledger/atomic transaction architecture; actor-scoped queue storage; durable receipt storage; migration design only after separate database approval; user-facing conflict-review workflow; deterministic failure-injection fixtures. No database or Supabase change is authorized by this audit.

**Security and data-preservation implications:** never treat local intent as money movement; never award, transfer, borrow, lend, or settle while disconnected; never infer consent from queue presence; preserve all existing wallet and ledger history; prevent cross-account replay and same-ID/different-payload substitution; keep external sharing and cloud-sync activation disabled unless separately authorized.

**Verification criteria:** offline submission survives reload without being marked settled; same operation ID + same actor + same payload replays exactly once; same ID with different payload is rejected; another actor cannot replay or inspect the operation; sign-out/account-switch cannot transfer queue ownership; stale wallet/ledger revision enters review without balance change; insufficient/frozen/unauthorized/consent-missing cases remain rejected; simulated response loss after commit recovers from the durable receipt; crash between ledger and wallet writes cannot produce partial accounting; all ledger legs balance; wallet projections reconcile from the immutable ledger; queue clearing occurs only after a verified server receipt; property-based and concurrency tests cover duplicate/reordered/replayed submissions.

**Approval/status:** Owner approval is required before any financial schema, API, UI, persistence, replay, reward, transfer, or conflict-resolution implementation. Inspected; capability gap confirmed statically; preferred design and safe interim alternative documented; no code/state/queue/wallet/ledger/database/Supabase changes; no runtime tests; not independently verified.

## Revalidation — existing offline replay findings, not new IDs

- **RE-43 / Cycle 43:** the shared queue is not actor-partitioned, sign-out leaves it intact, and server replay binds queued items to the currently authenticated actor. This remains a cross-account replay risk; it is not counted again.
- **RE-31 / Cycle 31:** durable idempotency receipts, actor/payload binding, and restart-safe replay remain unresolved in the generic offline protocol. The current `processed_tx_ids` set is global and bounded to the newest 2,000 IDs; it does not bind IDs to an actor or payload hash. Revalidated, not recounted.
- The generic reconciliation route accepts an array but the inspected handler has no explicit item-count ceiling; this requires a separate bounded-batch/resource-budget review before increasing offline traffic. No stress test was run and no exploitation is claimed.

## Remediation register and cycle acceptance

- RE-299: inspected; RECOIN offline capability gap confirmed; preferred dedicated financial outbox and safe online-only alternative documented; Owner approval required before implementation.
- RE-43 and RE-31: revalidated without duplicate IDs; their prior actor-isolation and replay-integrity remedies remain open.
- No financial operation, queue replay, live balance query, database/Supabase request, or source/state change occurred.
- **Exact next action:** Cycle 191 — inspect offline snapshot confidentiality, local at-rest exposure, actor separation, and retention behavior for cached ecosystem/RECOIN data. Read-only; do not read real user snapshots or modify browser storage.

**Meaningful cycles completed:** 131  
**Target:** 500  
**Last verified documentation checkpoint:** pending commit and subsequent ledger fetch.

**Cycle acceptance:** one distinct missing RECOIN capability has a root cause, multi-file evidence, preferred implementation, safe interim alternative, dependencies, security/data implications, Owner approval gate, and measurable verification criteria. Existing replay findings are explicitly revalidated rather than recounted.


> **Ledger reconciliation note (7 December 2026):** This file is an uncounted duplicate supplemental investigation created after the canonical Cycle 190 audit (`docs/RECOIN_OFFLINE_SYNC_AND_CONFLICT_AUDIT.md`) had already been recorded. It introduces no additional cycle or distinct finding. Preserve this file as historical evidence; the canonical Cycle 190 deliverable and tally remain authoritative.
