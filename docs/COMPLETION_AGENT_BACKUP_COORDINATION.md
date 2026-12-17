# Completion-agent backup, export, and restore coordination (Agent 1)

Status: design-only acceptance gate. This document does not change backup code, journal code, production state, export formats, restore behavior, routes, permissions, or deployment. The completion journal remains development/test-only.

## 1. Source review: current behavior and integration constraints

Reviewed against main `334de7caccfa906218dd23c9cd58f4ea2849d126`:

- `server/backupManager.ts` local backup creation serializes the supplied state, writes a gzip archive, then writes a separate JSON manifest. The manifest records state and archive SHA-256 digests, byte counts, trigger/actor/reason, and record counts. These are integrity checks, not a signature or proof of origin.
- Local backup manifest verification reads the manifest and archive, checks archive and decompressed-state digests, parses and validates the state, checks a temporary-directory reconstruction, and compares selected record counts. Successful verification updates `last_verified_at` and `last_verification` in the manifest; therefore the current manifest file is not wholly immutable.
- Local backup retention currently prunes older archive/manifest pairs after the manual/pre-operation limits are exceeded. A journal-linked evidence retention policy must not silently inherit this deletion behavior.
- Encrypted export serializes and sanitizes the in-memory ecosystem state, gzip-compresses it, and encrypts it with AES-256-GCM. Its AAD binds format, schema version, backup ID, creation time, plaintext digest, compressed digest, and record counts. The bundle contains ciphertext digest, crypto parameters, and ciphertext. It has no completion-journal revision, digest, event high-water mark, or monotonic anti-replay sequence.
- Encrypted import decrypts and validates into isolated staging. The Owner preview is held in an in-memory map with a 15-minute expiry and a payload digest. Restore confirmation checks the Owner role, stage, optional expected backup ID, and confirmation phrase; it creates a pre-restore backup, merges audit history, writes the primary state, verifies it, promotes it to `.last-good`, then commits in-memory state. On failure it attempts byte-preserving rollback of primary and last-good files and records a failure audit.
- The existing restore is a four-phase state-file protocol. It does not include the completion journal, and no journal/backup atomicity or journal rollback behavior exists.
- The completion journal is a separate checksummed snapshot with task records, idempotency index and append-only lifecycle events. Its current development adapter is not connected to the backup manager or production restore path.

Important consequence: a checksum proves that bytes match a recorded digest; it does not prove who created the manifest, that the manifest is the newest one, or that a valid older backup is safe to replay. AES-GCM authenticates the encrypted bundle's currently AAD-bound fields, but the existing AAD does not bind a journal snapshot or establish monotonic freshness.

## Source-review addendum — concrete implementation gaps

The following details were checked directly against main `334de7caccfa906218dd23c9cd58f4ea2849d126` in `server/backupManager.ts` and `server/store.ts`. They refine the design gates above; they do not authorize changes to either production path.

1. **Local backup publication is two independent file commits.** `createBackupBundle()` writes the gzip archive first and the JSON manifest second using separate `atomicWriteFile()` calls. There is no paired-generation pointer or transaction that makes the two names visible as one unit. A crash between the writes can leave an unreferenced archive. The helper attempts a directory fsync but deliberately swallows unsupported/failing directory-fsync errors, so it cannot be treated as a strict durable-commit primitive on every platform.
2. **Backup creation and verification are whole-buffer operations.** Local creation materializes `JSON.stringify(state)`, a full raw buffer, and a full `gzipSync` result. Local verification uses `readFileSync` for the archive and `gunzipSync` for the full decompressed state. The local path shown here has no explicit raw/archive/decompressed byte ceiling comparable to the encrypted-import input and ciphertext limits. Resource-bounded streaming and decompression ceilings are therefore required before this path can serve as the journal's coordinated evidence store.
3. **Local verification changes the manifest.** The verification path records `last_verified_at` and `last_verification` in the same manifest file. The manifest is consequently not immutable. A future paired format must separate immutable identity/content fields from append-only or separately replaceable verification receipts.
4. **Retention can remove evidence without reference awareness.** `pruneBackups()` removes older archive/manifest pairs by count (50 manual and 80 pre-operation) and suppresses deletion errors. It does not consult restore incidents, journal archive references, legal/Owner holds, or paired-backup dependencies. This policy must not govern journal-linked or unresolved recovery evidence.
5. **The existing encrypted bundle authenticates only its current state fields.** The current AAD binds format/schema, backup ID, creation time, plaintext/compressed digests and record counts. It has no journal generation, journal revision/digest, event high-water mark, or paired-capture identifier. A new version is required; v1 semantics must remain unchanged.
6. **Restore protects exact current state-file bytes, but not a paired state+journal generation.** `confirmEncryptedBackupRestore()` snapshots the primary and `.last-good` file contents and hashes before its four-phase state restore, and attempts byte-for-byte rollback. It has no journal capture, writer fence, protected anti-replay high-water check, or atomic pair activation. Two independent file replacements cannot safely be presented as a coordinated state+journal restore.
7. **The pre-restore backup is sourced from in-memory state.** The restore method separately captures the existing primary/`.last-good` bytes, but calls `createPreOperationBackup()`, which serializes `this.state`. A future paired recovery protocol must explicitly reconcile the in-memory state digest with the captured on-disk state digest and must preserve the original bytes as evidence; it must not assume the pre-operation JSON backup is byte-identical to the file that was on disk.
8. **Failure rollback status needs a durable, externally visible receipt.** The current restore catch path records rollback failure in `lastPersistError` and blocks persistence when rollback cannot be verified, but its returned error is the original restore error. A future coordinated restore must separately expose and durably record whether rollback was verified, uncertain, or failed, without allowing an uncertain pair to resume writers.

