# Native archive quarantine journal — test-only implementation record

Status: **test-only journal/state-machine prototype; not wired into Recursive Earth runtime**.
Scope: PR #199 / Issue #200 synthetic native archive work.
Cleanup remains disabled.

## Record format and publication protocol

The test helper is tests/helpers/nativeArchiveQuarantineJournal.cjs. It uses the existing native directory/file capabilities for every archive, quarantine and journal filesystem operation; it does not use path-based filesystem calls for archive content. Node's built-in SHA-256 implementation supplies record and object digests.

Each journal event is a separate immutable record file, ordered by a fixed-width sequence name (qj-000000000001.rec). A record contains:
- version and monotonically increasing sequence;
- event type (INTENT or MOVED);
- transaction ID and manifest generation;
- source and quarantine basenames;
- expected object SHA-256;
- previous-record hash and this-record hash.

The hash chain detects modification, reordering, gaps, duplicate sequence names, malformed JSON and noncanonical record shapes. The journal does not rewrite or truncate prior records. Record publication is staged in the private journal directory: exclusive stage create, complete write, file fsync, close, no-replace rename to the sequence name, then journal-directory fsync. An incomplete stage is retained and forces an incomplete_staging read-only state; the implementation never cleans it automatically.

## State machine

1. Readiness/replay first fsyncs the journal directory, lists records, validates strict sequence and hash chain, and refuses unexpected entries or staged records.
2. INTENT is durably published before moving any candidate.
3. The source is moved to the quarantine directory using descriptor-relative cross-directory renameat2(RENAME_NOREPLACE).
4. Both source and quarantine directories are fsynced.
5. MOVED is published as a second hash-chained record and the journal directory is fsynced.

Replay outcomes:
- no records: empty;
- incomplete staged journal file: incomplete_staging;
- valid INTENT, matching source present and quarantine absent: intent_source_present (no mutation);
- valid INTENT, source absent and matching quarantine object present: moved_uncommitted;
- valid INTENT + MOVED, matching quarantine object present and source absent: moved;
- both names present, neither name present, digest mismatch, malformed sequence, unexpected journal entry or invalid hash/state transition: fail-closed collision/corruption state.

On restart, recover() may only finish the missing directory durability barriers and append the MOVED receipt when the already-moved quarantine object matches the exact recorded digest and the source name is absent. It does not delete, overwrite, adopt, or rename any archive candidate. An incomplete journal stage blocks this recovery rather than being removed.

## Crash and failure-injection coverage

tests/native/native_archive_quarantine_journal_test.cjs starts a separate helper process for each injected crash point. The process exits abruptly after:
- INTENT stage creation, record write, record file sync, close, final-name publication, and journal-directory sync;
- quarantine rename, source-directory sync, and quarantine-directory sync;
- MOVED stage creation, record write, record file sync, close, final-name publication, and journal-directory sync.

Restart replay asserts the expected state at every point, verifies the original bytes remain either at the source or in quarantine, and asserts cleanupEnabled === false. It verifies safe completion of the moved-but-uncommitted state. Additional injected errors before journal/source/quarantine directory sync verify fail-closed replay and restart recovery. Collision and tampered-record checks verify both objects remain unchanged and a broken hash chain cannot authorize an operation.

These are process-termination tests on the CI filesystem, not power-loss or block-device write-cache simulations. The directory-sync error hooks fail before the corresponding native sync call; native syscall EIO behavior is separately exercised by the descriptor fault harness. A real power-loss qualification needs a disposable VM/filesystem fault environment and must not use any existing project archive.

## Explicit limitations and blocked gates

- This is a synthetic test helper, not the production archive service or its journal implementation.
- The test caller supplies manifestGeneration; this helper does not independently load and verify the authoritative archive manifest or prove the candidate is unreferenced.
- The systemd DynamicUser service, IPC protocol, peer-credential authorization, service readiness integration, writer/reader fencing, service restart policy and cgroup/process identity inspection are not implemented.
- The current test journal covers the quarantine intent/move lifecycle only. Durable restore-intent/restore-completion records, journal compaction, bounded journal growth, upgrade compatibility and operational Owner-review tooling remain future work.
- A process exit does not establish power-loss durability. Filesystem and mount-specific guarantees remain to be qualified.
- A different-UID fixture does not prove deployment identity exclusivity and does not protect against host root, kernel compromise or malicious code running as the service UID.
- No general cleanup, archive-root garbage collection, automatic stage deletion, production caller migration, live backup mutation, database change, merge or deployment is enabled.

Until the actual isolated service runtime, manifest-bound authorization, durable journal replay and target-filesystem crash/power-loss qualification are independently reviewed and Owner-approved, the production-safe behavior remains read-only inventory and retention of every orphan candidate.
