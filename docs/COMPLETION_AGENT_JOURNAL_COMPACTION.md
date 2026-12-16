# Completion-agent journal compaction and archival design (Agent 1)

Status: design-only. No compaction, event deletion, archive generation, journal migration, or production integration is implemented or authorized by this document.

## 1. Current journal constraints

The current development adapter stores one complete JSON snapshot containing:

- `format_version`;
- monotonically increasing `journal_revision`;
- `previous_snapshot_sha256`;
- all current task records;
- the complete idempotency index;
- the complete ordered event array;
- `snapshot_sha256` over the current snapshot body.

Each successful mutation appends one event and increments the journal revision. Validation currently requires journal revision to equal the number of retained events, and each task's revision to match its latest event. The next snapshot's `previous_snapshot_sha256` refers to the immediately preceding snapshot digest, but old snapshots are not retained by the current adapter, so this field alone is not a separately available historical chain or archive.

The adapter currently enforces a 32 MiB snapshot limit and a 100,000-event limit. It retains all events in the active snapshot and has no compaction, archive, archive index, or event-range retrieval API. When a limit is reached, writes fail rather than silently discard history. This is the correct fail-closed behavior until a verified archival protocol exists.

## 2. Goals and invariants

Compaction must reduce the active snapshot's size without losing the ability to prove:

1. Every accepted event in the retained history is present exactly once in either the active journal or a verified immutable archive segment.
2. Event order and per-task revision continuity are preserved.
3. Each task's current state is derivable from its creation event and subsequent accepted events, or is explicitly represented by a verifiable checkpoint/snapshot whose provenance is proven.
4. Idempotency keys for all tasks that can still be retried remain reserved and map to the same task identity and payload digest.
5. Owner approval references, audit-relevant decisions, failed attempts, lease/checkpoint history and terminal outcomes remain retrievable under the retention policy.
6. Archive corruption, missing segments, overlap, gaps, duplicate event IDs, or digest mismatch blocks compaction and future writes rather than causing history to be skipped.
7. A crash during compaction leaves either the old complete journal authoritative or a fully verified new generation authoritative; never a partial archive/live-journal pair.

Compaction is not deletion. It is a verified movement of event history from the active snapshot into immutable, addressable archive segments.

## 3. Archive segment format

Use a versioned, append-only archive segment with an immutable manifest. Each segment should contain:

- archive format/schema version and unique archive ID;
- journal identity (stable journal UUID, not merely a filesystem path);
- source journal format version;
- inclusive first and last journal revisions;
- inclusive event sequence range and event count;
- first and last event IDs, plus a digest of the canonical ordered event list;
- prior segment manifest digest and resulting segment manifest digest;
- source snapshot digest and source journal revision at the compaction cut;
- task IDs and task revision ranges represented in the segment, or a deterministic index to locate events by task;
- canonical serialization version, byte length and SHA-256 digest;
- creation timestamp and compaction operation ID;
- optional archive signature metadata, with key identity and verification policy.

A segment must be content-addressed by its digest or have an immutable ID-to-digest mapping. A mutable filename alone is not an identity. Store archive bytes and manifest separately so a manifest cannot be silently rewritten with a new digest. Keep mutable verification receipts separate from immutable segment metadata.

Do not claim a cryptographic event hash chain unless the implementation hashes each event with an explicit previous-event digest and validates the complete sequence. A digest over an ordered segment detects byte changes relative to a trusted manifest, but does not establish authenticity if both segment and manifest can be replaced. Archive authenticity requires a separate trusted signature or externally protected digest ledger.

## 4. Safe compaction protocol

Compaction must be a maintenance operation, not part of ordinary `commit()`, task claim, retry, or worker execution.

1. Acquire a reviewed exclusive maintenance fence that prevents all writers and prevents new writers from starting. The current development lock-file mechanism is not yet approved for multi-host or network filesystems.
2. Read and validate the complete current journal while fenced. Record the exact source revision, snapshot digest, task count, event count, idempotency index digest, and file digest.
3. Choose a complete event prefix ending at a task-consistent revision boundary. Do not split a task's lifecycle unless the archive protocol explicitly supports cross-segment reconstruction and proves contiguous per-task revisions.
4. Build the immutable archive segment and manifest in a separate staging location. Verify canonical serialization, digest, event IDs, global ordering, per-task revision continuity, event/task semantics, and idempotency coverage.
5. Reopen and verify the staged archive independently. Preserve a byte-identical copy of the pre-compaction journal and record its digest before attempting activation.
6. Construct the compacted active snapshot. It must retain all current task states and the complete idempotency index for all task IDs, including terminal tasks until a separately reviewed idempotency-retention policy permits expiry. It must include an archive index referencing every segment required to reconstruct the full history and a verified boundary digest linking the active snapshot to the archived prefix.
7. Validate the combined view (archive prefix + active suffix + current task map + idempotency index) as one logical journal. Require no gaps, overlaps, duplicate event IDs, revision discontinuities, orphan tasks, or unreferenced archive segments.
8. Activate the new archive and compacted snapshot through a generation-based protocol with a single authoritative activation record. Two independent file renames are not an atomic pair. A future implementation should stage a complete generation directory and atomically replace one active-generation pointer/record, with explicit fsync and recovery guarantees for each supported OS/filesystem.
9. Reopen the active generation from disk and independently validate the complete logical history before releasing the fence.
10. Append an external compaction receipt containing source and target digests, archive IDs, event ranges, revision ranges, operation ID, operator/Owner authorization reference, timestamps, verification outcome, and retained-evidence locations.
11. Only after successful reconciliation may ordinary writers resume. If any stage is uncertain, preserve all generations and keep writers fenced for Owner-reviewed recovery.