These are source-level qualification findings, not claims that the corresponding failures have been reproduced in a running production installation. The safe boundary remains: no modification to current backup/restore code, no journal integration, and no restore or migration.

## 2. Required consistency model

A future coordinated backup is a **paired snapshot**, not two independent best-effort copies:

1. Establish a single capture boundary for the ecosystem state and completion journal.
2. Fence all journal writers for the capture interval using a reviewed cross-process lock/fencing mechanism. The current lock-file implementation is local-filesystem development infrastructure and is not approved as a multi-host fence.
3. Capture the ecosystem state bytes and journal envelope from that same boundary. Record their exact byte digests and lengths before compression/encryption.
4. Validate the journal envelope read-only: supported format, snapshot checksum, revision/event-count consistency, task-to-event revision consistency, idempotency-index consistency, and event ordering.
5. Record the journal revision and digest in the backup manifest. Also record an event-stream digest computed over a specified canonical serialization; do not imply a hash chain exists unless one is implemented and verified.
6. Release the capture fence only after both snapshots and their metadata are safely staged. A failure before the paired manifest is committed leaves an incomplete candidate, never a valid backup.
7. Reconcile the staged artifacts by reopening and validating the exact paths and digests. Report a paired backup as complete only after both payloads and the manifest validate.

If a future implementation cannot obtain a single capture boundary across both sources, it must label the artifacts as an inconsistent/non-coordinated export and refuse to use them for automatic coordinated restore.

## 3. Proposed immutable paired manifest

Introduce a versioned paired-backup envelope. Do not silently add optional semantics to legacy backup versions.

Required immutable core fields:

- `manifest_format` and `manifest_schema_version`;
- `backup_id`, creation timestamp, application release/build identifier, source repository commit, and state schema version;
- ecosystem state payload format, byte length, and SHA-256 digest;
- completion journal format version, journal revision, exact snapshot byte length and SHA-256 digest, event count, and canonical event-stream digest;
- capture protocol/version and consistency-boundary identifier;
- encryption metadata and AAD version for encrypted exports;
- an explicit declaration of whether the journal is present, absent, or intentionally excluded.

The immutable core must be stored separately from mutable verification reports, restore attempts, and operational annotations. Verification must write a separate append-only receipt/sidecar; it must not rewrite the immutable manifest core.

The manifest itself needs an authenticity mechanism before it can be trusted against malicious replacement. A plain SHA-256 field or a self-reported digest is not a signature. Any signing key must be Owner-controlled, kept outside the backup payload, excluded from exports, rotatable, recoverable, and verified before restore. If no trusted signature is available, report integrity-only verification and require an explicit Owner-reviewed trust decision; do not claim authenticity.

For encrypted export, bind all immutable core fields—including journal revision/digest and capture identifier—into the authenticated additional data. Any change to the journal metadata must invalidate the GCM authentication tag. Do not change the existing v1 AAD interpretation in place; define a new explicit format/schema/AAD version and retain a tested legacy-v1 read path.

## 4. Replay prevention and rollback policy

A valid old backup is not necessarily a safe restore. Restore must compare the candidate against a separately protected current high-water record, not merely against timestamps supplied by the backup.

The protected restore ledger should record, at minimum:

