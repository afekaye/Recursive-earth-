# Backup directory anchoring and immutable generation design (Agent 1)

Status: design and acceptance contract only. This document does not implement backup I/O, change restore behavior, inspect live backup directories, alter retained archives, or authorize production recovery.

Design target at authoring: PR #230 branch head 174eedc995bcfd8e9c8369571c75b6d16581905a; main baseline 334de7caccfa906218dd23c9cd58f4ea2849d126. Re-fetch the live branch before implementation or review.

## 1. Security objectives

The backup subsystem must establish all of the following before an archive can be trusted for recovery:

1. Every filesystem operation is anchored to one already-opened, trusted backup-directory identity, not repeatedly resolved from a caller-controlled pathname.
2. Every archive and manifest is opened without following symlinks or reparse points, and the opened object is verified by handle/descriptor metadata.
3. Verification, hashing, decompression and parsing consume the same opened file identity and the same byte stream. No later pathname reopen may substitute different bytes.
4. An archive, its immutable manifest generation, and the active-generation pointer have explicit crash-recovery semantics. A partial publication must never appear committed.
5. Recovery is anti-rollback with respect to the selected generation and the durable revocation/journal state. Restoring an older backup must not remove later revocation evidence.
6. Resource use is bounded across bytes, decompressed output, parser memory, temporary disk, concurrent operations and elapsed work. Per-file ceilings alone are not a complete process memory budget.
7. Unsupported filesystem or operating-system semantics fail closed for automated recovery. Do not claim cross-platform safety based on a Linux-only test.

## 2. Trusted directory capability

### 2.1 Establishment

- Resolve and validate the configured backup root during a separately authorized setup/administrative operation.
- Open the root directory once using the strongest platform-supported directory-handle API; retain the handle for the complete operation.
- Record and re-check stable root identity metadata (device/volume identity and file identifier/inode where available). A pathname string is not the identity.
- Require an expected owner and restrictive permissions/ACLs. Reject an unexpected owner, writable-by-untrusted-principal directory, network share, or unsupported filesystem unless explicitly qualified.
- Do not silently re-open a replacement directory if the configured path is renamed or substituted while the process is running. Mark the capability invalid and stop.
- Child operations must be relative to the retained directory handle. Never concatenate an untrusted filename to the original root pathname and assume that this is equivalent.

### 2.2 Relative traversal and safe open

Preferred semantics are a reviewed native/platform adapter exposing operations such as openChildRegularFile, createExclusiveChild, renameChild, unlinkChild, statChild, and syncDirectory, all relative to a retained directory handle.

- Linux candidate: openat2 with appropriate RESOLVE_BENEATH, RESOLVE_NO_SYMLINKS and RESOLVE_NO_MAGICLINKS constraints, plus O_NOFOLLOW, O_CLOEXEC, O_DIRECTORY and descriptor checks as applicable.
- macOS/BSD candidate: component-by-component openat traversal from a retained directory descriptor with no-follow flags and explicit descriptor checks. Verify the exact guarantees for each supported OS/filesystem.
- Windows candidate: handle-relative opens with reparse-point-safe flags and validation of volume/file identity and final handle type. Do not translate POSIX assumptions into a Windows guarantee.
- A Node.js pathname API plus final-component O_NOFOLLOW is not equivalent to directory-relative traversal: it does not anchor parent components. realpath followed by pathname open is also insufficient because it leaves a substitution window.
- If the runtime cannot provide the required primitive on a platform, automated restore on that platform must be disabled or use a separately reviewed implementation. Do not fall back to weaker pathname handling.

The adapter contract must document whether directory handles survive rename, how mount/reparse boundaries are handled, and which operations are atomic and durable on each qualified filesystem.

## 3. File identity, links and object type

- Require canonical generated filenames derived from a validated backup ID and generation ID. Reject path separators, alternate spellings, traversal, device names and unexpected suffixes.
- Open with no-follow/reparse-point semantics, then validate the opened handle: regular file only, expected volume/device, bounded size, expected owner/ACL, and stable identity.
- Reject directories, symlinks, junctions, devices, FIFOs, sockets and other non-regular objects.
- Hard-link policy: default to rejecting any archive or manifest whose link count is not exactly one where reliable link-count metadata exists. This is deliberately conservative; it does not prove where another hard link points. Where link count is unavailable or unreliable, automated restore must require a platform-specific reviewed guarantee or fail closed. Do not claim that checking nlink proves absence of an outside alias.
- Compare identity and relevant metadata before/after reading as a race detector, not as a cryptographic snapshot. Hash the exact bytes consumed. If a concurrent writer can mutate the opened object, require an immutable staging copy or stronger storage contract.
- Never delete, rewrite, quarantine or normalize an unexpected object during verification. Preserve evidence and report the failure.

