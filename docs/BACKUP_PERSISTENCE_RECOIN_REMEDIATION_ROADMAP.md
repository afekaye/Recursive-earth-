# Recursive Earth — Ordered Backup, Persistence and RECOIN Remediation Programme

**Cycle:** 63  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Consolidated implementation proposal only. No production changes authorized or applied by this document.

## 1. Objective and non-negotiable constraints

Resolve the backup, recovery and RECOIN integrity findings in dependency order while preserving all existing state, backups, identities, audit history, canonical roots and protected descendants.

Do not deploy or modify main, SQL/Supabase/database, live financial state, permissions, secrets or external services under this proposal. Production code changes require explicit Owner approval and separate release approval. Stage 1B remains unauthorized.

## 2. Prioritized remediation register

| Priority | Issue(s) | Required outcome | Dependency / gate |
|---|---|---|---|
| P0 — preserve recovery artifacts | RE-067 | No automatic deletion of existing backup archives/manifests | Owner approval for source change |
| P0 — immutable verification | RE-068 | Verification never rewrites backup archive or manifest | Separate append-only verification report |
| P0 — migration safety | RE-070 | No startup migration commit unless pre-migration backup is created and verified | RE-067, RE-068 |
| P0 — persistence truthfulness | RE-060; prior directory-fsync finding from Cycle 2 | Financial APIs never report committed unless authoritative primary commit is durable and verified | Typed persistence result, journal/receipt design |
| P0 — state acceptance | RE-072 | Version-aware strict validation; incomplete states fail closed | Historical schema inventory and fixtures |
| P1 — recovery-source integrity | RE-071 | Last-good accepted only after independent integrity validation | Versioned integrity envelope and compatibility plan |
| P1 — bounded recovery resources | RE-069 | Local backup verification has compressed and expanded size bounds | Measured legitimate state sizes |
| P1 — transfer replay protection | RE-061 | Stable caller idempotency key, actor/payload binding, durable receipt | RE-060 |
| P1 — immutable financial history | RE-062 | Append-only journal and permanent idempotency index; no 300/500 truncation | Storage/retention design |
| P1 — composite LOVE settlement | RE-064 | Contribution, registry, ULVEES, reward and wallet postings commit atomically | RE-060, RE-061 |
| P1 — approval semantics | RE-063 | Only explicit Owner action sets owner_approved | Review workflow |
| P1 — truthful status reporting | RE-065, RE-066 | Separate contribution review, approval, reward and settlement states shown to users | State machine and API contract |

## 3. Ordered implementation stages

### Stage A — Backup preservation and read-only verification
1. Inventory existing backup directories/manifests read-only; capture counts, sizes and hashes without changing files.
2. Apply approved patch removing automatic backup pruning.
3. Make verification read-only; append verification reports separately.
4. Add capacity monitoring and Owner alerts; pause noncritical backup creation rather than delete old archives.
5. Add >50 manual and >80 pre-operation retention tests, plus byte-for-byte verification immutability tests.

**Acceptance:** no automatic path unlinks/overwrites an existing archive or manifest; backup verification leaves artifact bytes unchanged; all prior fixtures remain hash-valid.

### Stage B — Safe startup migration and recovery
1. Inventory supported historical state schemas and required/optional fields.
2. Implement strict version-aware validation.
3. Require verified pre-migration backup before committing any persistent startup backfill.
4. Add versioned last-good integrity envelope and safe legacy fallback.
5. Add bounded compressed/decompressed archive verification.
6. Fault-inject backup creation, manifest write, hash mismatch, last-good tampering, disk full, rename/fsync errors and crash points.

**Acceptance:** no unverified/incomplete state is promoted; failed pre-migration backup leaves original primary bytes unchanged; last-good tampering is rejected; backup artifacts remain immutable; verified restore is reproducible.

