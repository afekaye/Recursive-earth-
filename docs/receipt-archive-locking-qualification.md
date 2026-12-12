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

## Runtime and CI platform findings

The current `.github/workflows/ci.yml` runs all five jobs on `ubuntu-latest` with Bun. This proves only the Linux CI lane; it does not establish that the eventual Recursive Earth host, user devices, or any network-mounted archive directory use the same OS/filesystem. Do not infer cross-platform support from this workflow.

Additional candidates/constraints reviewed:

- **Node `navigator.locks` is not a cross-process solution.** Node documents it as experimental and scoped to resources shared across threads within one process. It is not a durable file lock and cannot coordinate separate server processes. Bun's compatibility reference does not list an implemented `navigator.locks` API. Exclude it from the archive lock design. See [Node global API](https://nodejs.org/api/globals.html) and [Bun Node compatibility](https://bun.com/docs/runtime/nodejs-compat).
- **`fs-ext-extra-prebuilt` is a candidate for a separate spike, not an approved dependency.** Its package documentation advertises prebuilt binaries for Linux/macOS/Windows and Windows `LockFileEx` in addition to POSIX `flock`, but that is package-author documentation, not independent verification of the Recursive Earth Bun runtime, process-death behavior, ABI compatibility, or filesystems. It must be installed and tested under the exact pinned Bun version before consideration. See [package documentation](https://www.npmjs.com/package/fs-ext-extra-prebuilt).
- **`fs-ext` remains a POSIX-oriented alternative.** Its own package notes native compilation and warns that `flock` does not lock over NFS; it recommends `fcntl` only where the Linux server supports it. This rules out assuming the same behavior on arbitrary network storage. See [fs-ext package documentation](https://www.npmjs.com/package/fs-ext).
- **Kernel locks are advisory and inode-bound.** Linux `flock` associates a lock with an open file description and releases it when all associated descriptors close. But processes must cooperate, and path replacement can cause a later opener to reach a different inode. Keep the lock file in a private directory whose ownership and permissions are established at setup; disallow untrusted writers to that directory. See [Linux flock(2)](https://man7.org/linux/man-pages/man2/flock.2.html).

## Recursive Earth deployment context

The previously recorded project context does not establish a production server OS or filesystem. The intended Netlify project `recursive-earth-app` was reported empty/unconfigured, with no verified live production worker or active deployment; the earlier Express backend and Supabase runtime direction do not establish the filesystem semantics of a deployed receipt archive. Android verification is planned, but Android client support does not imply that the server archive runs on Android/Termux.

Therefore, **do not select a production lock implementation from the Ubuntu CI lane alone**. First establish where the receipt archive will physically reside and which process model accesses it. If the eventual architecture stores authoritative receipts in Supabase rather than a shared local file, a local file lock may be the wrong coordination primitive entirely; the authoritative database transaction/uniqueness/locking contract would need separate design and approval. No SQL or Supabase changes are part of this qualification task.

## Platform decision

Current evidence supports only this statement: **the prototype test suite is exercised in Ubuntu GitHub Actions under Bun**. It does not tell us whether the deployed server is Linux, Windows, macOS, container-local, or using a network filesystem. Until deployment constraints are confirmed, the adapter must not claim portability. The first spike may target Linux local filesystems only, but must be labeled as such and must not be wired into production callers.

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
