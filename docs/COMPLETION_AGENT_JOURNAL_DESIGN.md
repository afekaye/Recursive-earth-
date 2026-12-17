# Completion-agent journal design gate (Agent 1)

Status: design, development adapter, and test evidence. The adapter and its injected failure tests are development/test-only; this document does not authorize production integration, start a worker, or change existing runtime persistence.

## Decision

Use a dedicated, single-authority task/event journal file, separate from the Recursive Earth monolithic state file. Each committed journal revision contains task records, an idempotency index, and append-only task events in one checksummed snapshot. A task mutation and its corresponding event are represented by one replacement of one authoritative file.

Do not store completion-agent arrays in RecursiveEarthState, and do not call the existing persistToDisk method as if its primary and .last-good writes were one transaction.

## Why this is a separate persistence boundary

The current persistToDisk implementation serializes ecosystem state, atomically replaces the primary state file, and then separately replaces the .last-good file. A failure during the second replacement can occur after the primary has already changed. The method records the error but does not universally restore the prior primary bytes.

The existing atomicWriteFile helper:
- creates a same-directory temporary file with restrictive mode;
- writes and fsyncs the temporary file;
- closes it and renames it over the target;
- attempts a directory fsync, but deliberately treats directory-fsync errors as unsupported/best-effort.

It provides a useful per-path replacement primitive, but it does not provide cross-process mutual exclusion, compare-and-swap, idempotency uniqueness, task/event atomicity across separate files, or a strict proof of directory-entry durability on every filesystem.

## Proposed journal envelope

The implementation proposal is one JSON envelope:
- format_version: explicit schema version;
- journal_revision: monotonically increasing integer;
- previous_snapshot_sha256: digest of the preceding committed envelope (null only at genesis);
- tasks: task records keyed by immutable task ID;
- idempotency_index: unique idempotency key to task ID mapping;
- events: append-only task lifecycle events;
- snapshot_sha256: digest over a canonical serialization of all preceding envelope fields.

The canonical serialization algorithm must be specified and tested (stable object-key ordering, UTF-8, no non-finite numbers). A malformed digest, duplicate idempotency key, broken task/event revision relationship, or unsupported format version must fail closed. Do not silently reset, truncate, or seed a replacement journal.

## Commit protocol requirements

1. Acquire an exclusive journal lock using an OS primitive with documented cross-process semantics. A lock-file created with exclusive-create may be used only if all supported hosts/filesystems provide the required semantics.
2. If a lock already exists, return a bounded busy result. Never automatically reclaim a lock based only on age or PID; PID reuse, host changes, and clock skew make that unsafe. An abandoned lock requires a separately authenticated Owner recovery procedure with evidence.
3. Read and validate the complete current envelope while holding the lock.
4. For creation, enforce idempotency-key uniqueness inside the same critical section. A duplicate key returns the existing task and does not append another creation event.
5. For mutation, compare the supplied expected task revision with the stored revision. A mismatch returns conflict without changing task or events.
6. Build the next envelope in memory, increment the journal revision once, update the task, and append exactly one corresponding event.
7. Write a unique same-directory temporary file with restrictive permissions; handle partial writes; fsync the file; close it; atomically rename it over the journal; then fsync the containing directory. Unlike the existing best-effort helper, the journal implementation must surface directory-fsync failure as an uncertain commit outcome and reconcile by reopening and validating the authoritative path while still holding the lock.
8. Do not report created, committed, claimed, checkpointed, or succeeded until post-rename reconciliation proves the expected revision and digest are present.
9. Release the lock in a finally path. If lock cleanup fails, fail closed and surface an operator-visible error; do not pretend the journal is writable.

## Crash and uncertain-outcome semantics

- Crash before rename: old journal remains authoritative; orphan temporary files are ignored and cleaned only under a bounded, safe cleanup policy.
- Crash after rename: new journal is authoritative if it validates; retrying the same idempotency key must return the existing task.
- File fsync failure: do not rename; return an error and preserve the old journal.
- Rename failure: preserve/reopen old journal; return an error.
- Directory fsync failure after rename: outcome is uncertain until the authoritative path is reopened and validated. If validation succeeds in the running process, return an explicit durability-qualified result; do not claim power-loss durability beyond the host filesystem guarantee.
- Corrupt or ambiguous journal: fail closed, preserve bytes, and require Owner-reviewed recovery. Never fall back to an empty journal.
- A process that dies while holding the lock may leave a stale lock. Automatic stale-lock reclamation is intentionally excluded from the first implementation.

## Backup and restore boundary

