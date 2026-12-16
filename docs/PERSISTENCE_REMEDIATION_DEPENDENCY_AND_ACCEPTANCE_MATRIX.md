# Persistence Remediation Dependency and Acceptance Matrix

**Status:** documentation-only coordination artifact; no production implementation or authorization.
**Target:** existing draft PR #146, branch docs/persistence-archive-remediation-contract-2026-12-11.
**Reviewed base:** main at b26e12c1ec15377759ac540bac60be9c15c77473.
**Related artifacts:** PR #146 (persistence/backup/archive design); PR #147 (synthetic transaction and outbox models); PR #148 (real-store fault-injection plan); PR #120 (partial archive output-limit candidate); PR #124 (partial persistence hardening candidate).

This matrix coordinates those artifacts. It does not authorize source edits, merges, deployment, database changes, backup changes, or changes to protected identities/records.

## 1. Executive disposition

The remediation must be one ordered set of shared invariants, not independent fixes in each route.

> A mutation is not successful, visible as committed state, or eligible to trigger dependent external effects until its required local state generation and required backup evidence have reached a verified durable commit boundary.

Remote delivery is a separate post-commit concern. It must be durably queued with a stable idempotency key in the same local commit as the state mutation, then delivered and acknowledged through retryable outbox transitions.

PR #147 exercises parts of this protocol synthetically. It does not exercise RecursiveEarthStore, actual filesystem semantics, process termination, Supabase, or production authentication. PR #148 describes the next integration layer but is a plan, not a test harness. PR #146 records source findings and acceptance criteria but does not implement them.

## 2. Shared invariants and dependency graph

| ID | Shared invariant | Depends on | Must be true before |
|---|---|---|---|
| I-01 | Every persistence operation returns explicit committed, not_committed, or indeterminate with generation and verification evidence. | Contract definition | Any caller migration |
| I-02 | Candidate state is detached from published in-memory state until I-01 reports verified commit. | I-01 | Owner claim, hydration, transfers, restore, ordinary writes |
| I-03 | Required pre-operation backup has a verified persisted receipt; null, malformed, mismatched or unverifiable backup blocks the protected operation. | Backup reader integrity; I-01 receipt contract | Migration, restore, high-impact operations |
| I-04 | State generation uses one recoverable commit protocol; primary/last-good split writes cannot be mistaken for a completed transaction. | I-01; filesystem durability model | Any mutation claiming durable success |
| I-05 | Audit records and remote-delivery outbox entries commit with the triggering state mutation or through an explicitly defined durable audit transaction. | I-01, I-02 | Audit sync and profile sync |
| I-06 | Remote effects are delivered only from committed outbox entries; retries reuse stable idempotency keys and acknowledgements are durable. | I-05 | Supabase/profile/audit and other remote writes |
| I-07 | Startup migration, first-install initialization and recovery use explicit outcomes; only a verified committed generation permits writable service. | I-01, I-03, I-04 | Server readiness and write routes |
| I-08 | Backup archive and audit archive readers use bounded, single-open/identity-stable reads and validate metadata/payload relationships. | Actual measurements; format contracts | Restore, recovery and archive-list success responses |
| I-09 | Audit archive is inventoried and recovered as a separate durable domain; a state-only backup is not represented as complete audit-history protection. | I-08; lifecycle manifest/generation protocol | Backup completeness claims and restore readiness |
| I-10 | Real-store fault injection proves the invariants against isolated temporary storage and synthetic state. | I-01 through I-09 as applicable | Any production remediation proposal |
| I-11 | Session revocation and credential changes use a durable authentication authority; token verification enforces SID revocation and per-user auth generation across restart. | I-01, I-04 and an independently durable revocation/auth-generation authority | Logout or credential-change success |

Dependency order:

