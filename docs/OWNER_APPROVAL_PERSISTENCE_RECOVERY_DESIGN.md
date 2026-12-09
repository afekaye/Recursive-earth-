# Owner-Approval Design: Durable Persistence, Backup Preconditions and Recovery-Required Mode

**Status:** Proposal only — not implemented in production  
**Scope:** Recursive Earth local state persistence, recovery, Owner authentication, audit durability and Supabase synchronization  
**Related existing findings:** RE-092, RE-255, RE-256, RE-257, RE-258. Do not allocate new finding IDs without reconciling the canonical ledger.

## 1. Executive finding

A read-only inspection of the current stacked source found that persistence hardening has progressed: `server/store.ts` now tracks `lastPersistPrimaryCommitted`, and several high-risk mutation paths check it before reporting success. However, the persistence API still returns `void`, and some critical paths still ignore backup or commit outcomes.

Two concrete examples remain:

1. `claimOwnerPassword` calls `createPreOperationBackup` without checking its return, mutates Owner credentials and `owner_claimed`, calls `recordAudit`, calls persistence again, starts Supabase profile synchronization, and returns success without checking whether the primary state commit succeeded.
2. `hydrateAndSyncSupabase` calls `createPreOperationBackup` without checking its return, merges the remote snapshot into the live in-memory state, rebuilds descendant seals, calls `persistToDisk`, and then continues outbound Supabase synchronization without checking whether the primary commit succeeded or restoring the pre-merge in-memory state.

Additionally, `recordAudit` currently calls `persistToDisk`, starts `syncAuditLogToSupabase` unconditionally, and returns the audit entry without exposing a failed primary commit to its caller.

These are code-path findings, not proof that a failure has occurred in the live installation. No production operation was executed.

## 2. Root causes

- Persistence reports its result through mutable store fields rather than a per-operation return value.
- Backup creation is sometimes treated as best-effort even when the following operation depends on it for recovery.
- Some methods mutate live state before proving that the new state can be committed.
- Audit persistence and remote synchronization are coupled to the call site rather than a verified commit boundary.
- Startup recovery still has a missing-primary path that can create and persist a fresh initial state when no recovery source is found; this must be treated as recovery-required, not as proof that the prior data never existed.

## 3. Required architecture

### 3.1 Explicit persistence result

Replace implicit success with a structured result returned by the persistence boundary:

- `primaryCommitted`: whether the canonical primary state file was atomically written and verified.
- `lastGoodCommitted`: whether the shadow recovery copy was atomically written and verified.
- `directorySyncCompleted`: whether the durability flush was completed where supported.
- `errorCode` and safe diagnostic details.
- `commitId` and the committed state digest.
- `recoveryRequired`: whether the store is blocked pending Owner recovery.

The primary file remains the transaction commit point if that is the approved persistence model. A later .last-good failure must be surfaced as a recovery-copy warning, not misreported as an uncommitted primary write. Callers must consume the returned result directly; do not infer success from a shared mutable boolean.

### 3.2 Verified pre-operation backup receipt

Operations requiring a pre-operation backup must receive a receipt that proves:

- the archive exists;
- the archive digest matches the manifest;
- the manifest is complete and parseable;
- the state payload passes structural validation;
- the backup can be read and restored in an isolated verification path;
- the required backup audit event has reached its defined durable boundary.

If any required check fails, abort before mutating the live state. Return a structured failure and preserve all existing files. Never delete or prune historical backups to make a failed operation proceed.

### 3.3 Candidate-state transaction boundary

For sensitive mutations:

1. Snapshot the current in-memory state and required integrity metadata.
2. Construct a candidate state without mutating the live object.
3. Validate candidate invariants and authorization.
4. Create and verify the mandatory pre-operation backup.
5. Add the business mutation and its audit event to the same candidate.
6. Persist the candidate through the explicit persistence API.
7. If primary commit fails, retain the original in-memory state and return failure.
8. If primary commit succeeds, promote the candidate to in-memory state and rebuild derived seals.
9. Only after commit, enqueue or execute permitted external side effects using idempotent operation IDs.
10. Surface .last-good failure as a warning and schedule safe repair; do not retry the business mutation as if the primary commit never happened.

### 3.4 Audit and remote-side-effect discipline

- Audit entries describing a mutation must commit atomically with that mutation, or use a separate durable append-only journal with an explicit causal reference.
- Do not start Supabase audit/profile/domain synchronization before the local commit result is known.
- Record outbound operations in a durable outbox only after the local primary commit.
- Outbox replay must be idempotent and must distinguish queued, sent, acknowledged, rejected and conflict-review states.
- A failed remote synchronization must not erase or roll back a locally committed operation; retain a retryable outbox record and report the correct status.

### 3.5 Supabase hydration transaction

For `hydrateAndSyncSupabase`:

1. Perform read-only readiness and snapshot retrieval.
2. If a remote snapshot exists, require a verified pre-hydration backup receipt.
3. Merge into a separate candidate state; never assign `this.state = mergeOut.nextState` before the local commit.
4. Validate lineage, protected descendant exclusions, identity mapping, revision rules and audit continuity.
5. Persist the candidate and verify the primary commit.
6. On failure, retain the original in-memory state, preserve the pre-operation backup and do not start outbound synchronization.
7. On success, promote the candidate and rebuild seals.
8. Only then schedule idempotent outbound sync through a durable outbox.