- accepted restore generation (monotonically increasing);
- accepted backup ID and immutable manifest digest;
- source state digest;
- journal revision and snapshot digest;
- highest accepted journal event sequence/revision;
- restore operation ID, Owner approval reference, and completion outcome.

The high-water record must be stored outside the replaceable state and journal payloads, with access controls and backup/recovery of its own. A record stored only inside the state being restored can be rolled back with that state and cannot prevent replay.

Default policy:
- reject a candidate whose restore generation or journal high-water mark is older than the protected current record;
- reject the same backup/manifest digest for a second restore unless a distinct, explicit Owner-authorized recovery mode is designed and audited;
- reject a journal whose revision is lower than the protected accepted revision;
- reject equal revision with a different digest;
- reject an equal digest/revision paired with a different state digest or capture ID;
- reject missing journal metadata when the live installation already has a journal, unless the Owner chooses a separately reviewed recovery path that preserves the current journal evidence;
- never merge two journals by guessing event order or task ownership.

A deliberate rollback may be necessary after corruption or a failed upgrade. It must be a separate, one-time Owner-approved operation bound to the exact candidate manifest digest, current high-water record digest, target journal revision/digest, reason, and evidence bundle. It must preserve the displaced current state and journal byte-for-byte and append an external rollback receipt before any replacement. It must not lower or erase the protected high-water record; instead it records a new restore generation and the explicitly approved rollback target. If the high-water service/record is unavailable or ambiguous, fail closed.

## 5. Restore protocol requirements

A future coordinated restore should use an explicit prepare/commit protocol:

**Prepare (read-only with respect to live state):**
1. Authenticate the real Owner session server-side; a caller-supplied object with `role: owner` is not sufficient authority.
2. Decrypt and validate the complete paired bundle in isolated staging.
3. Verify manifest authenticity (or clearly qualify integrity-only mode), state digest/schema/invariants, journal digest/schema/invariants, event-stream digest, and the authenticated binding between state and journal metadata.
4. Compare candidate values with the protected restore high-water record and detect replay/rollback.
5. Produce a preview showing both state and journal revisions/digests, task/event counts, differences, compatibility warnings, and exact restore effects.
6. Bind the stage to Owner identity/session, stage ID, backup ID, manifest digest, state digest, journal digest/revision, high-water digest, and expiry. The approval must not be transferable to a different candidate or new high-water state.

**Commit (requires a fresh explicit Owner confirmation):**
1. Re-authenticate Owner and verify the approval is unexpired, one-time, and bound to the exact prepared evidence.
2. Fence all writers and reject if any relevant state/journal revision or high-water digest changed since prepare.
3. Capture byte-preserving evidence copies and hashes of current primary state, `.last-good`, current journal, lock file, and relevant staging/manifest artifacts. Do not modify or delete lock/temp evidence as part of capture.
4. Create and independently verify a pre-restore paired backup. If this fails, abort before live replacement.
5. Write candidate state and journal to separate staging paths; validate both staged outputs again.
6. Commit both using a recoverable generation/activation protocol that prevents readers or workers from observing a mixed pair. Two independent renames are not an atomic pair. Prefer a single generation directory plus one atomic active-generation pointer/record, with documented filesystem guarantees and recovery behavior; do not retrofit this without a dedicated design and tests.
7. Verify the activated pair from disk, including manifest binding, state digest, journal digest, event/task invariants, and protected high-water update.
8. Only then publish the new in-memory state and permit workers to resume.
9. Append an external restore receipt with before/after digests, backup ID, approval reference, generation, timestamps, operator, and verification outcome.

**Failure handling:**
- Preserve original and candidate bytes and all receipts.
- If activation has not occurred, discard only non-authoritative temporary files under a bounded and reviewed cleanup policy.
- If activation outcome is uncertain, stop writers and reconcile the active-generation record and both payloads; never guess which half is authoritative.
- If rollback is required, restore the exact original bytes under the same fenced maintenance protocol and verify them. Never serialize a mutated in-memory object as a substitute for the original bytes.
- If rollback or verification is uncertain, keep the system fenced/read-only and require Owner-reviewed recovery. Do not silently continue with one source restored and the other stale.

## 6. Journal inclusion, omission, and legacy compatibility

