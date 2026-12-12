# Descriptor-relative archive filesystem adapter contract

Status: isolated engineering specification only. This document does not implement or authorize production integration.

## Objective

Replace the prototype's `/proc/self/fd/<n>/<child>` pathname bridge with filesystem operations that take an already-open directory descriptor and a validated relative child name. A capability must represent authority over the opened directory object, not authority over a caller-controlled pathname.

## Required platform behavior

- Linux implementation must use descriptor-relative syscalls. Prefer `openat2(2)` for path resolution, with `RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS`; use `RESOLVE_NO_XDEV` where the archive policy explicitly forbids mount-point traversal. Do not silently weaken flags.
- If `openat2` is unavailable (for example, unsupported kernel or seccomp denial), return a stable unsupported error. Do not fall back to `/proc/self/fd`, ordinary path APIs, or a less restrictive resolver.
- Establish the trusted starting directory independently. The native layer must receive an already-open root descriptor or open the configured absolute root by a component-by-component no-symlink walk from `/`; it must not treat a string path as a pinned capability.
- Keep descriptor ownership private to the native capability. Do not expose the raw fd or a writable path property to JavaScript.

## Minimum native operation surface

| Operation | Required primitive | Contract |
|---|---|---|
| Open directory child | `openat2(dirfd, name, ...)` | Relative name only; directory-only; no symlink/magic-link traversal; close-on-exec. |
| Read regular file | `openat2(dirfd, name, ...)` | No-follow resolution; verify with `fstat` that the opened object is a regular file. |
| Create staged file | `openat2(dirfd, name, ...)` | `O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC`; restrictive mode; no replacement. |
| Replace publication | `renameat2(dirfd, staged, dirfd, target, 0)` | Atomic same-filesystem replacement; document overwrite semantics. |
| No-replace publication | `renameat2(..., RENAME_NOREPLACE)` | Atomic destination nonexistence guarantee; no link/unlink emulation. |
| Delete child | `unlinkat(dirfd, name, 0)` | Relative leaf deletion only; reject directory deletion unless a separate explicit API exists. |
| Create directory | `mkdirat(dirfd, name, mode)` | Relative child only; verify resulting object through descriptor. |
| Enumerate | descriptor-backed directory stream | Must not reopen by path; return names only, then validate each name before use. |
| Durability | `fsync(filefd)`, then `fsync(dirfd)` | Preserve required ordering and propagate both failures. |

The implementation may use equivalent Linux syscalls only when their semantics are documented and tested. `renameat2` support must be probed; unsupported no-replace semantics must fail closed.

## Capability lifecycle and concurrency

1. Native capability state owns the directory fd and has a synchronized lifecycle state: OPEN, CLOSING, CLOSED.
2. Every operation acquires an in-flight reference before reading the fd. Close transitions OPEN to CLOSING, rejects new operations, waits for in-flight operations to finish, closes exactly once, then marks CLOSED.
3. Concurrent close must never permit fd reuse while an operation is resolving a child. A JavaScript WeakMap alone is not sufficient to synchronize native fd lifetime.
4. JavaScript receives opaque capability objects; forging, prototype replacement, property shadowing, structured cloning, and cross-worker transfer must not confer authority.
5. Every returned file capability has its own ownership and close discipline. Errors must preserve the syscall errno in a stable machine-readable code.

## Relative-name validation

- Accept exactly one child component for leaf operations. Reject empty names, `.`, `..`, slash, backslash, NUL, and names outside the archive's documented allow-list.
- Do not accept absolute paths or caller-provided multi-component paths in leaf methods.
- For any future multi-component method, resolve the entire path under the pinned descriptor with `openat2` resolution constraints.

## Failure-injection and adversarial test matrix

- Rename or replace the original parent pathname after pinning; all operations must continue to address the pinned directory object.
- Replace a child with a symlink between lookup and open; operation must fail or open only the object resolved under the enforced no-symlink policy.
- Attempt magic-link traversal and `..` escape; both must fail.
- Race close against open/read/create/rename/unlink/fsync in repeated concurrent schedules; no operation may use a recycled fd, and close must wait for in-flight operations.
- Force `openat2` and `renameat2(RENAME_NOREPLACE)` to return unsupported/blocked errors; verify stable fail-closed behavior and absence of path fallback.
- Inject short writes, `EINTR`, `ENOSPC`, `EIO`, fsync failures, rename failures, and close failures; verify staging cleanup/reconciliation semantics.
- Verify destination replacement and no-replace publication independently.
- Verify directory sync occurs after publication and that a failed directory sync is reported as durability-uncertain, not success.
- Verify no archive operation invokes `/proc/self/fd` or legacy path-based archive methods after migration.

## Migration order

1. Implement and compile the native adapter in isolation; do not change production callers.
2. Prove the operation and lifecycle tests above on Linux CI.
3. Move trusted-directory traversal to native descriptor-relative opens.
4. Migrate manifest reads/publication and segment read/write.
5. Migrate backup and restore, including interruption recovery.
6. Migrate compaction and deletion; verify fsync ordering and no-replace behavior.
7. Remove the transitional `.path` getter and every path-based fallback.
8. Only after isolated tests and a separate Owner review may production integration be proposed.

## Explicit non-goals

This specification does not change application code, database schemas, Supabase, protected roots, `re_descendants`, deployment, release state, or production authorization. It does not claim that PR #185 currently satisfies descriptor-relative security.