The completion journal is independent from the monolithic state file, but it still needs a coordinated backup policy before production use. The implementation must define:
- whether journal snapshots are included in encrypted exports and local backup manifests;
- how a backup records the journal revision and digest;
- restore ordering and consistency checks between the ecosystem backup and journal;
- how a restore avoids replaying work already completed after the backup;
- how rollback handles journal corruption without overwriting evidence.

Until those rules and tests exist, the journal is development-only and must not be included in production restore or backup flows.

## Required implementation and acceptance tests

- Cross-process exclusive lock contention; two concurrent claimers; lock release on normal and exceptional paths.
- Duplicate idempotency submissions from concurrent processes; exactly one task and one creation event.
- Compare-and-swap races; exactly one mutation wins for a given expected revision.
- Event/task atomicity: no visible state where task revision advances without its matching event, or vice versa.
- Fault injection at open, partial write, file fsync, close, rename, directory open/fsync, read-back, and lock cleanup.
- Process termination before and after rename, then restart/reopen validation.
- Corrupt/truncated/unknown-version snapshots; preserve evidence and fail closed.
- Checkpoint preservation across retry/restart and lease expiry.
- Bounded snapshot/event growth and explicit compaction policy that preserves auditability.
- Supported OS/filesystem matrix and documented durability guarantees.

## Owner and operational gates

This design does not grant the worker Owner authority. Owner approval remains a separately authenticated operation with an append-only audit event committed atomically with the approval reference. Worker-supplied approval is forbidden.

No production state, Supabase schema, deployment, permission, protected root, re_descendants, or RECOIN financial operation may be changed by the journal implementation without corresponding explicit Owner authorization. No continuously running worker may be advertised until a real process, heartbeat, health signal, and durable recovery behavior have been independently verified.

## Current status

- Design decision: documented.
- Development runtime journal: implemented in `server/completionAgentJournal.ts`; production integration remains unimplemented.
- Local-filesystem cross-process exclusive-create lock: implemented and tested for identical concurrent creation; multi-host/network-filesystem support is not established.
- Injected filesystem failure tests: implemented for temp-file open, partial write, snapshot fsync, rename, and directory fsync uncertain-commit handling.
- Backup/restore integration: not implemented.
- Production readiness: not established.


## Development adapter implementation status (Agent 1)

A file-backed development adapter now exists in `server/completionAgentJournal.ts`, with regression tests in `tests/completionAgentJournal.test.ts`. It uses a single checksummed JSON snapshot, a same-directory temporary file and rename, a separate exclusive-create lock file, task/event revision consistency checks, idempotency checks, and post-rename read-back.

Important limitations:
- The lock relies on exclusive file creation semantics of the host filesystem. It is not approved for network filesystems or unverified multi-host mounts.
- A stale lock is never reclaimed automatically. An interrupted process may require Owner-reviewed manual recovery after confirming no writer remains.
- Directory-fsync failure is surfaced as an uncertain commit even when read-back succeeds; retrying the same idempotency key is the reconciliation path.
- The adapter is not connected to the existing backup/export/restore system, authenticated Owner endpoints, production routes, or a running worker.
- The journal has bounded file/event limits but no compaction or archive implementation yet.
- Owner approval fields are immutable through the worker-facing generic commit operation. A separate authenticated Owner operation is still required.

The adapter is development/test infrastructure only until the supported filesystem matrix, crash/fault-injection coverage, backup/restore coordination, and independent review are complete.


## Verification update — cross-process serialization

The current test suite now launches two independent Node processes against the same journal path. Both wait on a shared start gate and submit the same task and idempotency key. Busy-lock responses are retried within a bounded test window. Acceptance requires exactly one `created`, one `duplicate`, one stored task, one creation event, and journal revision 1.

This verifies the tested local-filesystem process race for identical task creation. It does not establish behavior on network filesystems, multiple hosts, power-loss durability, or production deployment. Competing different-task claims, filesystem fault injection, and termination/restart testing remain open.


## Filesystem fault-injection update — Agent 1