## 5. Idempotency and task-state retention

- The active idempotency index must continue to prevent duplicate task creation after old creation events move to an archive.
- A retry using an archived idempotency key must resolve to the original task and compare the original task type and payload digest. It must not create a new task because its creation event is no longer in the active file.
- If terminal task records are eventually expired, define a separate tombstone containing task ID, idempotency key digest or protected lookup value, task type, payload digest, terminal status, final revision, and archive proof. Tombstone retention must be at least as long as the idempotency replay-protection period.
- Never drop Owner approval references or task identity fields during compaction.
- Checkpoints may be retained in current task state while their historical checkpoint events are archived. Their digest and sequence must match the archived event history.
- A task must not be considered complete merely because an archive contains a success event; the active task state and event history must reconcile to the same terminal revision.

## 6. Retention and deletion

Define distinct retention classes for:

- active task state and idempotency reservations;
- event archive segments;
- Owner approval and audit evidence;
- backup-linked journal snapshots;
- compaction receipts and recovery evidence;
- failed or displaced generations.

Archive retention must account for backup references. A backup manifest that identifies an archive segment must remain restorable for as long as that backup is retained. No archive may be deleted while referenced by a retained backup, unresolved incident, pending restore, legal/Owner hold, or incomplete compaction receipt.

Deletion requires:
- a separately reviewed retention policy;
- an exact list of archive IDs, digests, revision/event ranges and dependent backups;
- a verified replacement/archive coverage proof;
- explicit Owner authorization when any task, audit, approval, or rollback evidence is affected;
- a durable deletion receipt outside the data being deleted.

Automatic size-based pruning is prohibited for evidence-bearing archives.

## 7. Backup/restore integration

A paired backup must identify the exact active journal generation plus all archive segments needed to reconstruct the backup's journal revision. It must record each segment's digest, range and manifest digest, plus the active snapshot digest and revision.

Restore must verify the entire archive chain and reconstruct the exact journal view before activation. It must apply the anti-replay/high-water rules in `COMPLETION_AGENT_BACKUP_COORDINATION.md`. A missing segment or a segment digest mismatch blocks restore; do not substitute a newer archive or infer missing events.

A compaction that occurs after a backup must not make that earlier backup un-restorable. Therefore either:
- retain the exact journal snapshot and archive references needed by every retained backup; or
- use immutable shared segments whose content digests remain stable across later compactions.

The selected policy must be tested under backup creation concurrent with compaction, restore concurrent with new segment creation, and archive retention expiry.

## 8. Required acceptance tests

1. Compaction of empty, small, near-limit, and multi-task journals.
2. Multi-segment histories with task lifecycles spanning segment boundaries.
3. Event ordering, per-task revision continuity, task-state reconstruction, and idempotency lookup after compaction.
4. Duplicate event IDs, gaps, overlapping ranges, missing segments, altered manifests, corrupted segment bytes, unsupported versions, and mismatched prior-segment digests all fail closed.
5. Crash/fault injection at archive open, partial write, file fsync, close, manifest write, archive rename, generation activation, directory fsync, active-pointer read-back, and receipt append.
6. Concurrent compaction attempts; exactly one generation activates.
7. Writer attempts during compaction; they remain fenced and cannot commit against stale revisions.
8. Backup references remain resolvable after subsequent compactions and retention operations.
9. Restore of any retained backup reconstructs the same task state, event ranges and idempotency index.
10. Archive tampering or missing external authenticity evidence blocks trusted restore.
11. Deletion attempts against referenced or held archives are rejected.
12. Process crash at every activation boundary deterministically selects one complete generation or fails closed without deleting evidence.
13. Linux, macOS and Windows qualification for file locks, directory durability, rename semantics, access control and crash recovery.
14. Independent review of archive authenticity, event completeness, idempotency retention and recovery behavior.

## 9. Current decision

- Current active snapshot remains the only authoritative journal.
- All current events remain in that snapshot.
- Existing 32 MiB and 100,000-event bounds remain enforced.
- No compaction, archive, pruning, migration, or event deletion is implemented.
- When limits are reached, fail closed and preserve the journal until a separately reviewed archive implementation is tested and approved.
