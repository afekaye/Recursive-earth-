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
