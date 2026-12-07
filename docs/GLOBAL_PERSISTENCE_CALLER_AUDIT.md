# Recursive Earth — Global Persistence Caller Inventory and Mutation-Success Audit

**Cycle:** 64  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only call-site inventory and remediation design. No production code or data changed.

## 1. Inventory result

Current-main `server/store.ts` blob `030aee399229c5a0a5975eac80343fec101173f3` contains **70 occurrences** of `this.persistToDisk(` (including startup recovery/migration and restore paths). The persistence method around line 2570 returns void, catches write errors, sets lastPersistError and logs the error, but does not propagate a typed failure result or throw to most callers.

The call-site inventory spans:
- authentication/session state: owner claim, session revocation;
- user and governance state: create Love user, user governance, policies;
- sectors, descendants and reverse-engineering/quantum/AFEKAYE sessions;
- connection channels and usage counters;
- desktop preferences, audits and Supabase hydration;
- security incidents, actor isolation and IP exceptions;
- ecosystem config, negative sandbox, BALANCE reports and checkpoints;
- RECOIN policy, rewards, login rewards, LOVE/ULVEES, registry and transfers;
- games, OS profiles, social, launch governance and sponsorship;
- UCRE, atomic projects, reinvestments and passkey metadata;
- offline mutation reconciliation and encrypted backup restore.

## 2. Existing explicit failure handling

Two inspected paths explicitly inspect persistence failure after calling the method:
- `reconcileOfflineMutations()` around line 7549 checks `lastPersistError` and rolls back in-memory state so the client queue retains the mutation.
- `confirmEncryptedBackupRestore()` around line 8986 checks `lastPersistError` and verifies the primary file before proceeding with restore phases.

Most other call sites simply call `persistToDisk()` and return success-shaped results or void. Examples:
- `claimOwnerPassword()` around line 2685 returns `{ ok: true }` after persistence call.
- `createLoveUser()` around line 2897 returns the created user after persistence call.
- `updateUserGovernance()` around line 2995 returns the updated user.
- `transferRecoin()` around line 8190 returns `{ ok: true }`.
- `submitLoveContribution()` around line 8066 returns `{ ok: true }`.

Because persistToDisk catches failures, these callers can continue as if persistence succeeded. This generalizes RE-060 beyond RECOIN: accepted user changes, permissions, sessions, sector changes and other important records may be visible in memory and reported as saved even though the disk state was not committed.

## 3. RE-073 — Global mutation APIs can report success after persistence failure

### Root cause
The persistence layer has a void return contract and suppresses errors for compatibility. The majority of mutation callers are not required to inspect a durable commit result or restore the pre-mutation state.

### Evidence
- 70 call sites in current-main server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3.
- persistToDisk around line 2570 catches exceptions, sets lastPersistError and returns normally.
- Only specific callers such as reconcileOfflineMutations and confirmEncryptedBackupRestore explicitly check the error state; numerous other mutators return success immediately after the call.

### Impact
A client may be told that a change was saved when only in-memory state changed. Restart can discard the change. Permission/session changes can be particularly sensitive if the UI believes they were persisted but the next process uses the previous state.

### Solution
Replace the implicit void persistence contract with a typed durable outcome and a single mutation boundary:
1. build a candidate state or capture a safe pre-mutation snapshot;
2. apply and validate the mutation against the candidate;
3. persist primary state through a failure-propagating atomic writer;
4. verify the committed version/hash;
5. publish the candidate to authoritative in-memory state only after primary commit;
6. return a durable receipt/status to the caller;
7. handle secondary last-good failure as committed-but-degraded only after primary commit is proven;
8. on primary failure or corruption-blocked persistence, return failure and retain the previous authoritative state.

For asynchronous Supabase side effects, use a post-commit outbox; do not claim cloud sync is complete merely because local commit succeeded.

### Alternative
Introduce a typed persistence result first and update critical callers incrementally, starting with Owner/auth/session, RECOIN, user governance and backups. This reduces immediate refactor size but leaves unconverted methods vulnerable until complete; track every caller in a migration checklist.

### Dependencies and resources
- candidate-state mutation abstraction or safe snapshot/rollback facility;
- failure-propagating atomic write/read-back API;
- explicit primary vs last-good commit semantics;
- call-site migration inventory;
- fault-injection test harness for write/rename/fsync/read-back/corruption-blocked conditions;
- post-commit outbox for remote sync;
- independent source review.

### Security and data-preservation implications
Never return success for an uncommitted Owner permission, session revocation, financial transaction or user change. Preserve previous state and all backups on failure. Do not roll back by blindly restoring a potentially stale last-good file. Do not let remote sync run before the local commit is durable.

### Implementation steps
1. Define PersistenceOutcome and MutationCommitReceipt types.
2. Implement a new strict persistence API without changing existing behavior globally.
3. Add tests for primary write failure, last-good failure, corruption-blocked persistence, crash after primary commit and rollback.
4. Convert high-risk callers first: Owner/auth/session, RECOIN, user governance, backup restore/migration.
5. Convert remaining mutators and remove legacy void path only after every caller is accounted for.
6. Add static test/lint rule preventing mutation methods from ignoring persistence outcomes.
7. Run full regression, build, typecheck, security tests and isolated recovery drills.

### Verification criteria
- Inject primary write failure into every converted mutation category; assert caller returns failure and in-memory/disk state remain consistent.
- Verify primary commit success plus last-good failure returns committed/degraded, not false failure.
- Verify session revocation and Owner permission changes survive restart before success is shown.
- Verify RECOIN balances and journal receipts reconcile.
- Verify every one of the 70 call sites is either converted or explicitly documented as read-only/non-authoritative.
- Compare pre/post state hashes and backups for preservation.

### Approval
Production code changes and any migration of state semantics require explicit Owner approval. No code change made.

### Exact next action
Prepare a typed persistence API and mutation-wrapper design plus call-site classification table. Do not alter main until approved.

## 4. Cycle acceptance and preservation

Read-only source audit only. No tests run. No state, backup, user permission, session, RECOIN transaction, SQL/Supabase/database, secret, canonical root or protected descendant changed.

RE-073 has a concrete root cause, evidence, solution, alternative, dependencies, security/data implications, implementation and verification path, approval status and exact next action.

**Next cycle:** Cycle 65 — classify all 70 persistence call sites by risk and commit semantics; draft the smallest staged migration sequence and tests for the high-risk paths.
