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


## Architecture decision — database authority plus local derived archive

**Selected direction: use both, with PostgreSQL/Supabase as the sole authoritative commit point.** This is an architecture decision for the prototype and test plan only. It does not authorize schema changes, SQL execution, migrations, production wiring, or deployment.

### Authority boundary

- **Authoritative receipt ledger:** PostgreSQL reached through the approved server-side Supabase connection. A receipt is globally committed only after the database transaction commits successfully.
- **Local archive/index:** derived, append-only replica and bounded lookup accelerator. It may be rebuilt from verified authoritative records and may be used for local historical lookup only when its generation/digest is known to match a trusted database checkpoint.
- **Offline state:** queued intent is explicitly `pending` / `not_committed`. It must not be represented as a committed receipt, final transaction, audit completion, or completed isolation action until the database confirms commit.
- **Reconciliation:** replay uses a stable idempotency/transaction ID. A retry must return the original committed result or create exactly one receipt; it must never create a second financial/security effect.
- **Cache failure:** local archive/index write failure after database commit does not reverse or erase the database commit. It creates a durable reconciliation task/health signal and the cache is rebuilt later.
- **Database failure:** failure or ambiguous acknowledgement must not be reported as success. Resolve ambiguity by querying the same idempotency key before retrying; if the authoritative outcome cannot be established, fail closed and retain a pending/unknown state.
- **No authority inversion:** a local receipt, export, backup, stale cache, or client-generated receipt can never advance the authoritative database generation or override a conflicting committed database row.

### Database transaction contract to prototype (no SQL executed)

A future server-side transaction should atomically:
1. validate the caller's authorization and the operation's expected state;
2. claim the stable transaction/idempotency key under a database-enforced unique constraint;
3. write the authoritative receipt and all required audit/outbox records in the same transaction;
4. apply the associated business-state mutation in that same transaction where the domain requires atomicity;
5. commit once, returning the canonical receipt identity and commit result.

A duplicate idempotency key must be handled by comparing the canonical request digest and returning the prior result only when the request is identical. Reuse of the same key with a different request digest is a hard conflict, not a second execution. Do not rely on a prior SELECT-only existence check for uniqueness under concurrency. Use database constraints and transaction semantics; retry serialization/deadlock failures only with bounded, classified retries. PostgreSQL documents that serializable transactions can abort with serialization failures and require retry handling, and that uniqueness conflicts remain possible under concurrency. See [transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html), [transaction modes](https://www.postgresql.org/docs/current/sql-set-transaction.html), and [locking](https://www.postgresql.org/docs/current/explicit-locking.html).

### Local replica contract

The local archive retains its current bounded index and append-only journal design as a rebuildable projection. Its file-lock qualification remains separate: a local file lock may coordinate processes sharing one supported local filesystem, but it is not the cross-instance authority mechanism for the database ledger. The current token/unlink lock remains test-only and is not qualified for production. A local replica must record source database identity, committed checkpoint/generation, canonical receipt digest, and verification status; stale or unverifiable projections are not served as authoritative history.

### Required isolated failure-injection tests before any integration proposal

1. Database transaction aborts before commit: no authoritative receipt, business mutation, audit/outbox row, or local `committed` status appears.
2. Database commits but response acknowledgement is lost: retry with same key discovers and returns the original canonical receipt; no duplicate effect.
3. Two concurrent requests use the same key and same digest: exactly one logical receipt/effect; both callers resolve to the same canonical result.
4. Same key with different request digest: deterministic conflict; no second receipt/effect.
5. Concurrent requests use different keys against the same constrained business state: database constraints/transaction isolation prevent invariant violation.
6. Database commit succeeds, local archive append fails/ENOSPC: database remains authoritative; replica marked stale/rebuild-required; no false rollback claim.
7. Local append succeeds but database transaction aborts: local entry is rejected/quarantined as uncommitted and never served as authoritative.
8. Process dies between database commit and local projection: restart reconciles from database checkpoint and restores the missing projection idempotently.
9. Network timeout before commit versus after commit: both ambiguity paths are tested separately; neither is guessed to be success.
10. Cache/index tampering or rollback: verification fails against the authoritative checkpoint; rebuild from database, never promote the local generation.

### Scope and approval boundary

This direction resolves the storage-placement question at the architecture level. It does **not** establish that the existing Supabase project has a receipt schema, suitable constraints, required transactional RPC, RLS policies, or deployed server credentials. Those must be inspected and separately proposed before any implementation. No database was queried or changed for this decision; no SQL, migration, production adapter, deployment, or protected Recursive Earth root was touched.
