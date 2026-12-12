# Receipt archive locking qualification gate

Status: **BLOCKED — test-only prototype; no production integration**

Branch: `agent2/receipt-archive-schema-cache-hardening-2026-12-12`  
Related prototype: `tests/boundedReceiptIndexPrototype.test.ts`

## Finding

The current prototype creates `.receipt-archive.lock` with exclusive-create (`open(..., "wx")`), writes and syncs a random ownership token, then releases by reading the pathname and unlinking it if the contents match.

That release sequence is not atomic. A process can replace the lock pathname after the token read and before `rm`; the releasing process can then remove a different process's lock. A second pathname/stat check only narrows the race and does not close it.

The existing BRI-09 and BRI-10 tests establish cooperative contention rejection and fail-closed behavior for an orphaned lock. They do **not** qualify hostile pathname replacement, owner death recovery, or race-free release.

## Safe boundary for this prototype

- Keep the exclusive-create lock and fail-closed stale-lock behavior for isolated tests only.
- Do not add automatic stale-lock deletion or PID/age-based lock stealing.
- Do not describe token-checked unlink as race-safe.
- Do not connect this prototype to production receipt, transaction, audit, isolation, or authorization paths.

## Required production primitive

Evaluate a vetted cross-process OS locking implementation that holds an operating-system lock on an already-open file descriptor for the full critical section. Release must be performed by closing that same descriptor; it must not depend on checking and unlinking a mutable pathname.

The persistent lock file should not be removed during normal release. All cooperating processes must use the same lock primitive and stable lock-file location. The implementation must explicitly document supported operating systems and filesystem semantics (including whether network filesystems are unsupported).

A library or native binding is not approved merely because it offers a lock API. Review maintenance, platform support, Bun/Node compatibility, native build requirements, lock semantics after process termination, and behavior on unsupported filesystems before selecting it. Do not add a dependency until that review is complete.

## Candidate review — no dependency selected

A preliminary documentation review found three distinct approaches; none is approved yet:

- **`fs-ext` / `flock`:** exposes an advisory lock on an open file descriptor, which matches the desired kernel-released-on-process-exit model. The published npm documentation shows the descriptor-based API, but the package is a native addon and its listed release is old enough that Node ABI, Bun, build-toolchain, Windows, and current maintenance support must be verified before use. See [fs-ext npm documentation](https://www.npmjs.com/package/fs-ext).
- **`proper-lockfile`:** uses an atomic directory-creation strategy with mtime-based stale detection. Its own documentation acknowledges that manually removing a live lock and immediately creating a replacement is not detected; stale-time takeover also means a paused but live owner can lose the lock. It is therefore not equivalent to a kernel-held descriptor lock for this critical section. See [proper-lockfile design and limitations](https://github.com/moxystudio/node-proper-lockfile#compromised).
- **`@osdlc/file-lock`:** documents Node 22+/Bun support and Linux/macOS tests, but it is 0.x, depends on hard links, does not test Windows, and uses token/rename/stale-marker file protocol rather than a kernel-held lock. Its own documented takeover/reaper timing caveats mean it is not accepted as the production primitive without independent source review and adversarial tests. See [package platform and behavior notes](https://osdlc.github.io/osdlc/libraries/ts/file-lock/).

An OS advisory lock is not protection against an actor who can rename or replace the lock file in a writable parent directory: a new opener may reach a different inode. Therefore, any descriptor-lock implementation must also keep the lock file in a private, owner-controlled directory, verify directory ownership/permissions at setup, and fail closed if that boundary is not satisfied. The adversarial path-replacement test must cover both replacement attempts and the permission boundary; it must not assume `flock` alone prevents pathname substitution.

**Decision:** retain the existing test-only fail-closed behavior. Do not add `fs-ext`, `proper-lockfile`, or `@osdlc/file-lock` yet. First verify the intended deployment OS/filesystem matrix and native build constraints, then prototype a descriptor-lock adapter in a separate isolated test file and run independent-process tests. If cross-platform requirements cannot be met by one reviewed primitive, keep production integration blocked rather than silently switching lock protocols.

## Mandatory qualification matrix

1. **Mutual exclusion:** two independent OS processes contend for the same archive; exactly one enters the critical section.
2. **Crash release:** terminate the lock owner without cleanup; the OS releases the lock and a second process can acquire it.
3. **No pathname-unlink race:** while one process holds the descriptor lock, replace/rename the visible lock pathname in a controlled adversarial fixture; the original lock owner must never unlink or release another process's lock.
4. **Concurrent append/compact/lookup:** every operation uses the same lock scope; no torn journal record, stale index publication, or lookup of an inconsistent generation.
5. **Acquisition failure:** permission errors, unsupported locking, and I/O failures fail closed; they must not fall back silently to the current token file.
6. **Durability:** journal and index fsync/rename/directory-sync failure injection remains covered independently of lock behavior.
7. **Platform matrix:** execute the process tests on each supported OS and filesystem class; explicitly mark unsupported combinations rather than inferring portability.

## Exit criteria

The gate can be reconsidered only after a primitive is selected and reviewed, the cross-process matrix passes in CI, and the normal persistence suite plus TypeScript checks and build pass. Even then, this qualifies a locking component only; it does not authorize production receipt-archive integration.

## Current CI evidence

At the time this note was added, the latest workflow had passed persistence/authorization tests, application/server TypeScript validation, server/test TypeScript validation, and production build. The dedicated 10k/100k/1m RSS/heap benchmark was still running. See workflow run [48963967217](https://github.com/afekaye/Recursive-earth-/actions/runs/48963967217); do not treat an in-progress benchmark as a pass.