- A backup created before a journal exists is a state-only legacy backup. It must be labelled as such, not silently interpreted as a zero-revision journal.
- A new paired backup must explicitly state `journal_present=true` and include the exact journal snapshot evidence.
- If the journal is unavailable, corrupt, locked, or cannot be captured under a valid fence, paired backup creation fails. A separately labelled state-only export may remain available only if the UI makes the omission unmistakable and it cannot overwrite an existing live journal on restore.
- Restoring a state-only backup into an installation with a journal must preserve the live journal and block worker execution until a reviewed reconciliation is completed. It must never clear or reset tasks, idempotency keys, events, or approval records.
- Unknown journal format versions, unsupported state schema versions, missing digest fields, duplicate task IDs/idempotency keys, event gaps, or mismatched task/event revisions fail closed.
- Legacy encrypted v1 bundles retain their existing verification path, but cannot claim coordinated-journal protection or pass the paired-restore gate.

## 7. Evidence retention and compaction interaction

- Backup manifests, paired journal snapshots, external restore receipts, approval evidence, and displaced-state evidence require separate retention classes.
- Existing automatic local-backup pruning must not delete the only copy of a journal snapshot or rollback evidence referenced by an unresolved restore/incident.
- Journal compaction must create a verified immutable archive with a defined event range, prior snapshot digest, resulting snapshot digest, and task/idempotency coverage proof. The live compacted snapshot must retain a verifiable link to all archived ranges.
- No event/task evidence may be discarded merely because the active snapshot has been compacted. Retention expiry and deletion require a separately reviewed policy and Owner authorization where evidence is affected.
- A backup's journal revision/digest must remain resolvable after compaction; the manifest must identify the archive segments needed to reconstruct that revision.

## 8. Required acceptance tests before implementation approval

1. Consistent capture under concurrent task creation, lease, checkpoint, completion, and state mutation; no mixed-cut backup.
2. Writer crash during capture; no paired manifest claims success.
3. Journal lock contention, lock uncertainty, and unavailable fence; fail closed without lock reclamation.
4. Tampered state, journal, event digest, manifest, AAD fields, and capture ID; each is rejected.
5. Replayed older valid backup, same backup twice, lower journal revision, equal revision/different digest, missing journal metadata, and state-only import into journal-bearing live state; all follow explicit policy.
6. Staged approval replay, expired approval, Owner session change/revocation, altered manifest, altered journal, changed high-water record, and concurrent restore; all reject.
7. Process termination before activation, during activation, immediately after activation, before high-water update, and after high-water update; restart deterministically identifies one complete generation or fails closed.
8. Primary state, `.last-good`, journal, lock/evidence, and restore-receipt write failures; original bytes and evidence remain available.
9. Rollback tests prove exact byte restoration and that protected high-water generation never decreases.
10. Compaction/archive tests prove event-range completeness, digest linkage, idempotency-index coverage, and recovery of any retained backup revision.
11. Cross-platform qualification on Linux, macOS, and Windows for locking, directory durability, rename/activation semantics, crash recovery, and file permissions before declaring support.
12. Independent review of cryptographic binding, Owner authorization, anti-replay ledger, and recovery protocol.

## 9. Explicit non-goals and current status

- No production integration, backup format change, schema migration, restore, worker pause/resume, lock reclamation, compaction, endpoint, permission change, or deployment is implemented here.
- No existing backup or journal bytes have been read from or modified on a live installation by this design.
- No authenticity/signature key, protected high-water store, generation-pointer activation, or paired snapshot mechanism is currently established.
- The existing journal remains development/test-only; the existing backup manager remains unchanged.
- This design is a gate for future implementation, not evidence that the gate has passed.

## Backup/restore qualification matrix — next test gate

A review of the current main-branch tests directory at 334de7caccfa906218dd23c9cd58f4ea2849d126 found no dedicated backup-manager or encrypted-restore test file. Existing verification functions perform integrity checks, but do not replace fault-injection coverage of publication, resource exhaustion, and rollback. The following is the required test matrix; **none of these cases is claimed as executed or passed by this documentation update**.

### A. Local archive publication and verification

