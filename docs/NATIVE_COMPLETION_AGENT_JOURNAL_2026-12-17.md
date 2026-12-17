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
- A child that inherits wrappers should treat them as invalid and exit or exec; the addon does not attempt to reinitialize inherited pthread state. The child must not use raw inherited descriptors outside the capability API.
- `tests/native/native_dirfd_fork_guard_test.c` forks with a directory lock and file capability open, attempts child-side read/close/destroy/unlock operations, verifies all return `ECHILD`, and proves a separate capability remains excluded until the parent unlocks. Both application and native CI compile and run this test.
- This does not establish safety for arbitrary external code that bypasses the API and directly manipulates process descriptors, nor does it substitute for supervisor process-tree containment.