### Stage C — Explicit persistence and financial commit boundary
1. Inventory every mutation caller using persistToDisk().
2. Design typed persistence outcomes and a candidate-state transaction wrapper.
3. Establish the authoritative commit boundary: primary durable commit and read-back/hash confirmation before a committed receipt.
4. Treat secondary last-good failure as committed-but-degraded only if primary commit is proven; otherwise no success receipt.
5. Resolve in-memory candidate state on failure; prevent failed candidates from remaining authoritative.
6. Test primary write, rename, fsync, read-back, last-good, corruption-blocked and crash-after-commit-before-response cases.

**Acceptance:** every financial response maps to durable commit state; no false success; no lost acknowledged critical transaction in tested fault cases; clear needs-reconciliation for ambiguous outcomes.

### Stage D — RECOIN journal, idempotency and history
1. Add stable caller idempotency keys bound to actor and canonical payload.
2. Store immutable financial events and idempotency index outside bounded UI projections.
3. Remove truncation of authoritative RECOIN history and login-session replay guards.
4. Introduce verified archive segments and restore/reconciliation reports.
5. Reconcile each wallet's balance to the full journal before migration cutover.

**Acceptance:** >300 rewards and >500 login sessions remain fully represented; archive/restore preserves all history and dedupe; retries and concurrent duplicate requests create one financial effect.

### Stage E — LOVE/ULVEES atomicity and status semantics
1. Refactor reward issuance into a non-persisting planning helper inside a single composite transaction.
2. Commit reward, wallet/pool postings, contribution, registry item, ULVEES record and idempotency receipt together.
3. Make Owner approval an explicit audited action, independent of reward amount.
4. Separate contribution review, Owner approval, reward and settlement statuses.
5. Show those states in the UI without implying external monetary value.

**Acceptance:** either all related records/postings commit exactly once or none; no orphan rewards; only Owner can approve; UI state is accurate for every status combination.

## 4. Test and independent verification strategy

- Unit tests for validators, status transitions, idempotency, receipt contents and immutable archive hashes.
- Integration tests using disposable temporary directories and disposable databases only after Owner approval.
- Fault injection at each filesystem/transaction boundary.
- Recovery drills on copied fixtures; never use the live canonical data as a destructive test target.
- Independent source review of diffs and exact CI head SHA.
- Backup inventory/hash comparison before and after every migration.
- Balance-to-journal reconciliation before and after every financial migration.
- Security review for authorization, replay, split-brain, secrets and privacy.
- Canary and rollback plan before any production release.

A green model test does not prove production correctness. A successful build does not prove backup restore. A code change does not prove financial integrity. Each layer of evidence must be reported separately.

## 5. Approval boundaries

The Owner has approved the architectural direction and the mandatory fix-or-solution operating rule. The following still require explicit approval before production implementation:
- changes to backup retention and startup migration behavior;
- changes to persistence/financial commit semantics;
- RECOIN idempotency/history storage or database schema;
- LOVE/ULVEES status/API/UI changes;
- infrastructure, cloud storage/provider, costs and deployment;
- historical data reconciliation or correction.

No live transfer, reward, reversal, archive deletion, backup rewrite, migration or database write may be used as a test.

## 6. Current status and exact next action

- **Design/analysis:** ordered stages and dependency gates documented.
- **Implemented in production:** none of the above remediation stages.
- **Tested:** isolated RECOIN/three-layer models have separate CI evidence; those do not verify production backup or RECOIN code.
- **Awaiting Owner approval:** source changes listed in section 5.
- **Blocked:** production implementation until required approval and test fixtures/resources are available.

**Exact next action:** review the minimal non-destructive backup retention and read-only verification patch proposals first (P0), then authorize or decline those source changes. Until then, continue read-only inspections and isolated fixtures without touching main or live data.


## 7. Active remediation register addendum — Cycles 133–135

This additive register update preserves all earlier entries and their status. It does not mark any item fixed. Each entry remains open until an approved implementation is tested and independently verified.