| ID | Injected condition | Required assertion |
|---|---|---|
| BK-PUB-01 | Archive write fails before rename | No manifest is published; previous backups remain byte-identical; temporary-file handling is deterministic. |
| BK-PUB-02 | Archive rename succeeds; manifest write fails | Backup is not listed as complete; archive remains an identifiable orphan for read-only reconciliation. |
| BK-PUB-03 | Process terminates between archive and manifest publication | Restart reports an incomplete generation; it never infers completeness from the archive filename alone. |
| BK-PUB-04 | Directory fsync fails or is unsupported | Result distinguishes durable commit from best-effort publication; no false durability claim. |
| BK-VER-01 | Manifest path replaced between validation and read | Reads remain bound to the validated opened descriptor or detect identity change. |
| BK-VER-02 | Archive is truncated, replaced, or appended after initial metadata read | Verification fails closed against the exact opened object and digest. |
| BK-VER-03 | Valid compressed archive expands beyond configured limit | Decompression aborts at a strict output ceiling; memory use stays bounded; report is invalid. |
| BK-VER-04 | Manifest has oversized fields, malformed data, or unsafe archive name | Strict schema and path checks reject it without reading outside the backup directory. |
| BK-VER-05 | Verification receipt write fails | Integrity result remains available, immutable backup identity/content metadata stays unchanged, and receipt failure is separately reported. |

### B. Retention and evidence preservation

| ID | Injected condition | Required assertion |
|---|---|---|
| BK-RET-01 | Backup is referenced by an active restore incident or journal archive | Retention skips it and records the hold reason. |
| BK-RET-02 | Manifest or archive deletion fails part-way through pair removal | No pair is falsely reported as retained or removed; reconciliation identifies the orphan. |
| BK-RET-03 | Owner/legal hold is set | Count-based pruning cannot override the hold. |

### C. Encrypted restore and rollback

| ID | Injected condition | Required assertion |
|---|---|---|
| BK-RST-01 | In-memory state digest differs from primary file digest before restore | Restore records the discrepancy and preserves exact primary bytes. |
| BK-RST-02 | Primary state write, read-back, or validation fails | Original primary and .last-good bytes are independently restored and digest-verified. |
| BK-RST-03 | Primary rollback succeeds but .last-good rollback fails (and vice versa) | Outcome is explicitly rollback-uncertain/failed, writers remain fenced, and both file outcomes are reported. |
| BK-RST-04 | Process terminates after primary replacement but before .last-good promotion | Restart detects incomplete restore generation and does not accept an unpaired state as committed. |
| BK-RST-05 | Staged backup changes after preview but before confirmation | Confirmation rejects digest mismatch and does not mutate live state. |
| BK-RST-06 | Two restore attempts race or a writer persists during restore | A durable exclusive restore fence prevents overlapping mutation; the competing operation fails safely. |
| BK-RST-07 | Old but valid backup is replayed after a newer generation | Protected anti-replay/high-water policy rejects rollback unless separately authenticated Owner-approved recovery explicitly permits it. |
| BK-RST-08 | Restore succeeds but durable completion receipt/audit write fails | Outcome is not reported as fully committed; recovery reconciles exact state and journal generation after restart. |

### Test harness requirements

- Run filesystem failure tests in isolated temporary directories with injected filesystem operations; never use a real user data directory.
- Use child processes for termination windows and reopen/recovery assertions.
- Assert exact bytes and SHA-256 values for primary, .last-good, archive, manifest, journal snapshot and archive segments before and after each fault.
- Assert bounded peak decompressed bytes and bounded read chunk sizes; functional correctness alone does not establish memory bounds.
- Test platform-specific directory fsync and rename behavior separately. A Linux pass does not qualify Windows, macOS, network filesystems, or power-loss durability.
- Verify no test writes to Supabase, production data, permissions, protected roots or re_descendants.
- Every failure case must assert a machine-readable outcome: NOT_COMMITTED, COMMITTED, or COMMIT_UNCERTAIN, plus independently verifiable rollback status and recovery action.

### Execution boundary

This matrix is a test specification only. It does not change the backup format, restore implementation, production store, journal integration, retention behavior, database, or permissions. Implementation should begin only after tests can be added to an isolated branch and run against the exact reviewed source revision. The current whole-buffer backup path remains unqualified for hostile or large inputs until bounded streaming/decompression controls are implemented and tested.


## Implemented isolated backup fault cases — 2026-12-16

Added `tests/backupManagerFaultInjection.test.ts` with two isolated temporary-directory cases:
- Inject failure at manifest rename after archive publication; assert the archive is left unreferenced, no manifest is listed, and restorability verification rejects the incomplete candidate.
- Truncate a local archive after a valid backup; assert checksum verification rejects it and the original manifest bytes remain unchanged.

These are characterization/regression tests for the existing two-file publication behavior, not a fix to that behavior. They do not cover the remaining paired-publication, retention-hold, bounded-decompression, encrypted restore, anti-replay, or rollback-failure matrix. No production backup/restore code was changed. Exact-head CI is pending.
