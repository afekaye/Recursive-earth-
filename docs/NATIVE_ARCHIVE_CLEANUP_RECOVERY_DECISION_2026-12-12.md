# Native archive cleanup and orphan-recovery decision — 2026-12-12

## Decision

**Fail closed; do not automatically delete or adopt archive-root orphan candidates.**

The current native capability API exposes descriptor-relative `unlink(name)` and `rmdir(name)`, but not an atomic unlink-by-open-file-identity primitive. A directory listing, digest, open file descriptor, or pre-delete `fstatat` check does not bind a later unlink-by-name to the same inode. The name can be replaced between inspection and unlink.

The safe current behavior is therefore:
- Treat `manifest.json` as the sole commit authority.
- Verify the manifest and every referenced segment before inventory.
- Serialize inventory with the native writer lock and re-read the manifest before returning.
- Classify unreferenced candidates as diagnostic only.
- Never adopt, rename, unlink, truncate, or overwrite archive-root candidates during recovery.
- Keep abandoned `.stage-*`, `.verify-work-*`, old compaction segments, and backup artifacts until an explicitly qualified cleanup primitive exists.
- Keep stale writer locks fail-closed. Age, PID, and token appearance do not authorize lock breaking.

This is a completed safe-recovery policy, not a claim that archive-root garbage collection is implemented.

## Threat model and identity boundary

The native directory capability pins the trusted directory descriptor and uses descriptor-relative operations. Its ancestor walk rejects symlinks and untrusted writable/owned components. This protects against pathname-parent substitution after a directory has been opened.

It does **not** make a basename unlink identity-safe. The native writer lock is cooperative and does not constrain a hostile process running as the same effective UID. Mode `0700` excludes other local UIDs from a private workspace, but does not isolate processes sharing the workspace owner UID.

A proposed quarantine sequence (rename candidate to a unique no-replace quarantine name, open it through the pinned quarantine directory, compare device/inode/type against a previously held file descriptor, then unlink) can detect replacement before the identity comparison. It still cannot guarantee that the quarantine name remains bound to that inode between comparison and unlink when an attacker with the same UID can mutate that directory. Therefore this sequence is **not accepted as a hostile-same-UID-safe deletion primitive**.

Before general archive-root deletion is enabled, choose and independently review one of:
1. Move archive mutation/cleanup behind a dedicated service UID and ensure untrusted processes cannot write the quarantine directory; enforce that isolation operationally, not only by a cooperative lock.
2. Introduce a platform-specific kernel primitive that deletes by a validated file handle, with privilege requirements, filesystem support, portability and failure semantics explicitly qualified.
3. Continue retaining candidates and require Owner-controlled offline maintenance while the above isolation/primitive is unavailable.

No current code path may imply option 1 or 2 has been implemented.

## External-sort workspace boundary

The verifier creates a random `.verify-work-<uuid>` directory with mode `0700` under the already pinned archive directory and opens a child directory capability. Run creation, merge, read and normal cleanup occur relative to that child capability. This is only an ephemeral-workspace boundary; it is not reusable for deleting archive-root segments, backups, compaction outputs or writer locks.

A concrete cleanup defect was fixed: if exclusive creation of a random run name fails with `EEXIST`, failure cleanup must not unlink that name. Both run creation and merge now record whether this process successfully created the file and only attempt cleanup when that flag is true. Deterministic collision tests assert that neither create nor merge attempts to unlink a pre-existing name.

A process crash can still leave a private workspace. The read-only inventory reports it; no recovery path adopts or deletes it. The verifier's same-UID workspace assumption is explicit and does not establish protection against a hostile process running under the same UID.

## Failure-injection and race evidence

The native syscall harness already exercises:
- `read`: EINTR retry and EIO propagation.
- `close`: ambiguous EINTR/EIO reporting and stable repeated-close behavior.
- `unlinkat`: EIO propagation.
- `rmdir` (implemented through `unlinkat(AT_REMOVEDIR)`): EIO propagation and successful retry after the one-shot fault.
- Directory enumeration failures including `readdir`, allocation, `strdup`, and `closedir`.
- Parent-path substitution after opening the trusted directory; subsequent operations remain relative to the pinned directory capability.

Archive-level inventory tests now inject failures before/after manifest verification, directory listing, and manifest recheck. Every failure must release the writer lock and retain all candidate names. A race test replaces a listed candidate with a symlink after enumeration and before inventory returns; the inventory remains diagnostic, does not follow the symlink target, and does not alter either the replacement or sentinel target.

The external-sort test also injects exclusive-create name collisions for both run creation and merge and asserts that a pre-existing object is never unlinked.

These tests establish the current **non-destructive** recovery contract. They do not establish safe deletion of archive-root candidates.

## Required gates before any destructive cleanup

