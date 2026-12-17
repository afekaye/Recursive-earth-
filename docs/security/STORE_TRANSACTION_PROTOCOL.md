# Recursive Earth Store Transaction Protocol

**Status:** Design proposal only — not implemented  
**Baseline:** `afekaye/Recursive-earth-` at `a0dc2ed187f1e0f4d9a8c83e04de7b620c6c41cd`  
**Scope:** Existing Recursive Earth canonical store, local backup/archive artifacts, encrypted restore, offline receipts, and RECOIN state mutations.  
**Safety boundary:** This document does not authorize production, database, deployment, permission, or financial operations. PR248 and PR273 remain untouched; PR278 remains open, draft, and unmerged.

## 1. Executive decision

The store needs a **whole-operation, cross-process transaction coordinator**. Atomic publication of an individual file is necessary but insufficient. The serialization boundary must include fresh-state loading, authorization and idempotency checks, mutation, all operation-critical artifacts, canonical-state publication, read-back verification, durable commit recording, and recovery.

Do not implement a lock only around `persistToDisk()`. That would serialize file replacement while still allowing stale processes to calculate and commit lost updates.

The existing native directory capability already exposes `lockExclusive()`, `assertLocked()`, and `unlock()`. `CompletionAgentJournal` demonstrates a native lock and pinned-file publication pattern, but it is a separate journal and does not currently coordinate `RecursiveEarthStore`.

## 2. Verified baseline observations

At the baseline commit:

- `server/store.ts` has 70 previously mapped `persistToDisk()` call sites across startup/recovery and application mutation domains.
- `persistToDiskWithNative()` reads primary and `.last-good`, then publishes each separately. It does not acquire the native directory lock or reload the latest state under a global revision fence.
- `publishNativeStoreFile()` closes the staged descriptor before calling name-based `directory.publish()`; its `finally` block attempts mutable-name `directory.unlink(stageName)`, including after a pre-publication failure.
- `publishNativeBackupFile()` preserves staging evidence on pre-publication failure, but it also closes the staged descriptor before name-based publication.
- `CompletionAgentJournal.writeNative()` keeps the staged descriptor open and calls `publishFileBetween()`; it verifies the lock before and after publication and reconciles the snapshot by revision and digest.
- Audit overflow and displaced-checkpoint archives are published independently of the canonical state commit.
- Encrypted restore uses pathname-based reads, `atomicWriteFile()`, and `fs.rmSync()` for snapshots, promotion, rollback, and staging cleanup.
- Offline reconciliation co-commits the processed transaction IDs, authoritative receipt and receipt-outbox entry in the state snapshot, but has no cross-process state revision fence.
- `createDescendant()` can call `awardVerifiedRecoin()` with `skipPersist: true`; a coordinator must preserve this nested mutation as one logical commit.
- `getActiveActorIsolation()` can persist a lazy expiry mutation even though its name resembles a read API.
- `invokeGovernedChannelProbe()` persists distinct denial, expiration, quota, rate-limit, policy-denial and successful-usage outcomes. These semantics must not be collapsed into a generic success transaction.

### Verified staging-cleanup status and remaining race

At the inspected store revision, constructor-time blanket cleanup is disabled: the constructor explicitly retains staging evidence because cross-process stage leases are not implemented. Do not report the former `maxAgeMs: 0` startup-cleanup race as an active behavior at this revision.

A separate cleanup path remains in the staged-import expiry/pruning flow. It uses a 15-minute age threshold and a process-local active-stage set, which is not a cross-process lease. `cancelStagedEncryptedImport()` and expiry pruning also use pathname-based recursive removal. A second process can therefore still race with another process's active stage through those paths unless a cross-process lease and descriptor-bound cleanup protocol is added.

Required action: preserve the constructor's current no-blanket-cleanup behavior; implement durable cross-process stage leases and descriptor-bound, identity-checked cancellation/expiry cleanup before enabling automated stage reclamation.

## 3. Required invariants

