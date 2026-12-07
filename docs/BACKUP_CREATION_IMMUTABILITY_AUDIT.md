# Recursive Earth — Backup Creation, Artifact Identity and Verification-Before-Commit Audit

**Cycle:** 110  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source audit. No backup was created, verified, restored, pruned or modified.

## 1. Evidence inspected

- `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`:
  - `createBackupBundle` derives an ID from ISO timestamp, trigger and `crypto.randomBytes(3)` (24 random bits).
  - It serializes state, creates gzip bytes, computes hashes from in-memory buffers, writes the archive and manifest using `atomicWriteFile`, calls `pruneBackups`, and returns the manifest.
  - It does not read the written archive/manifest back or run a recovery verification before returning.
  - Archive and manifest are written as separate files; a crash between writes can leave an orphan archive without a manifest.
  - `atomicWriteFile` uses a temporary file and atomic rename to the target path; the final rename does not use a no-replace/exclusive target operation.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`:
  - `createPreOperationBackup` treats any non-throwing `createBackupBundle` return as a created backup, writes `BACKUP_PRE_OP_CREATED` audit, and returns the manifest.
  - The restore path checks whether a pre-operation manifest was returned, but does not require a successful read-back verification report before proceeding.
- Related findings already tracked:
  - RE-164: automatic backup pruning conflicts with the Owner no-delete rule.
  - RE-165: verification mutates the original manifest.
  - RE-166/167: untrusted manifest path and re-read race.
  - RE-169/170 (from this cycle) do not replace or close those existing findings.

## 2. RE-169 — Backup is advertised as created before on-disk read-back/recovery verification

### Root cause and evidence

`createBackupBundle` hashes the in-memory raw and gzip buffers, writes them to disk and returns the manifest without reading the final archive and manifest back. `createPreOperationBackup` then records `BACKUP_PRE_OP_CREATED` and returns that manifest as a successful pre-operation backup. Callers can treat a non-null manifest as sufficient even though no read-back checksum, decompression, JSON parse, structure invariant or count verification has been performed on the files actually written.

### Impact

A filesystem/storage fault, incomplete write or manifest/archive mismatch may produce a backup reported as created even though it cannot be restored. A destructive/high-impact operation may proceed based on a non-null manifest that is not independently proven recoverable. The existing in-memory hashes prove the buffers before write, not the bytes later read from disk.

### Solution

Make backup creation a staged, verified lifecycle:
1. Generate a unique immutable operation ID.
2. Write archive and manifest into a unique staging directory using no-overwrite semantics.
3. Read back exact archive and manifest bytes; verify archive SHA-256, gzip decompression, state SHA-256, JSON parse, structure invariants and record counts using a read-only verifier.
4. Verify the final staging artifact is the same object/hash that will be promoted.
5. Atomically publish a committed manifest/status only after all checks pass.
6. Return a typed `verified_and_recoverable: true` receipt only after read-back verification.
7. Preserve failed/unverified staging artifacts for Owner review; never delete them automatically.

Make every pre-operation backup gate require the verified receipt, not merely a non-null manifest.

### Alternative

Write archive and manifest directly to final unique names, then read-back verify before returning. On failure, keep both files and mark them unverified in a separate append-only operation journal. This is simpler but needs orphan detection and no-overwrite naming.

### Dependencies/security/data implications

Requires a read-only verification API (separate from the manifest-mutating verifier), immutable artifact identity, staging/publish protocol and typed receipt. Preserve every existing archive/manifest. Do not invoke pruning or cleanup.

### Verification

Inject archive short write, manifest short write, disk-full, fsync/rename failure, post-write byte corruption, decompression failure, state hash mismatch, structural mismatch and process crash between every stage. Assert no success receipt or `BACKUP_PRE_OP_CREATED` event until actual read-back verification passes; preserve every failed artifact; pre-operation action is blocked if verification is absent or invalid.

**Approval:** backup creation and pre-operation gate changes require Owner review.  
**Exact next action:** design a typed backup verification receipt and staged artifact lifecycle; do not create backups during implementation planning.

## 3. RE-170 — Backup ID has only 24 random bits and final target rename can overwrite an existing artifact

### Root cause and evidence

The backup ID combines timestamp, trigger and `crypto.randomBytes(3)`, yielding only 24 bits of randomness for concurrent backups sharing the same millisecond/trigger. `atomicWriteFile` creates a unique temporary file but renames it onto the final target without a no-replace guarantee. If an ID collision or pre-existing target occurs, the final archive or manifest may be replaced on platforms where rename overwrites existing files.

### Impact

A rare concurrent ID collision can overwrite an existing backup artifact, violating immutable backup preservation. The current collision probability is low for ordinary use but increases with concurrent/high-volume generation; the code does not make overwrite impossible.

### Solution

Use at least 128 bits of cryptographically random ID material (or a UUIDv4/UUIDv7 plus collision-resistant suffix) and create final artifacts with an exclusive no-overwrite commit. If either target exists, generate a new ID; never overwrite or unlink the existing file. Record the final artifact hashes and use a unique staging directory to avoid partial name collisions.

### Alternative

Use an atomic directory creation with exclusive semantics for the complete backup bundle, then publish a pointer/manifest only after verification.

### Dependencies/security/data implications

Requires a versioned backup ID scheme, migration-compatible parser and platform-specific no-replace operation. Existing IDs remain valid and unchanged; no renaming of old backups.

### Verification

Inject deterministic ID collisions and pre-create target archive/manifest files. Assert the new backup chooses another ID and every pre-existing byte/hash remains unchanged on Linux, Windows and macOS where supported. Test simultaneous backup creation from two processes.

**Approval:** backup naming/write semantics require Owner review.  
**Exact next action:** specify a 128-bit ID and cross-platform no-replace publish helper with collision tests.

## 4. RE-171 — Crash between archive and manifest writes leaves an unindexed orphan artifact

### Root cause and evidence

`createBackupBundle` writes the archive first and manifest second as independent atomic file operations. If the process crashes or the manifest write fails after the archive succeeds, the archive remains in the backup directory without a matching manifest. `listBackupManifests` enumerates only `.manifest.json` sidecars, so the orphan archive is not represented in the normal backup list or recovery candidate ordering.

### Impact

The archive may contain a complete and recoverable state but is invisible to normal recovery selection. Because the preservation rule prohibits automatic deletion, orphan archives can accumulate without a safe inventory or Owner-visible status. A later operator may incorrectly conclude that no backup exists for that time period.

### Solution

Use a staged bundle directory with an explicit lifecycle manifest (CREATING → ARCHIVE_WRITTEN → VERIFIED → COMMITTED). Publish only the final committed bundle after read-back verification. At startup/inventory time, detect archive files without matching manifests and report them as ORPHANED_UNVERIFIED; preserve their bytes and provide a read-only verification path that does not mutate them. Never auto-delete or auto-promote an orphan.

### Alternative

Keep the existing two-file layout but maintain a separate append-only backup-creation journal with operation ID and expected archive/manifest hashes, enabling safe discovery and reconciliation of incomplete pairs.

### Dependencies/security/data implications

Requires a backup creation journal or staged bundle directory, read-only orphan inventory and Owner review workflow. No orphan may be deleted, renamed or promoted without verification and explicit approval.

### Verification

Crash after archive write, before manifest write, during manifest write and after manifest write but before return. Restart and inventory; assert every artifact is found and classified, no file is deleted/overwritten, and only fully verified committed bundles are advertised as recoverable.

**Approval:** backup lifecycle/schema changes require Owner review.  
**Exact next action:** design a non-destructive orphan inventory and staged bundle manifest state machine.

## 5. Cycle acceptance and preservation

Read-only source review only. No backup creation, verification, restore, pruning, quarantine, file listing, deletion, database, permission, canonical-root or protected-descendant operation was executed. No tests run.

RE-169–RE-171 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. RE-164 remains the controlling prohibition on automatic pruning.

**Next cycle:** Cycle 111 — inspect backup manifest schema/version compatibility, timestamp ordering, archive format evolution and recovery candidate selection; ensure older verified backups remain readable without mutation. No live backup access or migration.
