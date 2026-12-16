# Synthetic stable-inode state commit and recovery prototype

## Scope

This is an isolated, Linux-only test prototype. It does not change the production store, application callers, database, Supabase, permissions, deployment, protected records, descendants, or RECOIN. It is not a production lock implementation.

## One coordination inode

Writers and recovery actors use the same persistent `.state-commit.lock` regular file. The file is created once with no-follow semantics, private permissions and a single hard link; its device/inode identity is checked before use. The file is never unlinked by normal lock release or recovery.

The Linux util-linux `flock` executable acquires an exclusive kernel advisory lock on that inode. Its `-F` mode execs a small Node lock-holder in place. The holder remains alive while the caller's pipe is open and also checks that its parent PID remains unchanged. If the caller is killed, pipe closure or reparenting causes the holder to exit, closing the kernel lock. This is a prototype dependency on Linux, util-linux `flock`, local filesystem advisory-lock semantics and the parent/child process lifecycle; it is not a cross-platform abstraction. The CLI adapter opens the lock pathname separately from the JavaScript metadata-validation descriptor, so it is not a descriptor-bound capability against a same-UID actor able to mutate the trusted directory. Replacing this adapter with the native descriptor-relative lock capability (such as the isolated native prototype in PR #226) is a mandatory gate before any production use.

A two-slot checksummed fencing epoch is stored in the lock inode and fsynced before the lock capability is returned. This fencing epoch identifies lock acquisitions; it is distinct from the state generation, which advances only on a committed state transaction.

## Transaction journal

The bounded version-2 journal stores one old state image and one next state image, their SHA-256 digests, a phase, and a record digest. The writer enforces the same 2 MiB bound that recovery enforces.

1. Durably publish `PREPARED`.
2. Replace and directory-sync the primary image.
3. Durably replace the journal with `COMMIT_DECIDED`.
4. Replace and directory-sync `.last-good`.
5. Remove and directory-sync the journal.

Recovery runs under the same stable lock. `PREPARED` means rollback to the old image; `COMMIT_DECIDED` means roll forward to the next image. Every recovery replacement is independently directory-synced. A repeated recovery is idempotent while the journal remains valid.

## Qualification still required

- Run the exact-head GitHub Actions workflow and inspect its logs.
- Independent review of the locking and transaction protocol.
- Actual child-process SIGKILL/restart matrix at every publication boundary.
- Competing writer and competing recovery process qualification, including timeout and cleanup failures.
- Filesystem/mount-specific ordering evidence and hard-power-loss testing.
- Separate macOS and Windows native implementations and qualification.

Passing process-kill tests is not evidence of hard-power-loss durability. This prototype must not be wired into `server/store.ts` or production callers until separate Owner approval and all platform-specific gates pass.