Cloud synchronization must remain fail-closed under the existing Owner approval and migration gates. This proposal authorizes no live Supabase writes, hydration or schema changes.

### 3.6 Recovery-required startup mode

If the primary state is missing or corrupt and no independently verified recovery source is available:

- do not call `createInitialState()` and persist it over the recovery path;
- enter a durable `RECOVERY_REQUIRED` state;
- preserve the missing/corrupt evidence and all backups;
- disable normal mutation, Owner credential claim, financial operations, backup pruning and cloud hydration;
- permit only read-only diagnostics and an explicitly authorized recovery workflow;
- require the Owner to choose among verified recovery sources or explicitly authorize a separately documented new empty installation;
- return a structured service-unavailable response (for example HTTP 503 with code `RECOVERY_REQUIRED`) for blocked normal operations.

A fresh empty state must never be silently substituted for missing historical data.

## 4. Immediate affected paths to gate

The current source inspection identifies at least these call paths for a complete caller audit:

- Owner first-run credential claim (`claimOwnerPassword`).
- Audit append and audit-to-Supabase synchronization (`recordAudit`).
- Supabase remote hydration and outbound synchronization (`hydrateAndSyncSupabase`).
- User governance, global policy and sector governance paths that invoke `createPreOperationBackup`.
- Creation lifecycle changes that invoke `createPreOperationBackup`.
- Checkpoint restore and encrypted backup restore, which already contain stronger pre-operation/commit checks and should be retained as reference patterns rather than regressed.

This list is a starting caller matrix, not a claim that every method has been exhaustively audited.

## 5. Alternatives

**Preferred:** implement the structured persistence result, candidate-state transaction helper, verified backup receipt and durable outbound outbox. This gives one consistent commit boundary.

**Interim containment:** while Owner approval and implementation are pending, disable automatic remote hydration and block mutation paths whose mandatory backup or persistence result cannot be verified. Preserve read-only diagnostics and normal sign-in only if the current state is independently validated and no recovery condition exists.

**Last-resort recovery:** restore from a verified backup into an isolated staging directory, validate hashes and schema, compare record counts and protected identities, then require explicit Owner approval before promoting the candidate. Never overwrite the only surviving copy.

## 6. Verification plan and acceptance criteria

Use isolated temporary stores and injected filesystem/backup/sync adapters. Do not run destructive tests against the live project.

Required fault-injection matrix:

1. Primary state write fails before rename.
2. Primary state rename succeeds but directory sync fails.
3. .last-good write fails after primary commit.
4. Pre-operation archive write fails.
5. Backup manifest write fails.
6. Backup digest or structural verification fails.
7. Backup audit commit fails.
8. Owner claim fails at backup, audit, primary commit and last-good promotion stages.
9. Supabase hydration backup fails.
10. Supabase merge validation fails.
11. Hydration primary persistence fails after a candidate merge.
12. Outbound Supabase sync fails after a successful local commit.
13. Process restart occurs after primary commit but before shadow copy or remote acknowledgment.
14. Primary state is missing with valid .last-good, valid archive, corrupt backup, and no verified recovery source.

Acceptance criteria:

- No mutation returns success unless the primary commit result says committed.
- No backup-dependent operation proceeds without a verified backup receipt.
- Failed primary persistence leaves live in-memory state unchanged.
- No outbound side effect starts before the required local commit.
- A committed local operation remains committed when only .last-good or remote sync later fails; the warning and retry state are explicit.
- Missing/corrupt primary state with no verified recovery source enters recovery-required mode and never silently initializes a fresh state.
- Owner credentials, audit history, wallets, RECOIN ledger, canonical roots and protected descendants remain unchanged in all injected failure tests.
- Restart tests reproduce the same committed/uncommitted outcome from disk.
- Every fault case asserts exact file hashes, state digests, record counts, outbox state and API response.
- Full existing regression suite, TypeScript checks and production build pass.

## 7. Security, data and approval

**Security implications:** false success, credential-claim inconsistency, unaudited state transitions, remote side effects without a durable local commit, and silent replacement of missing historical state can undermine Owner authority and data integrity.

**Data-preservation implications:** all candidate writes must be additive/non-destructive; never delete backups, historical records, canonical roots or protected descendants. Keep the original state bytes and backup hashes for rollback evidence.

**Owner approval:** required before production implementation, changing authentication/Owner claim behavior, changing persistence/recovery policy, enabling or changing Supabase hydration/outbound writes, or changing API behavior. No SQL, migration, database, deployment or production action is authorized by this design.

## 8. Exact next action

Complete a read-only caller matrix for every `createPreOperationBackup`, `recordAudit` and `persistToDisk` caller on the current canonical and stacked branches. Reconcile the matrix with existing findings RE-092, RE-255, RE-256, RE-257 and RE-258 without allocating duplicate IDs. Present the implementation sequence and test matrix for Owner approval. Until approval, keep the relevant production paths unchanged and fail closed where existing safeguards already require it.

---
**Cycle 277 deliverable:** evidence-based, actionable recovery/persistence remediation design. Documentation only; no production implementation or live data operation.