## 4. Immutable manifest generations

Use immutable generation records rather than editing a manifest in place.

A generation manifest should contain at least:
- format/schema version;
- backup ID and monotonically increasing generation number;
- archive canonical name and exact byte length;
- archive digest and decompressed-state digest;
- creation time as informational metadata (not the ordering authority);
- parent generation ID/digest where applicable;
- state/journal pairing identifiers and required minimum journal sequence;
- encryption/codec parameters and compatibility version;
- required integrity/authenticity metadata and key identifier, without embedding secrets;
- explicit status describing whether the generation is prepared, verified or eligible for activation.

The manifest itself must be canonical, size-bounded and immutable after publication. Its digest must be bound into the activation record. A checksum stored beside a replaceable manifest detects accidental corruption but does not authenticate an attacker-controlled manifest; authenticity requires a separately protected key or trust anchor.

### 4.1 Publication protocol

Use a generation protocol with a single, small activation record as the commit point:

1. Allocate a unique generation ID and exclusive temporary names relative to the trusted directory capability.
2. Stream the archive to a new temporary file while computing its digest and enforcing the compressed-byte ceiling. Do not overwrite an existing generation.
3. Flush the archive file, verify the final descriptor identity/size, and publish it under its immutable canonical name using a no-replace operation.
4. Flush the containing directory where the platform contract requires it.
5. Create the immutable manifest generation, binding the archive digest, length, backup ID, generation ID and state/journal metadata. Flush it and publish it with no-replace semantics.
6. Re-open the published objects relative to the same directory capability, verify them from their opened handles, and produce a durable verification receipt.
7. Create a new activation record referencing the exact manifest digest and generation ID. Update the active pointer using an atomic compare-and-swap or serialized generation check; flush the pointer and directory according to the qualified platform contract.
8. Only after the activation record is durably confirmed may the operation return committed. If the outcome cannot be determined, return commit_uncertain and reconcile by idempotency key; never guess success.

Archive and manifest files are immutable. A failed publication may leave unreferenced objects, but those objects are not active and must not be mistaken for a committed backup. Garbage collection is a separate retention operation and must preserve evidence/retention holds.

### 4.2 Recovery and anti-rollback

- On startup, read the active pointer through the trusted directory capability, validate its generation and manifest digest, and verify the referenced archive before making it eligible for restore.
- If the active pointer is absent, malformed, references a missing object, or fails digest/identity checks, fail closed and report recoverable evidence. Do not automatically select the numerically newest filename.
- A prior generation may be offered as an explicit recovery candidate only after validating its complete manifest/archive pair and checking its generation against a separately durable monotonic anchor.
- The monotonic anchor and revocation/journal state must not be rolled back by restoring an older archive. Backup restore may add valid tombstones/events but must not remove later revocations or lower a committed sequence.
- Verification receipts should be append-only or immutable per verification attempt. Do not rewrite the manifest to update last_verified_at or mutable verification status.
- Retention and garbage collection must account for active pointers, parent-generation chains, audit/journal references, recovery holds and Owner-preserved evidence. No archive is deleted merely because it is not the active generation.

## 5. Bounded streaming and memory budget

Existing local archive limits documented elsewhere are 129 MiB compressed and 128 MiB decompressed. Those ceilings are not, by themselves, a safe peak-memory budget.