1. **Single writer:** At most one store mutation transaction may own the retained store-directory writer lock.
2. **Fresh base:** Every transaction reads and validates the latest committed canonical state while holding that lock.
3. **Monotonic revision:** Each committed store state has a strictly increasing integer `store_revision`; revision reuse is forbidden.
4. **Idempotency:** A stable operation ID and domain idempotency key resolve retries to the original outcome; duplicate requests cannot repeat economic or governance effects.
5. **Authorization under lock:** Authorization, ownership, policy, quota, balance and expected-revision checks are evaluated against the fresh locked state.
6. **Intent before effects:** Durable operation intent is recorded before publishing operation-critical artifacts or canonical state.
7. **Descriptor-boundary:** Production file reads, publication, promotion, rollback and cleanup use retained directory/file capabilities and pinned inode identity. Mutable pathnames are not treated as object identity.
8. **Artifact integrity:** Every required artifact is tied to the operation ID, exact byte count and SHA-256 digest, and is read-back verified.
9. **Commit truth:** An operation is never reported committed solely because a rename or write call returned successfully.
10. **Fail closed:** Uncertain publication, corrupt intent, lost lock ownership, revision conflict, or failed reconciliation blocks conflicting writes until recovery.
11. **No silent deletion:** Uncertain staged or displaced artifacts are preserved for bounded reconciliation; cleanup never guesses that a file is safe to remove.
12. **External sync is downstream:** Supabase or other provider sync is not the canonical commit. Local state plus its durable outbox is authoritative; delivery is idempotent and retryable.

## 4. Transaction envelope and journal

Use a versioned transaction journal in the retained store directory. The journal is a canonical, checksummed snapshot with a monotonically increasing journal sequence and a hash link to its previous snapshot. It records pending operations and a bounded idempotency index for committed operations. Journal compaction is allowed only after a verified checkpoint and must preserve the prior checkpoint digest and all still-relevant idempotency keys.

Each operation record must contain:

- `operation_id`: random UUID generated once by the caller and reused for retries.
- `operation_type`: allowlisted domain operation.
- `actor_id` and authorization context digest (never credentials or secrets).
- `idempotency_key`: domain-level duplicate-prevention key, if applicable.
- `base_revision` and `target_revision`.
- `base_state_sha256` and `candidate_state_sha256`.
- `artifacts[]`: artifact role, safe single-component name, expected bytes, SHA-256, publication state and required/optional classification.
- `phase`, timestamps, and a bounded diagnostic code.
- `commit_event_sha256` and previous journal digest when committed.

Do not put raw passphrases, tokens, API keys, session secrets, or full sensitive payloads in the journal. Keep the journal bounded; preserve a verifiable checkpoint when compacting.

### Phases

`PREPARED` → `ARTIFACTS_PUBLISHED` → `PRIMARY_PUBLISHED` → `COMMITTED` → `MIRRORS_RECONCILED`

Exceptional terminal/holding states:

- `ABORTED`: operation was proven not to have committed; artifacts remain classified for safe retention or owner-reviewed cleanup.
- `NEEDS_RECONCILIATION`: commit outcome cannot be established safely. Conflicting writes remain blocked.

Every phase transition is itself durably published and read-back verified under the same writer lock. Repeated phase transitions are idempotent.

## 5. Commit algorithm

1. Acquire `nativeStoreDirectory.lockExclusive()`; immediately call `assertLocked()`. The lock is held for the complete synchronous transaction.
2. Read primary, `.last-good`, transaction journal and relevant artifact manifests through pinned descriptors. Verify regular-file type, directory-entry identity, file unchanged status, size ceilings, schema, hashes and revision relationships.
3. Reconcile any prior pending operation before accepting a new writer.
4. Validate actor authorization, expected revision, domain idempotency key and operation preconditions against the freshly loaded state.
5. Build the candidate state in isolation. Assign `target_revision = base_revision + 1`. Canonically serialize and hash it. Do not mutate the live in-memory state before commit is established.
6. Publish and verify `PREPARED` intent, including the candidate digest and complete artifact plan.
7. Publish each required artifact through descriptor-relative operations. Keep the staged file descriptor open across publication and use `publishFileBetween()` or an equivalent native operation that proves the published entry is the pinned staged inode. Sync the file and directory, verify the final entry identity and digest, then record `ARTIFACTS_PUBLISHED`.
8. Publish the candidate primary state through the same pinned-file publication path. Read it back through a pinned descriptor and verify exact digest, schema and target revision. Record `PRIMARY_PUBLISHED`.
9. Publish the durable `COMMITTED` journal transition. This is the logical commit point. Read it back and verify operation ID, target revision and candidate digest.
10. Update `.last-good` as a recoverable mirror of the committed primary. Verify it and record `MIRRORS_RECONCILED`. If mirror repair fails after the durable commit, do not roll back the committed primary; return an explicit committed-but-degraded outcome and block new writes until mirror reconciliation.
11. Refresh in-memory state and derived seals from the committed candidate. Release the lock. A lock-release failure after commit is reported as commit uncertainty and must be reconciled idempotently.
12. Only after the local commit may downstream provider sync or notifications run. They must consume a durable outbox item, not an uncommitted in-memory side effect.

### Why `.last-good` is updated after the commit marker

