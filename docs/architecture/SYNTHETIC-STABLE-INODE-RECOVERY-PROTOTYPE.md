# Synthetic stable-inode state commit and recovery prototype

## Scope

This is an isolated, Linux-only test prototype. It does not change the production store, application callers, database, Supabase, permissions, deployment, protected records, descendants, or RECOIN. It is not a production lock implementation.

## One coordination inode

Writers and recovery actors use the same persistent `.state-commit.lock` regular file. The file is created once with no-follow semantics, private permissions and a single hard link; its device/inode identity is checked before use. The file is never unlinked by normal lock release or recovery.

The lock implementation is copied into this isolated branch from the reviewed native prototype in PR #226, with the lock basename aligned to `.state-commit.lock`. A small C holder calls `re_state_lock_acquire()` using directory descriptor 3, which Node passes as an inherited descriptor after opening the trusted state directory with `O_DIRECTORY | O_NOFOLLOW`. The native API opens the lock relative to that descriptor, validates owner/mode/link count and device/inode identity, acquires kernel `flock`, advances the alternating checksummed fencing epoch and returns an opaque handle. The holder retains that handle while the parent transaction process operates. The parent sends a validation request before and after critical filesystem steps; the holder answers only if `re_state_lock_validate()` still confirms the named inode. EOF on the control pipe releases the native handle, including when the parent is killed. The C lifecycle harness is compiled and run in the same workflow. This is a Linux-only process-bound native capability prototype; it is not a Node-API production binding or a cross-platform abstraction. The state directory is a trusted, private service-owned directory; this does not claim safety against arbitrary same-UID mutation outside that trust boundary.

A two-slot checksummed fencing epoch is stored in the lock inode and fsynced before the lock capability is returned. This fencing epoch identifies lock acquisitions; it is distinct from the state generation, which advances only on a committed state transaction.

## Transaction journal

The bounded version-2 journal stores one old state image and one next state image, their SHA-256 digests, a phase, and a record digest. The writer enforces the same 2 MiB bound that recovery enforces.

1. Durably publish `PREPARED`.
2. Replace and directory-sync the primary image.
3. Durably replace the journal with `COMMIT_DECIDED`.
4. Replace and directory-sync `.last-good`.
5. Remove and directory-sync the journal.

Recovery runs under the same stable lock. `PREPARED` means rollback to the old image; `COMMIT_DECIDED` means roll forward to the next image. Every recovery replacement is independently directory-synced. A repeated recovery is idempotent while the journal remains valid.

## Current test coverage

The exact-head workflow compiles the native lock helper and the native lifecycle harness with warnings as errors, runs the C lifecycle suite, then runs the synthetic transaction and recovery suites using the native holder. The synthetic tests include child-process SIGKILL at commit and recovery boundaries, competing recovery actors, fencing progression, cleanup exceptions, and lock-path substitution detection through the native validation request.

These are process-crash tests on the GitHub Actions runner. They do not simulate loss of power or prove storage-controller ordering.

## Qualification still required

- Exact-head GitHub Actions rerun after the native-helper integration and inspection of every job log.
- Independent review of the copied native implementation and the transaction protocol.
- Additional competing writer and recovery stress tests, plus deterministic native syscall-failure injection for lock acquire, generation-slot writes, fsync, validation and release.
- Filesystem/mount-specific ordering evidence and hard-power-loss testing.
- Filesystem/mount-specific ordering evidence and hard-power-loss testing.
- Separate macOS and Windows native implementations and qualification.

Passing process-kill tests is not evidence of hard-power-loss durability. This prototype must not be wired into `server/store.ts` or production callers until separate Owner approval and all platform-specific gates pass.


## Additional process-tree inheritance probe (test-only)

A separate native C test, `tests/native/native_state_lock_process_tree_test.c`, exercises an owner → child → grandchild fork chain. The owner acquires the stable lock; the grandchild deliberately retains the inherited lock open-file-description after both ancestors exit. A fresh contender must time out while that grandchild remains alive. The test then kills and reaps the final holder and verifies a fresh acquisition succeeds. The native workflow compiles this test with warnings as errors and runs it independently.

This closes one specific kernel-lifecycle evidence gap: a surviving grandchild can keep the inherited lock alive after the original owner and intermediate child exit. It is not a production process supervisor, does not prove writer-gate behavior, holder process-group/cgroup containment, stuck-descendant escalation policy, control-pipe failure handling, or restart fencing. LOCK-06 remains OPEN. A production supervisor must still establish process-tree quiescence before authorizing a successor writer.