- [ ] Dedicated cleanup identity boundary or kernel identity-bound deletion primitive selected and implemented.
- [ ] Race tests replace source names before quarantine rename, replace quarantine names after open, and attempt parent-directory substitution; unexpected objects must never be deleted.
- [ ] If quarantine restoration collides, preserve both objects and return a durable unresolved-recovery record; never overwrite either.
- [ ] Fault injection at every create/open/stat/rename/fsync/unlink/rmdir/close boundary, including ambiguous rename and directory-sync outcomes.
- [ ] Crash/power-loss tests at each quarantine and deletion boundary on supported filesystems.
- [ ] Archive-level tests prove referenced manifest objects are never eligible and that generation changes invalidate stale cleanup plans.
- [ ] Independent security review of the trust boundary, same-UID assumptions, and platform-specific implementation.
- [ ] Owner approval before enabling destructive cleanup in any production caller.

## Current production boundary

This design and its tests remain isolated to PR #199 / Issue #200 synthetic native archive work. No production archive callers, live backups, canonical roots, historical records, Supabase/SQL/Auth, or `re_descendants` were changed. No merge or deployment is authorized by this work.


## Dedicated service-UID isolation qualification — test-only evidence

A Linux CI qualification has been added in tests/native/qualify_service_uid_cleanup_boundary.sh, using the descriptor capability implementation in tests/native/native_dirfd_service_uid_boundary_test.c. The test creates two distinct, temporary OS accounts: a dedicated archive-service UID and an adversary UID. A root-owned, non-writable parent contains an archive directory owned by the service UID with mode 0700.

The adversary UID separately attempts to rename the candidate, substitute a symlink at its name, and unlink it. Each operation must be rejected by kernel discretionary-access controls. The service UID then reopens the trusted directory through re_dir_open_trusted, verifies the original candidate contents through the descriptor API, removes it with re_dir_unlink, and syncs the directory. A sentinel outside the archive must remain unchanged.

The crash-recovery part starts a separate service process, creates and syncs an unpublished .stage-crash-recovery.tmp, syncs the directory, and terminates abruptly with exit status 73. The adversary UID must still be unable to replace the stage. A fresh service process reopens the directory and inventories it; the crash-left stage must remain present. Recovery deliberately retains it rather than automatically deleting it.

The native workflow runs this qualification on ubuntu-latest with temporary distinct UIDs and passwordless sudo. It is intended to demonstrate a genuine different-UID OS permission boundary and the behavior of the native descriptor operations under that boundary. It does not establish that the application has been migrated behind a dedicated service process, that deployment guarantees exclusive use of the service UID, or that a hostile process sharing that UID is contained. Root/privileged administrators remain trusted. The test is not production cleanup authorization and does not alter any existing archive data.

### Operational conditions required before adopting this boundary

- The archive directory and every quarantine/work directory must be owned by the dedicated service UID and inaccessible to application workers, plugins, shell sessions, and other untrusted UIDs.
- Only the narrowly scoped archive service may run under that UID; no unrelated process or user-controlled code may share it. A cooperative lock is not a substitute.
- The service must keep archive mutation behind a narrow request interface, validate manifest generation and object eligibility itself, and use only its pinned descriptor capabilities for cleanup.
- Service startup, restart, credentials, process supervision, privilege dropping, filesystem ownership, backup/restore, and upgrade procedures must be specified and independently reviewed.
- If exclusive UID ownership cannot be enforced in the actual deployment environment, retain the current non-destructive inventory policy. Do not fall back to same-UID mode-0700 workspaces or basename checks.

This is a test-only qualification of the proposed OS boundary. Until the service architecture and its deployment controls are implemented and independently reviewed, general archive-root garbage collection remains blocked.


## Archive-service process design and quarantine restart tests

The separate service architecture is specified in `docs/NATIVE_ARCHIVE_SERVICE_PROCESS_DESIGN_2026-12-12.md`. The intended service uses a systemd-managed `DynamicUser`, private `StateDirectory` and `RuntimeDirectory`, no capabilities or network access, no plugin/script loading, and a bounded Unix-domain archive protocol. It validates peer credentials and accepts archive-domain operations only; generic path-based filesystem operations are excluded. The design explicitly notes that socket ACLs cannot distinguish untrusted code running inside the same application process/UID. Such plugins must be isolated into separate sandboxed processes and cannot run inside the archive service.

The native test capability now includes `re_dir_publish_between`, an atomic cross-directory `renameat2(RENAME_NOREPLACE)` operation that requires both pinned directories to be private to the effective UID. The service-UID fixture now covers two process-restart scenarios: after a process exits immediately after moving a candidate into a private quarantine directory and syncing both directories, a fresh process restores it when the destination is absent; when a replacement appears at the destination before restart recovery, restoration returns `EEXIST` and byte-level checks verify that both the replacement and quarantined original remain untouched. The syscall fault harness injects a cross-directory rename `EIO`, then verifies the source remains and a subsequent successful move preserves its bytes.

These are process-termination and descriptor-operation tests, not a running systemd service, durable journal implementation, or power-loss test. The service manager, IPC protocol, append-only recovery journal, journal replay, service readiness gating, and deployment process/cgroup inspection remain unimplemented. General cleanup remains blocked; no archive-root orphan deletion is enabled.