| Issue | Finding / root cause | Current state | Required resolution | Approval gate | Next action |
|---|---|---|---|---|---|
| RE-223 | Shared desktop stores window metadata but has no generic child-draft checkpoint contract; dirty status is cleared in snapshots/restoration | Identified; investigated; solution designed; awaiting approval; not implemented/tested | Versioned per-app bounded checkpoint/recovery adapter, user/app ownership, integrity/schema validation, explicit recovery UI; alternative app-owned durable autosave and recovery status | Owner approval for draft schema, sensitive-data policy, encryption and retention | Inventory editable apps and classify draft data; approve a minimal low-sensitivity proof of concept |
| RE-224 | IndexedDB save waits for transaction completion but collapses all failures to boolean; no quota estimate or persistent-storage status; browser eviction/crash retention unverified | Identified; investigated; solution designed; awaiting approval; not implemented/tested | Typed failure outcomes; safe diagnostics; optional quota estimates; persistent storage request only under approved transparent policy; preserve prior committed snapshot; alternative treat IndexedDB as cache and require approved independent backup | Owner approval for storage permission policy, snapshot integrity/last-good format, retention and backup destination | Approve typed result contract and storage capability UX; build test adapter and fault-injection suite |
| RE-225 | Ecosystem requests are not bound to immutable authenticated-session generation; logout/account transition does not invalidate in-flight responses or synchronously clear account-derived UI state | Identified; investigated; solution designed; awaiting approval; not implemented/tested | Auth generation/instance ID; abort in-flight requests; guard all response/fallback/snapshot writes; clear/quarantine prior account state before next desktop renders; account-bind offline queue | Owner approval for auth lifecycle, API contract, in-memory reset and queue schema | Approve session-generation guard; implement deferred-promise tests before source changes |

### Mandatory follow-up and closure rules

- RE-223, RE-224 and RE-225 are **open**. A documented remedy is not a fix.
- Revisit these items in subsequent cycles; do not count repeated status checks as new meaningful cycles.
- For each approved implementation, record source diff, exact test commands/results, failure-injection evidence, independent review and regression status.
- Never clear or overwrite existing snapshots, queues, backups or user data as a remediation shortcut.
- Keep Cycle 134 and Cycle 135 evidence as static inspections only; neither includes runtime tests or a reproduced incident.
- Next remediation follow-up: Cycle 136 must trace every offline mutation enqueue/update/replay/clear call site and determine whether account ownership is bound before replay. Do not replay or mutate the queue during the audit.

## 8. Active remediation register addendum — Cycle 153

This update is additive. It preserves earlier entries and does not mark any source issue fixed.

| Issue | Finding / root cause | Current state | Required resolution | Approval gate | Next action |
|---|---|---|---|---|---|
| RE-239 | Express 4 async route/middleware rejections and parser failures have no complete centralized safe error boundary on main | Identified in Cycle 152; no source change or runtime reproduction; open | Shared async forwarding for every async route/middleware; final four-argument error middleware; typed safe JSON errors and restricted redacted diagnostics; map parser errors | Owner approval for server error contract, diagnostic/logging policy and source integration | Review isolated helper candidate; inventory all async handlers; propose complete non-breaking patch and tests |
| RE-240 | Main CI/test script has no targeted Express async rejection, parser-error or safe HTTP error-contract tests | Identified in Cycle 153; static configuration review only; open | Port/review helper tests from `hardening/identity-session-boundary`; add HTTP-level boundary tests; include in CI on PR/main; preserve auth/Owner gating | Owner approval for test harness and any API/error-contract changes; dependency addition separately approved | Prepare a narrow test/source proposal using existing Node test runner and Express dependency |

### RE-240 acceptance and closure