1. Define commit and backup receipt contracts (I-01, I-03, I-04), including the independent durable authority required for session revocation when the main state store fails (I-11).
2. Establish archive/resource measurements and bounded readers (I-08), without guessing production limits.
3. Build isolated real-store adapters and capture current behavior (PR #148).
4. Implement candidate-state commit and audit/outbox ordering (I-02, I-05, I-06).
5. Apply the shared transaction to startup, migration, hydration and recovery (I-07).
6. Coordinate audit archive inventory, backup and restore (I-09).
7. Run the complete real-store and platform-specific fault matrix (I-10).
8. Only after independent review and separate Owner approval, consider production implementation/release.

Archive measurement can proceed independently while the commit contract is specified. Production archive limits must wait for measured data.

## 3. Artifact crosswalk — what is and is not proven

| Artifact | Evidence it provides | Does not prove |
|---|---|---|
| PR #146 remediation contract | Source-based failure modes, caller classes, method-level findings and acceptance criteria. | Production fix, real-store test, runtime durability or current live-data condition. |
| PR #146 measurement/single-open design | Read-only measurement procedure; bounded single-open reader design; archive and audit archive test matrices. | Actual production backup distribution, safe numerical limits, measured host headroom, or implemented reader. |
| PR #147 transaction model | Synthetic candidate-state ordering, injected write/flush/pointer failures, recovery-required behavior and external-effect suppression. | Filesystem durability, real store behavior, process/power-loss semantics, production crypto or Supabase integration. |
| PR #147 outbox model | Synthetic enqueue/delivery/ambiguous-ack retry and receiver idempotency behavior. | Production outbox, real provider idempotency support or exactly-once remote delivery. |
| PR #148 real-store adapter plan | Safe temporary-directory adapter strategy and focused Owner claim, audit, hydration and synthetic RECOIN scenarios. | Implemented adapter, executed real-store tests or production-safe source changes. |
| PR #120 archive candidate | Decompressed-output ceiling in its candidate branch. | Compressed-input allocation bound, single-open guarantee, race resistance, measured limits or merged protection. |
| PR #124 persistence candidate | Some pre-operation backup gates and structured route failures in its candidate branch. | Complete caller coverage, atomic primary/last-good transaction, universal commit result, candidate-state publication or verified remote-effect ordering. |

The reviewed PRs remain drafts/unmerged. PR #147's two reported workflow runs completed successfully on its exact synthetic-model head; this validates only that candidate. PR #146 and #148 do not gain CI status by association.

## 4. Workstream plan and acceptance gates

### W0 — Evidence baseline and scope lock

**Work:** record exact base commit, source blobs, constructor/path behavior, all persistence callsites and all backup/archive consumers. Use read-only access. Capture current CI/test baseline.

**Acceptance:**
- Every source claim points to an exact immutable commit/blob.
- Every persistence caller is classified by mutation timing, audit, backup requirement, external effects, response and failure handling.
- No production file, database, backup, credential, permission, canonical root or descendant is changed.
- Existing safeguards are documented before refactoring.

**Blocker:** source inventory incomplete or baseline moved. Refresh evidence before proceeding; do not patch from stale line numbers.

### W1 — Commit and backup receipt contracts

**Work:** specify discriminated commit outcomes, generation identity, digest/verification evidence, backup receipt validation, recovery-required state and the actual platform durability boundary. Decide whether versioned immutable generations plus a commit pointer or another journaled protocol is appropriate.

**Acceptance:**
- No caller can interpret a caught persistence error as success.
- Primary/last-good partial writes have deterministic recovery semantics.
- Indeterminate is not silently downgraded to failure or success.
- A backup receipt is tied to the exact persisted artifact and verification result.
- Commit/audit recursion is avoided.

Do not assume that two independent renames are one transaction.

### W2 — Backup archive measurement and bounded read path

**Work:** run the documented read-only manifest/archive metadata inventory on the trusted host; measure host memory/CPU/disk headroom; design bounded single-open reading for each distinct archive consumer. Keep compressed state archives separate from audit JSON archives.

**Acceptance:**
- Actual valid archive count, trigger cohorts, size percentiles/maxima, anomalies and measurement date are reported.
- Host memory limit, baseline/high-water RSS, restore concurrency, parse amplification, CPU and temporary disk budget are measured.
- Chosen compressed and plaintext limits each have documented legitimate-workload and resource-budget justification.
- The file descriptor used for digest verification is the same byte stream used for decompression/parse; path replacement cannot substitute different bytes between verify and restore.
- Input, output, metadata, cumulative read and parsing work are bounded.
- No legitimate backup is pruned or rewritten to make the measurements pass.

**Blocker:** no access to real backup manifests or host telemetry. Continue design and synthetic tests; do not invent limits.

### W3 — Test-only real-store adapter and baseline fault harness

**Work:** implement only after explicit approval for source edits. Use existing constructor path options and temporary directories; add narrow internal filesystem, backup and remote-effect adapters. Keep adapters unavailable to HTTP/client/environment-controlled selection.

**Acceptance:**
- Default production dependencies are unchanged when no test adapter is supplied.
- Every test uses an isolated temporary root and synthetic data.
- Injected faults are deterministic by operation/path/call ordinal.
- Remote adapter records attempted effects without contacting real services.
- Tests prove existing behavior before any production logic change.
- Test adapters cannot select arbitrary live paths, credentials, identities or providers.

**Current status:** PR #148 is a plan only. No adapter implementation or real-store test execution has been established.

### W4 — Shared candidate transaction and outbox

**Work:** one shared transaction primitive for detached candidate state, staged audit entries, durable outbox enqueue, verified generation commit and state publication. Preserve prior committed state on failure. Remote delivery and durable acknowledgement are subsequent transactions.

**Acceptance:**
- A failed pre-commit write does not change published state.
- A commit uncertainty sets recovery-required and blocks later writes.
- No remote effect is attempted before local commit.
- A crash after commit but before delivery leaves a pending outbox record.
- Ambiguous remote acknowledgement retries with the same idempotency key.
- Receiver acceptance is not duplicated when acknowledgement commit fails.
- No API returns success for an uncommitted mutation.

**Current status:** PR #147 models these invariants synthetically; it does not implement them in the real store.

### W5 — Caller migration, ordered by risk

Migrate one caller family at a time to the shared primitive. Do not retain route-specific mutable lastPersistError checks as the final contract.

| Order | Caller family | Atomic unit | Required post-commit work |
|---:|---|---|---|
| 0 | Session revocation / credential change | SID tombstone or per-user auth-generation change, credential state where applicable, matching audit and outbox | Logout/password-change success only after durable auth commit; invalidate prior tokens according to policy |
| 1 | Owner claim / credential lifecycle | Owner credential, claim state, matching audit and outbox | Profile sync/session issuance only after commit |
| 2 | Audit/security events | Audit event, retention/index transition and outbox | Remote audit delivery |
| 3 | Supabase hydration | Validated merged state, conflict records, audit and outbox | Publish seals/state, then permitted outbound sync |
| 4 | RECOIN and financial ledger writers | Source debit, destination credit, transaction/ledger entry, audit and idempotency receipt | Separately authorized downstream notification |
| 5 | Composite domain workflows (LOVE/ULVEES, UCRE/Atomic Earth, checkpoint restore, offline reconciliation, passkey metadata) | All related child/parent records, lineage/revision/seals where applicable, audit and idempotency receipt | Publish the aggregate only after one verified commit; reconcile preserved external archive artifacts explicitly |
| 5 | Checkpoint/encrypted restore | Fully validated restored generation and displaced-record evidence | Publish restored state after verified commit |
| 6 | Offline reconciliation | Batch mutations, revision and processed transaction receipts | Acknowledge only committed mutations |
| 7 | Governance/security policy and remaining ordinary mutations | Each domain mutation plus required audit | Dependent integrations after commit |

The order prioritizes identity, audit, external synchronization and financial consistency. It does not authorize Owner credential changes, RECOIN activation, policy changes, restore execution or other protected operations.

**Acceptance:** each family has positive, negative, restart and retry tests; existing authorization, lineage, ownership, freeze and verification rules are unchanged; no family uses a separate incompatible commit protocol.

### W6 — Startup migration and recovery state machine

**Work:** distinguish healthy existing state, migration candidate, corrupt primary, missing primary, last-good candidate, backup candidate, fresh install, recovered-but-uncommitted and recovery-unavailable. Record each candidate and rejection reason. Verification mode must not mutate backup metadata.

**Acceptance:**
- Failed pre-migration backup means no migration write and no writable migrated state.
- Only recovered-and-committed or fresh-state-committed outcomes can become writable.
- Missing primary is not silently treated as first install without a durable install marker and recovery assessment.
- Candidate selection and candidate commit are separate operations.
- Rejected candidates have preserved diagnostic reasons.
- Startup recovery does not modify backup manifests during read-only verification.
- API write routes and background sync remain gated while recovery is required.

### W7 — Audit archive domain integrity and lifecycle

**Work:** treat audit archive index/chunks as a separate durable domain, with bounded metadata and payload validation, single-open chunk reads, truthful partial-result outcomes, startup inventory, generation-aware backup and coordinated restore.

**Acceptance:**
- A successful list response cannot conceal missing, corrupt, mismatched or partial chunks.
- Index IDs, filenames, counts, digests, timestamps, totals and chunk payloads are validated.
- Limits apply to bytes and parse work, not only returned entry count.
- State-only backup is never described as complete audit-history backup.
- Startup inventory is read-only and preserves orphaned/unindexed chunks.
- Restore never publishes a mixed audit/state generation.
- No automatic deletion or pruning of uncertain archive data occurs.

### W8 — Independent verification and release gate

**Work:** run the full real-store matrix, existing tests, both TypeScript checks, production build and platform-specific durability tests. Have an independent reviewer inspect exact diffs and exact tested commit.

**Acceptance:**
- All required tests pass on the exact reviewed head.
- Reports include pass/fail/skip counts and skipped-case rationale.
- Restart tests use fresh store instances and real temporary filesystem adapters.
- Power-loss/directory-flush claims are limited to platform tests that actually establish them.
- No protected data or live integration was used.
- Production change, migration, merge and deployment remain separate Owner decisions.

## 5. Consolidated fault-injection matrix

Implement these cases once at the shared adapter/transaction layer and reuse them across caller families, with caller-specific assertions.

| Fault boundary | Required common assertion | Caller-specific assertion |
|---|---|---|
| Required pre-operation backup fails | No protected mutation or dependent effect | Owner claim, migration, restore and hydration remain blocked |
| RECOIN or composite aggregate commit fails | No partial wallet, ledger, LOVE/ULVEES, UCRE/project/twin or passkey metadata publication | One candidate generation; idempotent retry; no dependent remote effect before commit |
| Session revocation authority commit fails | No successful logout acknowledgement; keep current-process deny overlay; expose recovery/independent-authority requirement | A fresh process must reject the SID only if a separate durable revocation authority committed; do not claim this from an uncommitted local tombstone |
| Backup exists but receipt/checksum/structure fails | Backup rejected; no success | Existing Owner credentials/state remain unchanged |
| Candidate serialization fails | Prior committed state remains authoritative | No audit/outbox entry for an uncommitted mutation |
| Generation open/write/flush fails | Explicit not-committed or indeterminate; no publication | API reports retryable recovery condition |
| Commit pointer update/flush fails | Recovery-required; restart chooses only verified generation | No duplicate transfer/claim on retry |
| Last-good retention fails | Explicit protocol outcome; no false all-files-committed status | Existing verified generation remains recoverable |
| Crash after pointer durability, before in-memory publication | Restart recovers committed generation | Operation receipt/audit appears exactly once |
| Audit staging fails | Entire triggering transaction is not committed | Owner claim/transfer cannot exist without required audit |
| Outbox delivery fails before receiver acceptance | Pending outbox remains | Retry can deliver |
| Receiver accepts, acknowledgement commit fails | Same idempotency key is retried; no duplicate receiver effect | Audit/profile/notification is not double-applied |
| Hydration merge validation fails | Candidate discarded; current state and seals unchanged | No outbound Supabase write |
| Restore candidate verification fails | Candidate discarded; source and displaced data preserved | No restored state publication |
| Archive index/chunk changes or is replaced during read | One-open reader consumes one stable opened object | No digest/parse mismatch or partial-success concealment |
| Audit archive has missing/corrupt/orphaned chunk | Typed degraded/error result and preserved evidence | API cannot return unconditional success |

## 6. Existing finding crosswalk

| Existing finding / work item | Root cause class | Remedy location | Current disposition |
|---|---|---|---|
| Ecosystem isolation and destructive-sandbox governance | POSITIVE/NEGATIVE face pause/isolation and autonomous/destructive policy mutate before unchecked commit | SECURITY_SENSITIVE_PERSISTENCE_REVIEW.md; PR #148 section E; W5/I-02/I-05 | Source-confirmed; no production fix |
| Owner user provisioning and sector policy persistence | User/password/wallet creation and sector access policy can be reported/synced before verified local commit | SECURITY_SENSITIVE_PERSISTENCE_REVIEW.md; PR #148 section E; W1/W3/W5/I-02/I-06 | Source-confirmed conditional failure paths; no production fix |
| Governed channel quota persistence | Allowed connection probe increments usage_count before unchecked commit; per-minute timestamps are process-local | SECURITY_SENSITIVE_PERSISTENCE_REVIEW.md; PR #148 section E; W5/I-02/I-05 | Source-confirmed; durable quota semantics and real-store tests outstanding |
| Creation lifecycle and RECOIN policy backup gates | Owner quarantine/restore and RECOIN policy changes ignore nullable pre-operation backup results before unchecked persistence | SECURITY_SENSITIVE_PERSISTENCE_REVIEW.md; PR #148 section E/F; W1/W3/W5 | Source-confirmed; no production fix |
| Descendant and GAME-SECTOR governance persistence | Descendant access/export/share policy and game-module active/paused/locked state mutate before unchecked commit; descendant sync follows the unchecked write | SECURITY_SENSITIVE_PERSISTENCE_REVIEW.md; PR #148 section E; W5/I-02/I-05/I-06 | Source-confirmed conditional failure paths; no production fix |
| Session revocation / password-change invalidation | Logout acknowledges unchecked SID persistence; credential change does not advance an auth generation or revoke existing sessions | SECURITY_SENSITIVE_PERSISTENCE_REVIEW.md; PR #147 synthetic auth-ledger model; PR #148 section E; W1/W5/I-11 | Source-confirmed; synthetic model only; independent durable authority and real-store tests outstanding |
| RE-092 / RE-354 backup failure ignored by callers | Backup result not enforced consistently | PR #146; W1/W3/W5 | Source-confirmed; design/test plan only |
| RE-255 Owner claim durability | Live credential mutation and success/remote sync without verified commit | PR #146; PR #148 Owner tests; W4/W5 | Source-confirmed; no production fix |
| RE-256 corrupt recovery commit | Recovery candidate returned after unchecked persistence | PR #146 archive section 14; W6 | Source-confirmed; no production fix |
| RE-257 missing-primary initialization | Fresh state may be returned after unchecked persistence | PR #146 archive section 14; W6 | Source-confirmed; no production fix |
| RE-258 swallowed persistence failure | Void persistence API and mutable side-channel error | PR #146; PR #147 synthetic model; W1/W4/W5 | Source-confirmed; synthetic model only |
| RECOIN ledger history and anti-gaming retention | Award paths truncate the persisted ledger to 300 entries without archive/index support; dedupe, daily caps and derived balances depend on the retained window | PERSISTENCE_CALLER_REVIEW_RECOIN_AND_COMPOSITE_TRANSACTIONS.md section 2.4; PR #147 ledger-retention model; PR #148 section F | Source-confirmed retention gap; no production fix |
| RECOIN award/transfer and composite workflow split commits | Wallet/ledger and parent-child records persisted through nested helper calls and unchecked writes | PERSISTENCE_CALLER_REVIEW_RECOIN_AND_COMPOSITE_TRANSACTIONS.md; PR #147 synthetic aggregate model; PR #148 section D/W5 | Source-confirmed conditional failure paths; no production fix |
| Audit archive read-path integrity | Unbounded index/chunk reads, separate hash/parse opens, success-shaped partial results | PR #146 archive section 13; W7 | Source-confirmed; design only |
| Startup migration backup gate | Backup failure caught while migration persistence continues | PR #146 archive section 14; W6 | Source-confirmed; no production fix |
| Audit archive backup/recovery coverage | Separate archive domain omitted from state backup/recovery | PR #146 archive section 15; W7 | Coverage gap confirmed; no live data loss established |
| Compressed archive allocation and TOCTOU | Full compressed read and verify/reopen sequence | PR #120 candidate; PR #146 archive design; W2 | Partial candidate only; input bound/single-open/measurement unresolved |

This crosswalk assigns no new RE issue IDs. Reconcile the canonical ledger before any new ID or numbered 500-cycle entry.

## 7. Explicit blockers and safe alternatives

| Blocker | What must not happen | Safe next action |
|---|---|---|
| Production backup inventory and host telemetry unavailable | Do not guess compressed/plaintext limits or prune archives | Provide read-only measurement procedure to authorized host operator; continue synthetic bounded-reader tests |
| Owner approval for source edits absent | Do not modify production source or integrate adapters into runtime | Continue review/design; stage adapter implementation for separate approval |
| Real-store adapter not implemented | Do not describe PR #147 as real-store verification | After approval, implement narrow test-only adapter and run PR #148 matrix in isolated temp directories |
| Filesystem/power-loss semantics unproven | Do not claim universal crash/power-loss durability from Node unit tests | Test supported target platforms and document guarantees/limitations |
| Remote receiver idempotency unconfirmed | Do not claim exactly-once remote delivery | Require receiver idempotency contract or expose at-least-once delivery with reconciliation |
| Audit archive backup coordination not implemented | Do not claim state backups preserve complete audit history | Maintain separate inventory and explicitly report archive coverage as unknown/degraded |

## 8. Current overall acceptance status

- **Source diagnosis:** persistence, startup recovery, archive read-path and audit archive lifecycle defects/coverage gaps are source-confirmed at the cited revisions.
- **Design:** contracts, archive measurement/single-open design, audit archive findings, startup recovery findings and this matrix are documentation only.
- **Synthetic protocol tests:** PR #147 has passing CI on its exact synthetic-model head; this is not real-store or production evidence.
- **Real-store tests:** PR #148 is a plan only; no adapter execution is established.
- **Archive resource limits:** unresolved until actual backup metadata and host resource measurements are supplied.
- **Production remediation:** not implemented or approved by this work.
- **Deployment/data changes:** none authorized or performed by this work.

No new cycle number or RE issue ID is assigned. Production implementation, database changes, backup mutation/pruning, merges and deployments remain separately gated by explicit Owner approval.


## 9. Additional persistence-caller audit — financial, offline, restore and lifecycle paths

**Source:** `server/store.ts` at the reviewed main baseline `b26e12c1ec15377759ac540bac60be9c15c77473`, blob `030aee399229c5a0a5975eac80343fec101173f3`. This is a read-only source diagnosis; it does not establish that any production write failed.

### 9.1 RECOIN and value-ledger operations

| Caller | Source-confirmed ordering | Failure exposure | Required remedy |
|---|---|---|---|
| `awardVerifiedRecoin` | Mutates wallet balances, appends ledger entry, calls void `persistToDisk`, returns awarded amount/entry | Can report an award although persistence failed; downstream callers may rely on the returned amount | Return a structured commit outcome; do not return an effective award until durable commit |
| `awardLoginCoin` | Mutates wallet, ledger, session dedupe list and cooldown timestamp; calls `recordAudit`, then persists again | Audit's nested persistence and remote sync can occur independently; login reward may be acknowledged without durable commit | One transaction for wallet, ledger, dedupe, cooldown and audit/outbox |
| `transferRecoin` | Mutates source and destination wallets and ledger; calls `recordAudit` (which persists and syncs); persists again; returns `ok:true` | Debit/credit/ledger/audit may be split across writes; audit remote effect may precede final transfer persistence; success does not prove final commit | One candidate transaction with both balances, ledger, audit and idempotency receipt; no external effect until committed |
| `submitLoveContribution` | Calls `awardVerifiedRecoin` first (which independently persists); then creates value-registry, ULVEES and LOVE contribution records and persists again | Reward can commit without its associated contribution/value records; failed first award persistence can still be followed by a success-shaped contribution response; two independent commits can split the business event | Treat reward + wallet + ledger + contribution + value registry + ULVEES + audit as one atomic domain transaction |
| `registerValueAsset` | Mutates value registry and calls void persist; returns the asset | Success-shaped returned asset may not be durable | Structured commit outcome and candidate-state publication |

No RECOIN issuance, transfer, reward, or wallet was performed in this audit. Existing permission, freeze, balance, dedupe, anti-gaming, approval and peer-transfer restrictions must remain unchanged.

### 9.2 Offline reconciliation

`reconcileOfflineMutations` currently processes eligible descendant create/evolve mutations one at a time. It snapshots in-memory state before each mutation, applies the mutation with `skipPersist`, appends a processed transaction ID, calls `persistToDisk`, and checks the mutable `lastPersistError` to decide whether to roll back that mutation in memory.

Additional observations:
- Each accepted mutation is a separate persistence operation; the batch is not one atomic transaction. Partial batch success is possible and must be explicit in the response contract.
- The final `OFFLINE_SYNC_RECONCILED` audit is written after the loop even if individual mutation results include persistence errors. It describes the number of results, not a durable all-success batch.
- The mutable `lastPersistError` side channel is not a per-operation commit receipt and is vulnerable to future caller-order changes; the shared transaction API must return an operation-local outcome.
- Processed transaction IDs are capped at 2,000. Any retention rule must be checked against the maximum offline retry/replay horizon before old receipts are retired; otherwise an old replay may lose its idempotency evidence.
- The current rollback rebuilds descendant seals, but the transaction design must include every derived index/cache and audit/outbox change in the rollback/publication boundary.

**Remedy:** preserve explicit per-mutation partial results or define an atomic batch contract; make each mutation plus its replay receipt and required audit/outbox one transaction; return only committed mutations as applied; keep rejected/failed entries retryable; define receipt retention from measured maximum offline queue age and replay policy.

### 9.3 Checkpoint restore and displaced-record archival

`restoreEcosystemCheckpoint` does check that a pre-restore backup exists before proceeding. It then may write a displaced-record archive for forced restores, mutates live descendants, UCRE records, wallets, revision and seals, records audit, calls void `persistToDisk`, and returns `ok:true` without checking persistence.

**Failure exposure:** the method can publish an in-memory restored state and success response without a verified durable commit. A forced displaced archive may already have been written before state commit; if the state commit fails, that archive may remain orphaned or its metadata may not be committed. The archive must never be automatically deleted as a cleanup shortcut.

**Remedy:** construct the restored state and seal/index set as a detached candidate; verify the pre-restore backup receipt; stage displaced archive with a durable operation ID and manifest; commit the state and archive reference through a recoverable multi-object journal/commit marker; publish state and seals only after verification. On failure, preserve the archive as a discoverable orphan with explicit reconciliation evidence and return failure/recovery-required, never success.

### 9.4 Encrypted backup restore — stronger path, residual verification gaps

`confirmEncryptedBackupRestore` is materially more defensive than the ordinary persistence callers: it snapshots original primary and last-good bytes, requires a pre-restore backup, verifies the staged payload, writes the primary candidate, reads it back and checks digest/structure/counts, then promotes last-good and publishes in-memory state. Its catch path attempts byte-exact rollback of both files and enters corruption-blocked mode if rollback verification fails.

Residual issues to resolve before calling it fully verified:
- The last-good promotion uses `atomicWriteFile` but does not independently read back and verify the promoted bytes/digest before reporting success.
- The success path syncs the completed audit event only after state promotion, which is correctly ordered relative to the primary commit, but it is not yet backed by the common durable outbox contract.
- The failure path syncs `BACKUP_RESTORE_FAILED` remotely after rollback without first committing that failure event locally; this violates the general local-commit-before-remote-effect rule.
- The procedure is a special restore-only protocol and must be reconciled with the shared generation/commit contract rather than becoming a competing persistence mechanism.
- The in-memory publication and seal rebuild occur after primary verification and last-good write, but last-good durability/readback and crash boundaries need explicit tests.

**Remedy:** retain its byte-exact rollback safeguards; add independent last-good readback and a common commit receipt; stage completed/failed audit events in the transaction/outbox; test crashes after primary commit, during last-good promotion, after both writes but before memory publication, and during rollback. Do not weaken its current rollback protection while integrating the shared protocol.

### 9.5 Creation lifecycle backup gate and Owner passkey metadata

- `updateCreationLifecycle` calls `createPreOperationBackup` but ignores its nullable result, then mutates creation overrides and potentially game-module, OS-profile or descendant policy state before audit/persistence. This is a confirmed backup-gate bypass for an Owner lifecycle operation. Remedy: require a verified backup receipt before any mutation; then use the common candidate commit.
- `registerOwnerPasskeyMeta` and `removeOwnerPasskeyMeta` mutate passkey metadata and call void persistence. Registration returns the metadata; removal returns true without a durable receipt. Removal also has no corresponding audit event in the reviewed method. These are metadata-only records, not raw biometric material, but their registration/removal status still must be durable and auditable. Remedy: candidate commit; add an audit/outbox record for removal; do not describe metadata registration as actual WebAuthn credential enrollment or device biometric storage.

### 9.6 Updated caller migration order

1. **Identity and security restrictions:** session revocation, credential/auth generation, Owner and user governance, channel/IP/OS/Anti-RE/isolation, creation lifecycle and passkey metadata.
2. **Financial/value integrity:** RECOIN award, login reward, transfer, LOVE contribution/ULVEES and value registry as atomic business transactions.
3. **Recovery and restore:** checkpoint restore with displaced archive journal; encrypted restore with shared commit receipt and audit outbox.
4. **Offline replay:** per-mutation durable idempotency receipt, explicit partial-batch semantics and retention horizon.
5. **Remaining ordinary state mutations:** apply the same commit result contract; no route-specific unchecked success.

### 9.7 Acceptance tests added to the real-store plan

- RECOIN award and login reward: injected failure at primary and last-good writes yields no effective reward success; wallet, ledger, dedupe and audit are all-or-none.
- Transfer: source debit, destination credit, ledger entry, audit and idempotency receipt all commit together; restart and retry do not double-transfer.
- LOVE contribution: reward and all linked contribution/value/ULVEES records commit atomically; no reward-only or contribution-only partial result.
- Offline replay: two queued mutations with first success and second failure produce truthful per-item results; retry replays only the failed mutation; final audit describes actual committed outcomes.
- Checkpoint restore: pre-backup failure leaves state untouched; forced displaced archive plus state commit failure leaves a preserved, discoverable archive and no success response; fresh-store restart selects only a committed generation.
- Encrypted restore: inject failure at primary write, primary readback, last-good write, last-good readback, memory publication boundary and rollback writes; verify exact original bytes or recovery-required state; remote failure audit must not precede local durable outbox commit.
- Creation lifecycle: failed mandatory backup means zero policy/override mutation.
- Passkey metadata: failed registration/removal commit does not return success; removal creates a durable audit event; no raw biometric data enters the server state.

No new RE issue ID or numbered cycle is assigned. All tests use synthetic state and isolated temporary directories.


## 10. Additional caller audit — descendants, OS, game, social and creation aggregates

**Source:** `server/store.ts` at main baseline `b26e12c1ec15377759ac540bac60be9c15c77473`, blob `030aee399229c5a0a5975eac80343fec101173f3`. Read-only diagnosis only; no live mutation was performed.

### 10.1 Descendant creation, evolution and policy changes

- `createDescendant` mutates the live descendant list, signed-seal map, descendant sync revision, UCRE registry and descendant wallet. For POSITIVE creations it calls `awardVerifiedRecoin`, which independently mutates wallets/ledger and calls `persistToDisk`. It then appends the creation audit, calls `persistToDisk` again unless `skipPersist`, starts `syncDescendantToSupabase` unconditionally, and returns success without checking a durable commit.
- The nested RECOIN award remains active even when `createDescendant(..., { skipPersist: true })` is used by offline reconciliation. That means a supposedly deferred mutation can still perform an independent disk write before the offline transaction receipt is committed. The unconditional descendant Supabase sync can also run before the outer reconciliation commit.
- `evolveDescendantVersion` mutates the live descendant, version history, revision and seal; it conditionally skips persistence but still starts Supabase descendant sync unconditionally. The offline replay path therefore does not fully suppress remote effects.
- `updateDescendantPolicy` mutates the live descendant and seal, calls `recordAudit` (which persists and syncs the audit remotely), then persists again and starts descendant sync. The first audit write/remote effect can precede the final policy persistence.

**Remedy:** all three methods must operate on a detached candidate and return a structured commit receipt. The skip/deferred mode must suppress every nested persistence and remote effect, not just the final direct write. Bundle descendant, UCRE, wallet, ledger, seal/revision, audit and replay receipt changes in the same transaction. Publish seals and send outbound sync only after commit; use a durable outbox. Preserve current lineage, policy and authorization checks.

### 10.2 OS and GAME-SECTOR mutations

- `registerOsProfile` and `updateOsProfileStatus` mutate live profile state, call `recordAudit` (nested persistence plus remote audit sync), then call `persistToDisk` again and return success without checking the final write.
- `createGameModule`, `recordGamePlay`, and `updateGameModuleGovernance` similarly mutate module/session/counter state, call `recordAudit`, persist again and return success-shaped results. A failure after the nested audit write can leave the audit and business state describing different commit generations.
- `updateCreationLifecycle` can also mutate a game module, OS profile or descendant policy after ignoring the mandatory backup result (already recorded in section 9.5); these cross-domain updates must share one candidate transaction.

**Remedy:** profile/module/session/counter/policy and audit/outbox updates commit as one candidate generation. For governed channel and usage-counter cases, preserve idempotency and retry semantics. A failed commit must not publish a changed seal, status, play count or successful API response.

### 10.3 Social community and message mutations

- `createSocialCommunity` mutates the community list, calls `recordAudit` (which persists and remotely syncs), then persists a second time before returning success.
- `postSocialMessage` mutates the message list and returns success after a void persistence call; no operation-local commit receipt is checked.
- `moderateSocialMessage` changes moderation state, records an audit through the nested persist/remote-sync path, persists again and returns success.
- No external social delivery was performed or inferred from these methods; this finding concerns local state/audit ordering and success semantics.

**Remedy:** community/message/moderation state and its audit/outbox entry share one transaction. External bridge delivery, if separately authorized in future, must be a post-commit outbox effect and must not be inferred from local message creation.

### 10.4 UCRE and Atomic Earth linked records

- `createUcreRecord` appends UCRE DNA, calls `recordAudit` (persist plus remote audit sync), then persists again and returns the record without checking either durable outcome.
- `createAtomicProject` first calls `createUcreRecord`, which can independently persist and publish its audit, and only afterward creates the linked Atomic project and digital twin and persists them. A later failure can leave an orphan UCRE record or audit without the project/twin aggregate.
- `advanceAtomicLifecycle` mutates the project, linked UCRE lifecycle/testing fields and digital-twin state/telemetry, calls nested audit persistence/sync, persists again and returns success. `recordReinvestment` follows the same nested audit + final persist pattern.
- `listUcreRecords` may seed the UCRE registry in live state when it is empty, despite being a read/list method; that seed mutation is not committed by the method. This is a separate read-side mutation concern and should be made explicit/idempotent at initialization or returned as a non-mutating view.

**Remedy:** UCRE/project/twin/reinvestment records and provenance/audit data must be one candidate-state transaction. Creation must not commit a UCRE parent record separately from its linked project/twin. Lifecycle updates must publish all linked records together. Read paths should not silently mutate canonical state.

### 10.5 Launch and sponsorship governance aggregate

`declareLaunchStatus` mutates launch governance and, for full launch, pauses eligible sponsorship records. It then calls `recordAudit` (persist and remote audit sync), performs another persistence call and returns `ok: true` without checking that final commit. The audit can therefore be remotely delivered before the complete launch/sunset aggregate is durable.

**Remedy:** launch status, sponsorship sunset updates and audit/outbox entry must commit atomically. Preserve the full-launch sunset rule; suppress remote delivery until the local aggregate commit is verified.

### 10.6 Shared defect pattern and acceptance

The common pattern is live-state mutation followed by nested `recordAudit` persistence/remote sync and then a second unchecked persistence. In deferred/offline flows, `skipPersist` does not suppress nested award writes or Supabase syncs. This is not a separate issue ID per method; it is a caller-migration expansion of the existing persistence transaction/outbox findings.

Acceptance tests must inject failures at both nested and final persistence boundaries; assert no false success, no remote effect before commit, no orphan linked records, no changed seal/counter/policy published on failure, and fresh-store restart consistency. Include deferred descendant create/evolve with RECOIN enabled and prove that no nested disk write or remote sync escapes the enclosing transaction.

No new RE issue ID or numbered cycle is assigned.


## 11. Additional caller audit — connection governance, security state, checkpoints and policy

**Source:** `server/store.ts` at main baseline `b26e12c1ec15377759ac540bac60be9c15c77473`, blob `030aee399229c5a0a5975eac80343fec101173f3`. Read-only inspection; no security policy, connection or backup state was changed.

### 11.1 Connection governance and usage accounting

- `createConnectionChannel` inserts a channel and returns `ok: evaluation.allowed` after a void persistence call. For an allowed channel, success is not conditioned on a verified commit; for a blocked evaluation, the blocked channel record is still written to live state.
- `updateConnectionChannelStatus` mutates Owner-controlled approval/revocation, scopes, expiry and quotas, then calls `recordAudit` (nested persistence and remote audit sync), persists again and returns `ok: true`.
- `invokeGovernedChannelProbe` persists denial metadata on multiple branches; on an allowed probe it increments `usage_count`, records/syncs audit, persists again and returns `ok: true`. The rate-limit timestamp map is process-local, while the daily usage counter is durable state. Their crash/restart and retry semantics need explicit tests.
- An audit write can therefore be externally delivered before the final channel status/usage counter generation is verified. Failed counter persistence can produce inaccurate quota accounting or repeatable operations after restart.

**Remedy:** commit channel configuration, revocation, probe outcome, usage counter and audit/outbox as one transaction. Do not authorize/acknowledge an allowed operation until the required durable commit is verified. Preserve the current allowlists, owner approval, expiry, quota and rate-limit rules. Define and test process-restart semantics for the in-memory RPM window.

### 11.2 Security incidents, isolation and IP exceptions

- `recordSecurityIncident` appends a security incident, may apply temporary actor isolation, calls `recordAudit` (which persists and remotely syncs), then calls persistence again and returns the incident and enforcement booleans without a durable receipt.
- `clearActorIsolation`, `grantIpException` and `revokeIpException` mutate security-sensitive state, use nested audit persistence/remote sync and then perform a second unchecked persistence before returning success.
- `getActiveActorIsolation` is a read-named method that changes an expired active isolation to inactive and persists without checking the outcome. If that cleanup fails, memory and durable enforcement state can diverge.
- `updateAntiRePolicy` and `updateEcosystemConfig` similarly mutate security/resource policy, call nested audit persistence/remote sync, then make another unchecked write. A failed final write can leave remotely synced audit ahead of the final policy state.

**Remedy:** incident, isolation, exception and policy state plus durable audit/outbox commit together. Security enforcement must fail closed on indeterminate persistence: never treat a failed revocation/expiry cleanup as proof that durable revocation has committed, and never return success for a grant/release without a verified receipt. Separate pure reads from expiry transitions or make transitions explicit durable commands.

### 11.3 Checkpoint creation and recovery controls

- `createEcosystemCheckpoint` appends a checkpoint, calls `recordAudit` (nested persist/remote sync), persists again and returns success without checking the final checkpoint write. A durable audit may therefore claim checkpoint creation when the checkpoint itself is not durable.
- `restoreEcosystemCheckpoint` risks are detailed in section 9.3; its audit write is nested before the final unchecked persistence and before success return.
- `resolveHydrationConflict` can replace a descendant/sector snapshot and update descendant seals/revision, then records/syncs audit and persists again without checking the commit. It needs detached candidate publication and no remote audit before local commit.

**Remedy:** checkpoint payload, displaced archive reference where relevant, seal/revision and audit/outbox must be committed under one recoverable generation. Conflict resolution must publish state and seals only after commit. Preserve displaced archives and rejected remote snapshots for reconciliation.

### 11.4 RECOIN policy, negative/balance operations and sponsorship

- `updateRecoinPolicy` calls `createPreOperationBackup` but ignores its nullable result, then mutates policy, calls nested audit persistence/remote sync, persists again and returns the policy. This is an additional confirmed pre-operation backup gate bypass.
- `runNegativeSandboxSimulation` and `createBalanceComparison` call `awardVerifiedRecoin` before the simulation/report and its audit are committed. A reward/ledger can therefore persist independently of the report or simulation it represents.
- `executeNegativeChallenge` can likewise award through the nested RECOIN path before the challenge record and audit are committed.
- `createSponsorshipRequest` creates a record, calls nested audit persistence/remote sync, persists again and returns success. `updateSponsorshipStatus` persists directly without checking the outcome.
- `addWillSession`, `updateDesktopPreferences`, `updateSponsorshipStatus` and similar ordinary state writers return or complete after void persistence; they still require the common commit result contract even where no remote effect is currently present.

**Remedy:** enforce a verified backup receipt before RECOIN policy mutation. Bundle policy and audit/outbox in one candidate commit. Reward + qualifying report/simulation/challenge must be atomic and deduplicated. Sponsorship state and audit must commit together; preserve the full-launch sunset restriction. Apply the shared commit contract to remaining ordinary writers.

### 11.5 Read-side lazy initialization

The following read/snapshot paths can create default state in memory when optional collections/configuration are missing: `getEcosystemConfigs`, `getRecoinState`, `getSponsorshipSnapshot`, `getAtomicEarthOverview`, and `listUcreRecords`. A read may therefore alter the canonical in-memory object without an explicit durable initialization result. This can create process/restart divergence and make later writes accidentally include unrelated lazy defaults.

**Remedy:** move defaults into versioned startup migration with backup/commit gating, or provide an explicit idempotent initialization command. Read methods must return a derived view without mutating canonical state.

### 11.6 Acceptance

Inject failure before/after nested audit persistence, before final state persistence, at primary/last-good split, and at remote outbox enqueue/delivery. Verify security policy, channel revocation, usage counts, checkpoint presence, RECOIN policy, reward/report linkage and sponsorship state across a fresh-store restart. Assert no remote audit effect or success response before the matching local commit. No new RE issue ID or numbered cycle is assigned.