Required implementation properties:
- Read compressed data in bounded chunks from the opened handle; hash while streaming. Do not collect all chunks and then concatenate them into a second full-size buffer.
- Decompress through a streaming transform with a strict cumulative output ceiling. Stop immediately when the ceiling is exceeded.
- Stream decompressed output into a private, exclusively created staging object under the trusted directory capability. Enforce a separate temporary-disk quota and clean up only objects created by the current operation.
- If state parsing requires a complete in-memory buffer, explicitly account for that buffer plus parser allocations, archive/decompression buffers, JSON representation, concurrent operations and runtime overhead. Do not describe a 128 MiB payload as a 128 MiB memory operation.
- Prefer a streaming parser only if it preserves the exact state schema, duplicate-key rejection, depth/token limits and error semantics. Otherwise keep the existing bounded parser and enforce a strict global concurrency semaphore.
- Backup creation must avoid simultaneously retaining a full JSON string, raw serialized buffer and compressed output where a streaming serializer/deflater can be used.
- Enforce limits for compressed bytes, decompressed bytes, nesting depth, aggregate members/tokens, temporary disk, per-operation concurrency and total concurrent memory reservation.
- Reserve memory before starting an operation. If the reservation cannot be granted, queue or reject without partial publication.
- Measure peak RSS/external Buffer memory in stress tests at maximum accepted payload, incompressible input, highly compressible expansion, malformed streams and concurrent backup/restore attempts. Record the test environment and margin.

A proposed resource budget must be justified by measured peak memory on the smallest supported deployment profile. Do not raise existing ceilings or silently reject historical backups without an Owner-authorized inventory and compatibility plan.

## 6. Crash-state table

| Crash point | Required observable state |
|---|---|
| Before archive publication | No active generation; temporary object may be safely identified as incomplete |
| After archive publication, before manifest | Orphan immutable archive; not active |
| After manifest publication, before verification receipt | Unactivated generation; not active |
| After verification receipt, before activation | Verified but unactivated generation; not active |
| During activation pointer replacement | Old or new complete pointer only; otherwise fail closed as uncertain |
| After pointer replacement, before response | Reconcile by operation/idempotency ID; do not create a second generation blindly |
| During cleanup | Active generation and all referenced evidence remain intact |

The implementation must prove these states with process-kill and fault-injection tests around every durable write, rename, file flush, directory flush, pointer CAS and response boundary.

## 7. Qualification matrix

Each supported OS/filesystem combination requires a named test environment and evidence for:
- directory-handle anchoring and parent symlink/reparse substitution;
- symlink, junction, mount and hard-link handling;
- concurrent rename/replacement and mutation races;
- atomic no-replace publication and activation-pointer replacement;
- file and directory flush behavior under process crash and simulated power-loss where feasible;
- permission/ACL enforcement and owner identity;
- descriptor/handle lifetime and cleanup after process termination;
- archive digest continuity from read through decompression and parse;
- bounded memory, disk, CPU and concurrency;
- restore anti-rollback and preservation of revocation/journal sequence.

Until a matrix row passes independent review, label that platform/filesystem combination NOT QUALIFIED. A passing Linux CI run does not qualify macOS, Windows, network filesystems, removable media or cloud-synced folders.

## 8. Required failure-injection and acceptance tests

1. Replace the configured backup-root pathname with a symlink/reparse point after the directory capability is opened; the operation must remain anchored to the original directory or fail closed.
2. Replace each intermediate path component during traversal; no operation may escape the trusted root.
3. Place symlinks, junctions, devices, FIFOs, directories and hard-linked regular files at canonical archive and manifest names; reject without reading or modifying outside targets.
4. Mutate or rename an archive after open; prove the bytes hashed, decompressed and parsed are one identity and one stream.
5. Inject crashes before/after every file flush, directory flush, rename and active-pointer update; recover only old or new complete generations.
6. Corrupt, truncate, duplicate, reorder or replay manifest generations, activation records and verification receipts; fail closed and preserve evidence.
7. Restore an older backup after a newer session revocation/journal commit; prove no tombstone or monotonic sequence is lost.
8. Exercise compressed/decompressed exact boundaries and one-byte-over cases, malformed gzip, high expansion ratios, deep/numerous JSON, low disk, memory reservation failure and concurrent operations.
9. Verify orphan cleanup never removes active, held, referenced or Owner-preserved evidence.
10. Repeat on every claimed OS/filesystem row and retain reproducible logs, fixture hashes and exact source commits.

## 9. Decisions and blockers — Owner/independent review required

- Select the supported OS/filesystem matrix; none is qualified by this document.
- Approve any native helper or platform-specific filesystem adapter before implementation.
- Decide whether hard-linked backup files are categorically unsupported; this design recommends rejection.
- Authorize a sanitized representative backup fixture and read-only retained-backup inventory before finalizing resource ceilings or legacy compatibility.
- Approve the monotonic anti-rollback anchor and its custody/backup model before implementation.
- Obtain independent security review of the exact implementation and failure tests before production integration.