- Every async route and async middleware has an explicit forwarding strategy and appears in a reviewed route inventory.
- Rejected promises, synchronous throws, malformed/oversized/aborted JSON and response-already-sent cases are tested through an isolated HTTP server.
- Public responses contain no stack traces, paths, raw provider errors, request bodies, credentials or sentinel secrets.
- CI runs the tests on pull requests and main pushes; exact head SHA and results are recorded.
- The helper's two unit tests alone do not close RE-239 or RE-240. No issue is closed until complete integration and independent verification.

**Cycle 153 status:** documentation only; no code/workflow/dependency changes; no tests/build/deployment executed. The separate branch is a reuse candidate, not a merged or production fix.

**Next read-only task:** Cycle 154 — inspect offline mutation account ownership, queue replay identity and server idempotency scope without touching the queue.

## 9. Active remediation register addendum — Cycle 154

This update is additive; it does not authorize queue migration, replay, deletion or source changes.

| Issue | Finding / root cause | Current state | Required resolution | Approval gate | Next action |
|---|---|---|---|---|---|
| RE-241 | Offline mutations have no originating account field; one shared IndexedDB queue is replayed under the currently authenticated actor; server idempotency keys are not actor/payload-bound | Identified in Cycle 154; read-only inspection; no incident reproduced; open | Account-scoped queue and server actor verification; preserve/quarantine legacy untagged records; actor + transaction + canonical-payload-bound receipts; optional scoped offline grants | Owner approval for queue schema, legacy handling, offline grants, idempotency semantics and source/API changes | Review a minimal non-destructive account-isolation design and cross-account test matrix |

### RE-241 acceptance and closure

- A's pending mutations remain preserved and cannot be listed or replayed as B's work after account switching.
- Only the matching authenticated account can replay its queue; server independently checks actor binding or a valid scoped offline grant.
- Idempotency receipts are scoped to actor, transaction ID and canonical payload; cross-actor/key reuse cannot clear another account's queue item.
- Creation ownership, audit attribution and any reward recipient match the verified originating actor; unauthorized evolution remains denied.
- Legacy untagged records remain intact and are quarantined for explicit review; no automatic reassignment or deletion.
- Tests cover two accounts in one browser, sign-out/sign-in, replay, duplicate IDs, changed payloads, restart and persistence failure.

**Cycle 154 status:** documentation only; queue contents were not accessed, replayed, changed or cleared. No code, database, SQL, permission or deployment changes.

**Next read-only task:** Cycle 155 — examine offline revision/conflict semantics and client queue acknowledgement behavior without touching live queue data.

## 10. Active remediation register addendum — Cycle 155

| Issue | Finding / root cause | Current state | Required resolution | Approval gate | Next action |
|---|---|---|---|---|---|
| RE-242 | Client maps explicit `rejected_unauthorized` to `retry_required`; acknowledgement response is trusted without runtime completeness/ID/transaction validation | Identified in Cycle 155; static inspection; no queue changes or malformed-response injection; open | Add preserved terminal rejection/manual-review state; validate complete unique result mapping before any queue mutation; clear only on actor/transaction/payload-bound durable receipt | Owner approval for queue status/API schema and UI handling | Review response schema/state-machine proposal and fault-injection matrix |

### RE-242 acceptance and closure

- Explicit policy/authorization rejection is distinguishable from transient persistence/network failure and is not blindly retried.
- Stale revision remains conflict review; operational errors remain retryable; rejected records remain preserved for manual action.
- Missing, partial, duplicate, unknown or mismatched acknowledgement sets cause no queue deletion or status mutation until the full response is validated.
- Every successful acknowledgement matches one submitted mutation ID, transaction ID, authenticated actor and canonical payload hash.
- Same-base sequential operations continue to work; stale revision and cross-actor receipt tests pass.

**Cycle 155 status:** documentation only; no queue access or replay; no source/API/schema/SQL/deployment changes.

**Next read-only task:** Cycle 156 — inspect server-side offline batch validation and resource bounds without sending mutations.
