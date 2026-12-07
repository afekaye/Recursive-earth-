# Authentication Session Lock-Path Symlink and Directory Trust Audit

**Cycle:** 139  
**Scope:** local session repository lock-path handling in draft PR #33.  
**Exact inspected head:** `10257a9be088905968bbc89062aea0d87f4677ce`.  
**Method:** read-only source/test inspection. No symlink, lock, session file, credential, or runtime state was created or changed.

## Finding RE-227 — lock-path inspection follows symlinks and does not verify existing parent-directory protection

### Evidence

- `server/sessionRepository.ts` blob `015583e1d3b528b03bff60d9cd43152acff7006c`:
  - Lines 43–47 resolve the configured session file and derive `.lock` and recovery-marker paths.
  - Lines 107–112 call `mkdirSync(parent, { recursive: true, mode: 0o700 })`, then create the lock directory and owner file.
  - Lines 120–128 use `fs.statSync(lockPath)` and `fs.readFileSync(ownerPath)` when a lock already exists. `statSync` follows a symbolic link; the owner metadata read also follows a link in the path.
- The configured session path can be overridden by `RECURSIVE_EARTH_SESSION_FILE`; the repository does not establish that an already-existing parent directory is owned by the service account or protected from other local writers.
- A creation mode of `0o700` does not change permissions on an existing directory. The inspected code does not independently verify the existing parent directory's ownership/mode before relying on it for lock-path security.
- `tests/sessionRepository.test.ts` blob `e919e9d6fc7bc3c9cd1c453c45cde21b239965b1` includes a test that rejects a symlink at the **session data file** path. It does not test a symlink at the lock directory/path, a swapped lock symlink, or an unsafe existing parent directory.
- This finding is in an unmerged Draft PR. No evidence establishes exposure in a production deployment or that an attacker can write to the configured session directory.

### Root cause

The session data file receives explicit no-follow handling, but the lock directory and its owner metadata are inspected through ordinary path-following operations. The repository assumes the containing directory is private without verifying that an existing configured directory actually has safe ownership and permissions.

### Impact and threat conditions

If an untrusted local actor can create or replace entries in the session repository's parent directory, they may place a symlink at the lock path or manipulate lock metadata observed by the stale-lock reclamation logic. This can interfere with lock acquisition/recovery and create denial-of-service or lock-ownership confusion. The exact impact depends on the operating system, filesystem, process identity and parent-directory permissions.

This is a conditional local-filesystem threat, not a demonstrated remote exploit. No claim is made that an attacker can read session contents or bypass authentication from this issue alone.

### Preferred remediation

1. Complete the OS-handle lock adapter described in `AUTH_SESSION_LOCK_REPLACEMENT_DESIGN.md`; do not retain directory/PID stale reclamation as a fallback.
2. Open the stable lock file without following a final-component symlink/reparse point, then validate the opened handle with OS metadata (regular file, expected owner, restrictive mode, expected device/filesystem where available).
3. On POSIX, use handle-relative safe operations where required (for example, a reviewed native `openat`/no-follow implementation) so checking a pathname and then opening it cannot be raced by replacement of the path.
4. Require the session repository directory to be dedicated to the service, owned by the service identity, and not group/world writable. Verify an existing directory; do not assume `mkdir({ mode: 0o700 })` tightened it.
5. On Windows, reject unexpected reparse points and use a handle-based lock implementation with explicit file identity checks.
6. If the lock path, parent directory or filesystem cannot be verified, fail closed and leave all artifacts untouched for operator review.
7. Do not read `owner.json` through a symlink, rename a symlink target, or automatically delete suspicious lock artifacts.

### Alternative

If a fully reviewed native handle adapter is not immediately available, constrain the session repository to a pre-provisioned private directory whose ownership and permissions are verified at startup, and disable automatic stale-lock reclamation. On any unexpected lock path or directory metadata, fail startup. This is a temporary containment, not a complete replacement for kernel-managed locking.

### Data preservation and security

- Preserve the session JSON file, recovery marker, all backups and signing-key configuration.
- Never unlink or rename an unexpected symlink or target automatically.
- Do not relax session-file no-follow protections.
- Do not treat a lock-path validation failure as permission to create a new session file or reset authentication state.
- Keep the existing durable commit marker protocol; lock safety and commit recovery are independent controls.

### Implementation and verification

1. Add a lock adapter with handle-based no-follow acquisition and explicit platform capability checks.
2. Add startup validation for existing parent directory ownership, mode and filesystem support.
3. Reject symlink/reparse-point lock paths and suspicious file types without modifying them.
4. Add deterministic tests for a lock-path symlink to an external directory, a symlink swap between inspection and open, a symlinked parent component, world/group-writable parent directory, hard link, FIFO/device path and Windows reparse point.
5. Assert the target directory/file bytes and metadata remain exactly unchanged after rejection.
6. Run the process-level ownership race, SIGKILL release and interrupted-commit tests from the lock replacement design on every claimed OS/filesystem.
7. Independently inspect the actual opened handle identity, not just the pre-open pathname.

**Acceptance:** no symlink or reparse-point lock path is followed; no unsafe existing parent directory is accepted; rejected artifacts remain byte-for-byte and metadata-preserved; lock ownership is held by the OS handle; crash releases the handle but does not bypass a pending recovery marker.

### Approval and status

**Owner approval required:** source/dependency changes, native adapter selection, filesystem support policy, deployment directory changes and any migration/recovery action.

**Status:** inspected; conditional local-filesystem weakness identified; root cause and evidence documented; preferred and alternative remediation designed; awaiting Owner approval; not implemented; not runtime-tested; not independently verified. No source, lock artifact, session, backup, key, database, permission or deployment changed.

**Exact next action:** include RE-227 in the session-lock replacement review and block PR #33 from merge until the lock-path no-follow and parent-directory acceptance tests pass.