## 10. Current status

- Parent-directory anchoring: UNIMPLEMENTED / BLOCKING.
- Immutable manifest generations and activation record: DESIGN ONLY.
- Hard-link policy: PROPOSED; NOT IMPLEMENTED.
- Streaming peak-memory budget: NOT PROVEN.
- OS/filesystem qualification: NOT QUALIFIED.
- Representative backup fixture and inventory: NOT PROVIDED / NOT INSPECTED.
- Production backup/restore integration: NOT AUTHORIZED.

This document is an acceptance contract, not evidence that any listed capability exists in the current implementation.

## 11. Source-to-design gap review — exact inspected revision

Read-only source review performed against PR #230 head `e8b9603a2d01170505ac830a168995c21a9e1a7c`, file `server/backupManager.ts` blob `fd6cec3ce04225248135be5091d19ca744194010`. This is a code inspection, not a runtime test or independent security review.

The following current behaviors remain inconsistent with the target design:

1. **Parent path is not anchored.** `readRegularFileNoFollow(filePath)` calls `openSync(filePath, O_RDONLY | O_NOFOLLOW)`. This protects the final path component on platforms exposing that flag, but the backup-directory parent components are still resolved by pathname. No retained directory descriptor/capability or relative child operation is present.
2. **Manifest access is path-based.** `listBackupManifests()` enumerates a directory pathname and reads manifest sidecars by joined pathname. Manifest identity is not established by an anchored, no-follow descriptor before parsing.
3. **Archive read is bounded but not streaming-memory bounded.** The 64 KiB loop retains copied chunks in an array and then allocates a concatenated buffer. The compressed ceiling bounds the input, but peak memory can include both chunk storage and the concatenated archive buffer, in addition to decompressed state and parser allocations.
4. **Backup creation retains multiple full representations.** `createBackupBundle()` constructs a complete JSON string, a complete UTF-8 buffer, and a complete gzip buffer. The 128 MiB state and 129 MiB archive limits do not establish a peak RSS/external-memory budget.
5. **Publication is two independent pathname writes.** The archive and manifest are written through `atomicWriteFile()` as separate operations. There is no immutable generation directory, no-replace publication contract, single active-generation pointer, or paired crash-commit point.
6. **Directory durability is best-effort.** `atomicWriteFile()` catches and suppresses directory-open/fsync errors. The caller therefore cannot distinguish a durable directory-entry commit from an unsupported or failed directory flush.
7. **Temporary creation and replacement are pathname-based.** The temporary file is opened with `'w'` rather than an exclusive create flag, and the final rename is path-based. This is not the required anchored create-exclusive/no-replace adapter contract.
8. **Retention can delete evidence automatically.** `createBackupBundle()` invokes `pruneBackups()`; pruning deletes archive and manifest paths independently and best-effort, without generation references, retention holds, incident holds, or a durable deletion receipt. This must be addressed before immutable generations or paired journal evidence are relied upon.
9. **Hash helper has a separate path-open surface.** `hashFileSha256Sync(filePath)` opens a pathname without no-follow or directory anchoring. Callers must not treat it as a safe substitute for hashing bytes obtained from the verified descriptor.
10. **Manifest mutability remains.** The current manifest schema includes mutable verification fields (`last_verified_at`, `last_verification`); verification updates must move to separate immutable/append-only receipts before the manifest can satisfy the generation design.

### Required implementation sequencing

- Do not attempt a partial path fix inside the existing helpers and label it anchored.
- First select and review a platform adapter contract with explicit capability acquisition, relative open/create/no-replace rename/unlink/stat, and file/directory flush outcomes.
- Add isolated adapter conformance tests for the supported OS/filesystem matrix before wiring backup operations to it.
- Build immutable archive and manifest generations plus a single activation record behind a new versioned path; retain a read-only legacy reader and explicit compatibility status.
- Separate verification receipts and retention/hold records from immutable manifest content.
- Replace automatic pair pruning with a separately reviewed, evidence-preserving retention protocol; do not delete existing backups as part of this work.
- Add streaming I/O and an aggregate memory/disk/concurrency budget, then fault-inject every publication and activation boundary.
- Only after the retained-backup inventory and Owner-approved compatibility plan should any legacy-size or format migration be considered.

No source code, backup bytes, manifests, journal files, production data, permissions, or deployments were changed by this review.

