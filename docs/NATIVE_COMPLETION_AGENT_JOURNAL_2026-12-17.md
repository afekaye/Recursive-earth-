# Native descriptor-bound completion journal — 17 December 2026

## Scope

This branch adds an optional Linux native-directory mode to the existing development/test `FileCompletionAgentJournal`. When a `NativeReceiptDirectoryCapability` is supplied, every journal transaction uses the same retained directory capability for:

1. directory-inode exclusive flock acquisition;
2. snapshot open/read and entry identity verification;
3. exclusive temporary snapshot creation;
4. bounded writes and file fsync;
5. descriptor-relative atomic publication;
6. directory fsync;
7. descriptor-relative read-back and digest/revision reconciliation;
8. lock release through the retained directory capability.

The pathname-based development adapter remains for existing tests. The native mode does not fall back to pathname operations after construction.

## Lock model

The native mode locks the directory inode itself, not a pathname lock file. The Node-API implementation opens a second descriptor for the same directory inode and acquires nonblocking exclusive `flock`. The lock descriptor is retained by the native directory capability and is closed on explicit unlock or capability close. A process crash closes descriptors and releases the kernel lock. There is no stale-lock reclamation, lock-file unlink, or lock-name replacement race.

The native wrapper rejects a second lock acquisition on the same capability object. Separate capability objects opened on the same directory inode contend through the kernel flock. The journal adapter also serializes transactions per instance through the native lock API.

## Publication and recovery

Temporary snapshots are created exclusively with a bounded random name. They are written in bounded chunks, fsynced, closed, renamed relative to the retained directory descriptor, followed by directory fsync and descriptor-relative read-back. A failed or uncertain temporary artifact is deliberately preserved; this adapter does not unlink it after a separate identity check. Native-mode orphan-temp discovery is currently suppressed (returns no candidates) until a separate Owner-reviewed, descriptor-bound inventory/recovery protocol is implemented.

A failed directory fsync or mismatched/unavailable read-back returns `COMMIT_UNCERTAIN`; the in-process native directory lock remains held for reconciliation. The caller must not retry with a new operation until the uncertain outcome is reconciled.

## Verification

The integration tests cover:
- full create/lease/checkpoint/Owner-approval/success lifecycle using native descriptor I/O;
- restart/read-back using a newly opened directory capability;
- parent-path rename and symlink replacement after opening, proving writes remain anchored to the retained directory inode;
- lock contention across independent directory capabilities;
- release and reuse after explicit unlock/capability close;
- persistent Owner approval actor/session/step-up references in the same snapshot transaction.

## Explicit limitations

- This remains a development/test journal adapter, not a production completion-agent supervisor.
- The injected Owner verifier remains a contract boundary; a real authenticated Owner session and one-use step-up verifier must be integrated separately.
- The durable external audit outbox, production transaction provider, worker identity/revocation fencing and cross-platform implementations remain outstanding.
- Native descriptor mode is Linux-only and depends on `openat2`, `renameat2`, Node-API and `flock`; macOS and Windows are not qualified.
- The native-mode orphan inventory/recovery workflow is intentionally incomplete and fails closed by suppressing automated cleanup.
- Independent security review, process-crash/fork/inherited-descriptor qualification and full supervisor integration remain required before production use.




## One-use approval consumption and identity precision

- Snapshot format version 2 includes a consumed-step-up-reference ledger. The ledger stores only a SHA-256 digest of each verifier-issued one-use reference and the unique `owner_approved` event ID.
- Approval verification, duplicate-consumption rejection, task approval mutation, event append and ledger insertion occur under the same journal transaction and are committed together in one checksummed snapshot publication. Reusing a step-up reference for another task is rejected even if a verifier returns a different approval reference.
- Envelope validation requires a one-to-one mapping between consumed references and Owner-approval events. The raw step-up reference is never persisted.
- This is journal-local replay prevention for the development/test adapter. It does not replace a production authenticated Owner session, a globally authoritative one-use challenge ledger, or an external transactional provider. The verifier must issue a unique reference for each one-use challenge.
- Generic native directory/file identity comparisons now carry and compare timestamp seconds and nanoseconds separately; millisecond floating-point values are retained only for display/archive metadata, not identity decisions.
- Version-1 development snapshots are not automatically migrated. They fail closed under the version-2 validator and must be preserved for explicit test-fixture migration; no production data migration is implied.



## Fork and inherited-descriptor ownership boundary