The development adapter accepts an injectable filesystem-operation object (defaulting to Node's `fs`). This seam is limited to the adapter instance and permits deterministic failure tests without monkey-patching the process-global filesystem module.

Tests now inject:
- temporary snapshot open failure;
- partial snapshot write followed by I/O failure;
- snapshot file-fsync failure;
- atomic rename failure;
- containing-directory fsync failure after rename.

For pre-rename failures, tests require the previously committed journal bytes to remain unchanged, the lock to be released, and temporary files to be cleaned. For directory-fsync failure after rename, the test requires an explicit `COMMIT_UNCERTAIN` result and verifies that reopening finds the newly renamed, checksummed revision. These tests establish application-level behavior under the injected errors; they do not simulate power loss, storage-controller caches, kernel crashes, or all filesystem implementations.


## Crash/restart test evidence — 2026-12-16

Two independent child-process termination tests now exercise the commit boundary:
- Termination after the temporary snapshot file has been written and fsynced, but before rename: a fresh adapter instance reads the previous committed task/event revision; the uncommitted temporary file and abandoned lock remain as evidence.
- Termination immediately after the atomic rename: a fresh adapter instance reads the new task/event revision with a valid checksum; the temporary path is absent and the abandoned lock remains.

Exact-head GitHub Actions verification for `702b05c8805ed861fb016a0e989bb3772ba452aa`:
- Workflow `49888924762`: all four jobs succeeded.
- Workflow `49888924777`: typecheck, focused server/registry validation, hardening regression tests, and production build succeeded.
- Full test output: 115 tests, 113 passed, 0 failed, 2 skipped.

This evidence covers these two process-termination points on the CI host filesystem only. It does not establish power-loss durability, kernel-crash recovery, network-filesystem safety, or cleanup/reclamation of abandoned locks and orphan temporary files. Stale locks remain intentionally unreclaimed; Owner-reviewed recovery is still required. Additional failure injection for lock cleanup and read-back remains open.


## Read-back and lock-release failure evidence — 2026-12-16

The post-rename reconciliation path now converts read-back I/O/validation failures into an explicit `COMMIT_UNCERTAIN` result. The commit may already exist; callers must reopen and reconcile rather than assume rollback.

Two injected tests passed:
- Post-rename read-back I/O failure returns `COMMIT_UNCERTAIN`, releases the lock when cleanup is available, and a clean adapter instance confirms the renamed revision is readable.
- Lock unlink failure returns `LOCK_RELEASE_FAILED` after the snapshot commit; the lock remains in place and the committed snapshot remains readable. The adapter does not silently remove or reclaim the lock.

Exact-head verification for `0fcf74fef4933b17bd6034d398af79ef5ebf1bb9`:
- Workflow `49889324452`: all four jobs succeeded.
- Workflow `49889324290`: typecheck/build workflow succeeded.
- Test output: 117 tests, 115 passed, 0 failed, 2 skipped.

These injected cases validate application-level error reporting and readable snapshot outcomes on the CI filesystem. They do not establish hardware/power-loss behavior or a safe automated lock-recovery procedure.


## Competing-claim and revision-race verification — 2026-12-16

Two new independent-process tests exercise concurrent mutations against the same local journal:
- Same task, same expected revision: two workers construct competing lease claims from revision 0. Exactly one commit succeeds and the other receives a compare-and-swap conflict. The final journal contains one task revision increment and exactly one matching `leased` event.
- Different tasks, same journal: two workers concurrently claim distinct queued tasks. Both commits succeed; both task revisions and both corresponding events are present, with no lost update.

Exact tested code head: `0d8d688c19e712bf3ff62c1d33f87008ad71c501`.
- Workflow `49890187098`: all four jobs succeeded (persistence/authorization tests, production build, server/test TypeScript validation, canonical application/server TypeScript validation).
- Test output: 119 tests, 117 passed, 0 failed, 2 skipped.
- Workflow `49890186790`: typecheck, focused server/registry validation, hardening regression tests, and production build completed successfully; final job cleanup was still running at time of evidence capture.

These tests validate the adapter's local-filesystem lock/CAS behavior for the exercised independent-process races. They do not establish network-filesystem or multi-host locking guarantees, power-loss durability, production integration, or safe stale-lock reclamation. Backup/restore coordination, compaction, authenticated Owner operations, and independent review remain open.


## Orphan temporary-file inspection — Agent 1

The development adapter now exposes `inspectOrphanTempFiles()` as a read-only discovery operation. It:
- requires a minimum age of at least one hour (default 24 hours);
- scans at most 4,096 directory entries and reports at most 100 candidates;
- matches only the adapter's exact `<journal-basename>.tmp.<decimal-pid>.<24-hex-token>` filename shape;
- uses `lstat` and reports regular files only, excluding symlinks;
- suppresses all candidate reporting while the journal lock path exists;
- returns path, size, modification time, and observed age without reading candidate contents.

This is deliberately **inspection, not cleanup**. A missing lock does not prove that no writer is about to start, and an old PID/token-shaped file is not proof that it is safe to delete. The result is advisory and must be revalidated under an Owner-reviewed procedure before any future deletion. No temp file, lock, snapshot, or historical evidence is removed by this method.

The regression test verifies exact-name matching, age filtering, evidence preservation, and lock-based suppression. Full CI on the exact current PR head is required before treating this change as validated.

Implementation note: an intermediate branch revision contained a malformed source edit and failed CI. That revision is superseded by the clean rebuild of `server/completionAgentJournal.ts` at commit `4011b8ea8236687b097cc24ef3bc60dd80b08e59`. The earlier failed results are not accepted as verification of the corrected implementation; rerun the full workflows against the current PR head before treating this feature as validated.
## Owner-reviewed stale-lock recovery protocol — design only

**Status: not implemented; no lock has been reclaimed.** The existing adapter deliberately treats any existing lock as busy. A lock's age, PID, or the absence of a process with that PID is not sufficient evidence that it is stale: PIDs can be reused, process namespaces differ, hosts can be remote, and a writer may be starting or paused.

### Current evidence limitation

The current lock record contains a random ownership token, process ID, and creation timestamp. It does not contain a verified host identity, boot identity, process start identity, or fencing generation. Consequently, the record alone cannot establish whether the writer is still alive or whether a PID refers to the original process. No automated stale determination or lock reclamation is safe with this record and the currently supported assumptions.

### Mandatory gates before any recovery action

1. **Stop and fence writers.** The Owner/operator must place the journal's owning service into a documented maintenance state, stop every process that could write this journal, and prevent new workers from starting. A simple “PID not found” check is not a fence.
2. **Establish scope.** Confirm the exact canonical journal path, local host, filesystem/mount identity, and that no second host, container, namespace, scheduled job, or manually launched process can access it. If this cannot be established, stop; preserve the lock and escalate.
3. **Capture evidence before intervention.** Preserve byte-for-byte copies of the lock, authoritative snapshot, and all matching temporary files in a separate restricted evidence location. Record SHA-256 digests, sizes, timestamps, filesystem identity, operator, UTC capture time, and the observed service/process state. Do not edit or rename the originals during evidence capture.
4. **Validate the authoritative snapshot.** Open it read-only through the normal checksum/schema validator. Record its journal revision, snapshot digest, and task/event consistency. If validation fails or the snapshot is missing/ambiguous, do not recover the lock or seed a new journal; retain all evidence for Owner-directed recovery.
5. **Resolve ownership.** Compare the lock token with the captured evidence and the service's process records/logs. Because the present lock format lacks host/boot/process-start identity, these records can support a human investigation but cannot independently prove staleness. If any writer might still hold the lock, stop.
6. **Require explicit Owner authorization.** Authorization must identify the exact journal path, exact lock digest/token fingerprint, proposed action, evidence bundle digest, operator, and a one-time approval reference. Approval must be recorded outside the worker-controlled journal before any lock operation. No worker, retry loop, health check, or generic journal mutation may authorize recovery.
7. **Perform a separately reviewed recovery.** Recovery must be a dedicated maintenance operation, not a side effect of acquireLock(), inspectOrphanTempFiles(), task retry, or journal open. It must re-check the maintenance fence and exact lock bytes immediately before acting, preserve the original lock as evidence, and use a non-overwriting quarantine destination. If the re-check differs, abort without mutation.
8. **Reopen and reconcile.** After an authorized recovery, reopen the unchanged authoritative snapshot, validate checksum/revision/events, record the recovery outcome and evidence digests, then release maintenance only after a fresh writer can acquire a new lock and complete a harmless, isolated qualification test. Any ambiguity leaves the system fenced.

### Design requirements for a future implementation

- Prefer a supported OS-level lock/fencing primitive with documented semantics over PID/age heuristics. If file locks remain necessary, qualify each OS/filesystem combination and test process crash, host restart, lock release, and simultaneous recovery.
- Extend future lock metadata with a random token plus host identity, boot identity, process start identity, creation time, format version, and a monotonic fencing generation. Metadata is diagnostic, not a substitute for an OS-enforced fence.
- Recovery must be opt-in, Owner-authenticated, one-shot, auditable, path-confined, race-resistant, and fail-closed. No age-based automatic deletion or stale-lock takeover.
- The recovery event/evidence record must be append-only and must not be written only into the potentially locked journal being recovered.
- A failed or interrupted recovery must preserve both original and quarantined evidence and leave writers fenced.
- No network/multi-host filesystem support is implied. Until a concrete platform matrix and independent recovery tests exist, this adapter remains local-development/test-only.

### Acceptance tests required before implementation approval

- Active writer, paused writer, PID reuse, wrong-host record, changed boot identity, inaccessible process namespace, and maintenance-fence loss all refuse recovery.
- Two simultaneous recovery operators: at most one can proceed; the other receives a conflict without altering evidence.
- Lock bytes change between review and execution: recovery aborts.
- Evidence capture failure, digest mismatch, snapshot corruption, quarantine collision, rename/fsync failure, and process termination at each recovery boundary all fail closed and preserve original bytes.
- Successful recovery requires explicit Owner approval bound to the exact evidence digest and exact lock identity; approval cannot be replayed for another path or lock.
- Post-recovery snapshot validation and fresh-writer qualification pass before the maintenance fence can be lifted.

**Current decision:** retain the existing no-auto-reclaim behavior. Do not add stale-lock deletion, takeover, or recovery code until the lock identity/fencing design, platform qualification, authenticated Owner authorization, and failure-injection tests are independently reviewed.

## Source-review addendum — combined recovery outcomes

Reviewed directly against server/completionAgentJournal.ts at the same PR head. These are code-path observations requiring regression coverage; they are not claims of a reproduced production failure.

1. **A commit-uncertain result does not retain the writer lock.** The write path can throw COMMIT_UNCERTAIN after rename when post-rename read-back fails, or after a readable read-back when directory fsync fails. The surrounding transact() then attempts normal lock release. A subsequent transaction may acquire the lock and proceed without a separately recorded reconciliation decision for the prior uncertain commit. Before enabling any worker or production adapter, add a durable uncertain-generation marker or equivalent recovery fence, and require a fresh exact snapshot/receipt reconciliation before another mutation.
2. **A simultaneous operation failure and lock-release failure is not represented as two outcomes.** transact() preserves operationError when releaseLock() also throws. This keeps the primary failure visible, but can suppress the distinct LOCK_RELEASE_FAILED condition even though the lock may remain on disk. The caller then lacks a structured indication that both commit state and lock state require recovery. Preserve both errors in a typed aggregate/compound result, or attach the release failure as a separately machine-readable secondary outcome without replacing the primary failure.
3. **The snapshot's previous_snapshot_sha256 is a predecessor reference, not a currently verifiable retained chain.** The adapter stores only the latest snapshot. validateEnvelope() checks the field's shape and null/non-null relationship, but cannot independently retrieve or verify the referenced predecessor. This is not a tamper-evident historical chain. The compaction/archive protocol must introduce independently retained, authenticated generation manifests rather than treating this pointer as proof of historical continuity.

### Required additional recovery tests

- JR-REC-01: inject post-rename read-back failure; assert COMMIT_UNCERTAIN, preserve the exact on-disk bytes, then assert a subsequent mutation is blocked until explicit reconciliation succeeds.
- JR-REC-02: inject directory-fsync failure after successful read-back; assert the new generation is readable but marked uncertain, and no later writer commits until a recovery receipt resolves the uncertainty.
- JR-REC-03: inject a primary operation failure and a lock-unlink failure in the same transaction; assert both the primary outcome and LOCK_RELEASE_FAILED are observable, and the retained lock prevents another writer.
- JR-REC-04: construct a snapshot whose previous_snapshot_sha256 is a syntactically valid but unavailable digest; document that current format can only validate shape, and require a future retained-generation verifier to reject an unresolved predecessor before claiming chain continuity.
- JR-REC-05: crash/restart at each uncertainty boundary; distinguish readable visibility from confirmed directory durability and never infer commit solely from successful JSON parsing.

These tests are not yet implemented or run. The current adapter remains development/test-only. No production worker, route, store, database, or deployment changes are authorized by this addendum.


## Implemented development-adapter recovery correction — 2026-12-16

The file-backed development adapter now retains its exclusive lock when a post-rename operation returns `COMMIT_UNCERTAIN`. This prevents a subsequent transaction from proceeding on a generation whose read-back or directory-entry durability was not established. The retained lock is an intentional fail-closed fence; it is not automatically reclaimed. Recovery remains Owner-reviewed and is not implemented by this adapter.

When an ordinary transaction error and lock-release error occur together, the adapter now returns the typed `TRANSACTION_AND_LOCK_RELEASE_FAILED` outcome and preserves both underlying errors in `failureDetails`. This prevents a secondary lock-release failure from being hidden by the primary operation error.

Regression tests were added for both behaviors. The prior read-back failure test now asserts that the new generation may be readable while the lock remains and later writers receive `BUSY`. A separate injected test asserts both errors remain inspectable. These tests are authored but have not yet been confirmed by exact-head CI. This change does not add an Owner recovery endpoint, stale-lock reclamation, a worker, or production integration.