Before commit, `.last-good` must remain a verified copy of the previous committed revision. If a crash occurs after primary publication but before the commit marker, recovery can restore primary from that previous `.last-good`. If the commit marker is durable but the mirror update is interrupted, the journal and primary establish the new committed revision and recovery can repair `.last-good`. This ordering avoids overwriting both recovery copies before the transaction is durably committed.

## 6. Crash and uncertainty recovery

Recovery runs under the same exclusive lock before any new mutation.

| Observed journal/state | Recovery action |
|---|---|
| `PREPARED`; primary still at base revision | Verify intent and artifacts; either resume idempotently or mark aborted. Never delete uncertain artifacts automatically. |
| `ARTIFACTS_PUBLISHED`; primary still at base revision | Verify each artifact. Resume only if the candidate and operation identity match; otherwise mark for reconciliation and preserve artifacts. |
| `PRIMARY_PUBLISHED`; primary digest/revision matches candidate; no commit marker | Verify all required artifacts and intent. Complete the commit marker if all evidence is exact; otherwise restore primary from verified previous `.last-good` and record an explicit abort/reconciliation outcome. |
| Primary is at base revision; candidate was not published | Mark aborted only after verifying base-state digest and absence of candidate publication. |
| `COMMITTED`; primary matches committed digest; `.last-good` is old | Repair `.last-good` from committed primary and mark mirrors reconciled. |
| `COMMITTED`; primary missing or mismatched | Fail closed. Preserve evidence; do not silently choose a backup or overwrite state. Require explicit recovery policy. |
| Journal is corrupt, hash chain broken, lock identity lost, or outcome ambiguous | Set persistence-blocked state, preserve all artifacts and require Owner-reviewed recovery. |

No recovery branch should infer success from pathname existence alone.

## 7. Artifact-specific migration rules

### Audit overflow

- Generate a stable operation ID and deterministic archive chunk identity for the retention transaction.
- Publish and verify the chunk first, then publish and verify the index update.
- Include archived audit IDs and chunk digest in the operation intent.
- Do not truncate active `audit_logs` until the candidate state commit is durable.
- On retry, deduplicate by audit entry ID and operation ID. If a chunk exists but the index or state commit is incomplete, reconcile it; do not create duplicate chunks or discard active entries.

### Forced checkpoint restore

- Create the required pre-operation backup under the restore operation ID and verify the archive/manifest pair.
- Publish displaced records as a required artifact before the state candidate.
- Commit the archive metadata reference and restored state in the same logical transaction.
- If the state commit fails, retain the displaced archive and record it as an orphaned/pending artifact. Do not report restore success and do not delete the archive.

### Backup archive and manifest

- Treat archive and manifest as one logical artifact set with a single operation ID.
- Verify archive digest, manifest digest, compressed/plaintext limits, restoreability and exact cross-references.
- Retention pruning is a separate transaction and runs only after the new backup is committed and verified. Native mode currently skips pruning; preserve that safety behavior until identity-bound deletion exists.

### Encrypted backup restore

- Replace pathname snapshots, pathname promotion, pathname rollback and recursive pathname cleanup with retained-directory and pinned-file operations.
- Keep the previous `.last-good` untouched until the restore commit marker is durable.
- Record Owner approval and mandatory pre-restore backup identity in the intent.
- Verify staged payload digest and schema from a pinned staged-file descriptor; the stage must remain protected by a cross-process lease.
- Update in-memory state and descendant seals only after the commit point.

### Offline mutation reconciliation

- Use the offline transaction ID as a stable idempotency key.
- Commit the domain mutation, processed transaction ID, authoritative receipt and outbox item together in the candidate state.
- A failed commit leaves the client mutation retryable; a repeated request returns the original committed receipt.
- Receipt draining acknowledges only a matching operation/receipt digest and is downstream of the local commit.

### RECOIN

- Balance, daily cap, issuance policy, recipient eligibility, duplicate award key, ledger append and wallet balances are evaluated and committed under one whole-operation lock.
- Transfer debit and credit, transfer event and idempotency receipt are one transaction.
- Rejected, cancelled, overdue and partially repaid loan lifecycle transitions must use the same coordinator when introduced.
- Nested calls such as descendant creation plus its verified RECOIN award must share one transaction context and produce one durable commit. A public `skipPersist` flag must not become a bypass around the coordinator.

### Staging cleanup

- Remove constructor-time blanket cleanup (`maxAgeMs: 0`, no active-stage set) until safe cross-process leases exist.
- Store a stage manifest with stage ID, operation ID, creation time, expiry, expected payload digest and lease state.
- Cleanup must prove the lease expired, no transaction is pending, and the directory entry still identifies the pinned child directory. Use descriptor-relative recursive deletion with identity checks at every level.
- A process-local map or PID is not a sufficient lease. Uncertain directories are reported and retained.