- Every native directory and file capability records the creating process ID at construction. Every capability operation checks that owner PID before touching its inherited pthread mutex or descriptor; a forked child receives `ECHILD` from reads, writes, identity checks, lock/unlock, close and destroy operations on parent-created capabilities.
- This pre-mutex check is intentional: after `fork()` in a multithreaded process, a pthread mutex may have been held by a thread that does not exist in the child. Checking ownership first prevents the child from deadlocking on that inherited mutex.
- In particular, a child cannot call the wrapper's `flock(LOCK_UN)` path on the inherited open-file description. The parent's kernel lock remains held until the creating process releases it or exits. A child may open a new capability under its own PID, but it still observes the parent's lock as busy.
- On the first attempted API operation in the child, the PID guard closes only that child's duplicate lock/directory/file descriptors (without `flock(LOCK_UN)`), marks the inherited wrapper closed in the child's private address space, and returns `ECHILD` before touching inherited pthread mutexes. The parent's descriptor references continue to hold the lock; if the parent exits, the child's closed duplicates cannot pin the lock. A child that never calls the API must promptly `exec` or exit because inherited `O_CLOEXEC` descriptors remain open until then. Do not reuse inherited wrappers; open fresh child-owned capabilities after the guard has rejected them.
- `tests/native/native_dirfd_fork_guard_test.c` is the single-threaded process-lifecycle test: the child verifies inherited directory/file operations return `ECHILD`, a fresh capability sees `EBUSY` while the owner is alive, then the owner exits without unlocking and the child successfully acquires the lock. This proves the child cannot unlock the parent and cannot keep the flock alive after owner exit.
- `tests/native/native_dirfd_fork_mutex_test.c` is deliberately separate: a second parent thread holds the directory mutex across `fork()`. The child invokes inherited directory/file operations only through the PID-guarded API; it must return `ECHILD` without touching the mutex left locked by a vanished thread. The child does not allocate, initialize pthread objects or open fresh capabilities in this multithreaded post-fork test. A timeout turns any deadlock into a deterministic failure.
- Both application and native CI compile and run both harnesses with `RE_TESTING` hooks enabled only for test builds.
- This does not establish safety for arbitrary external code that bypasses the API and directly manipulates process descriptors, nor does it substitute for supervisor process-tree containment.


## Production Owner-verifier integration review

- The current production authentication path in `server.ts` verifies the existing local HMAC or Supabase-backed session, reloads the current user, rejects revoked sessions, and requires the Owner role for Owner-only routes. It attaches a symbol-bound trusted Owner session context.
- `server/receiptArchive/ownerSessionAdapter.ts` is an archive-scoped adapter. It revalidates current Owner role, session revocation, Supabase identity binding and a scoped session binding. It does not implement a fresh step-up challenge, one-use nonce issuance/consumption or a completion-task approval audit transaction.
- The completion journal verifier is injected into `FileCompletionAgentJournal`; the implementation and integration tests are not imported or instantiated by the production `server.ts` request lifecycle. No production completion-task route or durable production completion-store binding was found in this reviewed tree.
- Therefore the journal-local one-use ledger is not yet connected to real production Owner authority. Production acceptance requires a separately reviewed verifier that binds current Owner identity, session, task ID/type, payload digest, task revision, action, policy version, challenge expiry and unique challenge ID; challenge consumption and approval audit must share the authoritative durable transaction. Fail closed when identity/revocation/challenge storage is unavailable.
- No production route, store, authentication or database code was changed in this PR. This review is a boundary finding and integration requirement, not a claim of production readiness.


## Proof verification versus one-use consumption boundary

- The injected `CompletionOwnerApprovalVerifier` contract is now explicitly read-only/non-consuming: it may authenticate and inspect a proof but must not irreversibly burn, revoke or reserve the one-use credential. The journal's atomic snapshot publication is the consumption point for this development adapter.
- Added a deterministic pre-rename snapshot-write failure test. It proves that a read-only verifier can re-verify the same proof after a failed journal write, that no approval or consumed-reference entry appears before durable publication, and that a retry commits exactly one approval and one consumed-reference entry.
- This does not make a side-effecting external verifier safe. Any production verifier that consumes a challenge in a separate service/database would recreate the pre-commit proof-loss window. Production must implement challenge consumption, task approval and audit event in the same authoritative transaction (or an explicitly idempotent reservation/commit protocol with crash recovery); the file-backed adapter cannot promise cross-system atomicity.