## 8. API and refactoring boundaries

Do not wrap the current `persistToDisk()` call sites with a publication-only lock. Introduce a transaction context with explicit operations:

- `beginStoreTransaction(operationDescriptor)`
- `readFreshCommittedState()`
- `applyMutation(candidate, transactionContext)`
- `publishRequiredArtifacts(transactionContext)`
- `commitCandidateState(transactionContext)`
- `reconcilePendingTransactions()`

The final API names are implementation choices; the invariants and order are mandatory.

Refactor the high-risk public methods into thin transaction entry points and private candidate-state mutators. Nested operations receive the same transaction context. The coordinator owns persistence and commit reporting. Reads that may lazily mutate, such as expired actor-isolation cleanup, must use an explicit mutation transaction rather than silently writing from a read path.

Initial migration order:

1. Encrypted restore and staging lifecycle.
2. Audit retention and forced checkpoint restore.
3. Offline mutation reconciliation and receipt outbox.
4. RECOIN issuance and transfers.
5. Identity/session, governance and security mutations.
6. Remaining store mutation domains.

## 9. Required verification matrix

No coordinator is complete until all of the following pass against the production store adapter, not only a helper journal:

- Two independent store processes start from the same revision; one commits; the other must reload or reject stale revision and must never overwrite the first.
- Two concurrent transfers/awards race for the same balance, quota or idempotency key; at most one valid effect commits.
- Crash injection after every journal transition, artifact publication, primary publication, commit marker, mirror publication and directory sync.
- Retry after an uncertain rename returns the original outcome or a clear `NEEDS_RECONCILIATION`, never a duplicate operation.
- Replace a staging pathname between create, close, publish and cleanup; the operation must not publish or delete an unrelated inode.
- Replace primary, `.last-good`, journal, archive, manifest and staged-directory entries during read/verify/rollback; pinned identity checks must reject the replacement.
- Simulate file fsync, directory fsync, descriptor close, lock assertion and unlock failures independently.
- Crash during archive chunk/index publication and during forced checkpoint restore; active audit entries and displaced records remain recoverable.
- Start a second process while the first process has an unexpired encrypted-import stage; startup cleanup must not remove the active stage.
- Crash during encrypted restore at each phase; restart must determine the committed revision from durable evidence.
- Replay offline receipt delivery and RECOIN requests; idempotency and ledger invariants remain intact.
- Verify every domain-specific denial, quota, expiry, rate-limit and audit outcome remains semantically unchanged.
- Run full exact-head application and native CI, plus independent security review of the production store integration.

## 10. Explicit non-goals and release gates

This design does not authorize or perform production writes, database migrations, deployments, permission changes, RECOIN transactions, or PR merges. It does not treat Supabase as canonical authority, does not relax Owner authorization, and does not permit automatic deletion of uncertain recovery evidence.

Implementation must be isolated from PR248 and PR273. PR278 remains open/draft/unmerged. No production integration is eligible until the production adapter tests and independent review pass. A passing helper-journal test suite is not evidence that the store transaction coordinator is integrated.

## 11. Current remediation register

| ID | Finding | Priority | Required evidence |
|---|---|---|---|
| STX-001 | No whole-operation store writer lock or global revision fence | Critical | Two-process stale-writer tests |
| STX-002 | Native store staging uses mutable-name publication/cleanup | High | Pinned publication and hostile replacement tests |
| STX-003 | Audit and displaced archives are separate from state commit | High | Crash/retry artifact reconciliation tests |
| STX-004 | Encrypted restore uses pathname snapshots/promotion/rollback | Critical | Descriptor-bound restore and restart tests |
| STX-005 | Cross-process stage leases and descriptor-bound expiry/cancel cleanup are absent; constructor blanket cleanup is already disabled at the inspected revision | High | Concurrent-process lease, expiry, cancellation and hostile-replacement tests |
| STX-006 | Backup archive and manifest are separate publications | High | Pair consistency and recovery tests |
| STX-007 | Offline receipt outbox has no global stale-state fencing | High | Concurrent replay and receipt idempotency tests |
| STX-008 | RECOIN balance and ledger decisions need latest-state serialization | Critical | Concurrent award/transfer invariants |
| STX-009 | Lazy persistence from read-like APIs bypasses explicit transaction boundary | High | Expired-isolation concurrent tests |
| STX-010 | Same-UID hostile process is outside advisory-lock guarantees | Threat-model gate | Service UID/broker isolation design and tests |

**Current implementation status:** design only. No coordinator code, production-store integration, or new tests have been implemented by this document.