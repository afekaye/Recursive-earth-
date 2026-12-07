# Recursive Earth — Backup Retention, Manifest Integrity and Quarantine Verification Audit

**Cycle:** 109  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source review. No backup listing, verification, pruning, quarantine, restore, deletion or live file access was performed.

## 1. Evidence inspected

- `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`:
  - `createBackupBundle` writes an archive and manifest, then invokes `pruneBackups`.
  - `pruneBackups` deletes archives and manifest sidecars beyond fixed manual/pre-operation retention limits.
  - `listBackupManifests` accepts parsed objects if `id` and `archive_filename` are strings; it does not validate either value against the manifest filename or backup directory.
  - `pruneBackups` joins `backupDir` with manifest-provided `archive_filename` and `id` and unlinks those paths without containment checks.
  - `verifyBackupRestorability` validates archive filename with `path.basename`, verifies archive/state SHA-256, decompresses, parses, validates structure and counts, then rewrites the original manifest with `last_verified_at` and `last_verification`.
  - `readVerifiedBackupState` calls verification, then re-reads the manifest and uses the second manifest's `archive_filename` without repeating the safe-basename check.
  - `quarantineCorruptFile` falls back to copy via `atomicWriteFile(destPath, rawBuf)`, then unlinks the source without reading the destination back and verifying its SHA-256.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`: startup recovery consumes `listBackupManifests` and `readVerifiedBackupState`; backup retention and verification are therefore part of the recovery trust boundary.
- Existing configured limits: 50 manual-owner backups and 80 pre-operation backups.

## 2. RE-164 — Automatic retention pruning deletes existing backups contrary to Owner preservation requirement

**Status:** Confirmed in current-main source; unresolved; no pruning executed.

### Root cause and evidence

`createBackupBundle` calls `pruneBackups` after writing a new backup. `pruneBackups` removes older manual-owner archives/manifests after 50 and pre-operation archives/manifests after 80. This is automatic deletion of existing backup artifacts.

### Impact

Creating a new backup can delete older backup archives and their manifests. This directly conflicts with the explicit Owner requirement that existing backups must never be deleted, overwritten or discarded. It also reduces recovery depth and may remove the only usable copy of an older state.

### Solution

Disable automatic deletion entirely. Remove the `pruneBackups` invocation from backup creation and make the retention cleanup function unreachable or a non-destructive reporting-only operation. Preserve every existing archive and manifest. When storage pressure approaches a defined threshold, report usage and request Owner direction; do not delete, rotate, compact or overwrite any backup.

### Alternative

Move no backup automatically. If an Owner later authorizes additional storage, copy backups to a separately verified storage location while retaining the original bytes and manifests unchanged. No source copy may be removed.

### Dependencies/security/data implications

Requires an Owner-reviewed backup retention policy, storage-capacity monitoring and a non-destructive inventory report. Existing backups must remain byte-for-byte unchanged. No cleanup job may run implicitly.

### Verification

Use an isolated temporary backup directory with more than 50 manual and 80 pre-operation fixtures. Create another backup and assert every pre-existing archive and manifest still exists with identical SHA-256. Verify no unlink/rm/rename-to-discard operation occurs. Test storage threshold warnings without deletion.

**Approval:** user has explicitly prohibited backup deletion; code change still requires review under the existing backup-manager change gate.  
**Exact next action:** prepare a minimal patch proposal to remove automatic pruning and add a preservation regression test; do not run current backup-creation paths until this is resolved.

## 3. RE-165 — Backup verification rewrites the original manifest

**Status:** Confirmed in current-main source; unresolved.

### Root cause and evidence

After computing a verification report, `verifyBackupRestorability` writes `last_verified_at` and `last_verification` back into the existing `.manifest.json` via `atomicWriteFile`. The archive bytes are not rewritten, but the manifest is part of the backup artifact and its original bytes are changed by a read/verification operation.

### Impact

A verification operation mutates an existing backup artifact, violating the requirement to preserve backups unchanged. It also makes the manifest a mutable record rather than an immutable description of the backup created at a particular time.

### Solution

Make verification strictly read-only. Return the verification report without writing to the original manifest. If verification history must be retained, write it to a separate append-only verification journal/sidecar with its own immutable event ID and checksum, leaving the original manifest bytes untouched.

### Alternative

Store verification reports in the application audit system with the backup ID and original manifest/archive hashes; do not modify the backup directory.

### Dependencies/security/data implications

Requires a separate verification-history format and clear linkage to the original manifest SHA-256. No backup artifact may be silently changed by an audit or verification command.

### Verification

Hash every archive and manifest before and after repeated verification, including successful, failed and interrupted checks. Assert all original hashes remain identical and any new verification record is stored separately.

**Approval:** verification-history implementation requires Owner review.  
**Exact next action:** specify a read-only verification contract and separate append-only report destination.

## 4. RE-166 — Unvalidated manifest paths can escape the backup directory during pruning

**Status:** Confirmed in current-main source; high-priority security/data-preservation risk.

### Root cause and evidence

`listBackupManifests` accepts any parsed manifest with string `id` and `archive_filename`. It does not require the manifest ID to match the sidecar filename or enforce a safe archive basename. `pruneBackups` later constructs:
- `path.join(backupDir, m.archive_filename)`
- `path.join(backupDir, `${m.id}.manifest.json`)`

and unlinks those paths without resolving them and checking containment. A crafted or corrupted manifest containing `../../...` in either field can therefore cause cleanup to target a path outside the backup directory, if that manifest is selected for pruning.

### Impact

When the retention threshold is exceeded, a malicious/malformed manifest can cause deletion of files outside the backup directory. The current retention function already deletes backups; this path-traversal flaw expands the potential deletion scope to arbitrary writable files accessible to the process. No malicious manifest was created and no file was deleted during this audit.

### Solution

First disable pruning under RE-164. Independently harden all manifest consumers:
1. Validate IDs against `SAFE_BACKUP_ID_REGEX`.
2. Require sidecar basename to equal `${manifest.id}.manifest.json`.
3. Require `archive_filename` to be a single safe basename with an approved suffix and expected backup ID.
4. Resolve both paths and prove they remain strictly inside the canonical backup directory.
5. Reject symlinks and non-regular files; open with no-follow semantics where supported.
6. Never perform destructive filesystem operations based solely on untrusted manifest fields.

### Alternative

Use a canonical, internally generated manifest registry keyed by safe IDs and ignore archive paths from disk manifests for any operation. Derive archive paths from the validated ID and a fixed suffix.

### Dependencies/security/data implications

Requires a versioned manifest schema, safe path helper, symlink policy and adversarial fixtures. Treat all manifest contents as untrusted until validated. Preserve malformed manifests and archives for Owner review; do not delete them automatically.

### Verification

Test IDs and filenames containing traversal, absolute paths, mixed separators, Unicode lookalikes, null bytes, symlinks and mismatched sidecar names. Instrument filesystem calls and assert every resolved path remains under the backup root; assert no external file is changed or removed.

**Approval:** backup-manager path-safety changes require Owner review.  
**Exact next action:** prepare shared safe-manifest/path validation and non-destructive malicious-manifest tests.

## 5. RE-167 — Verified backup reader re-reads an untrusted manifest after validation

**Status:** Identified; investigated; remediation designed.

### Root cause and evidence

`readVerifiedBackupState` calls `verifyBackupRestorability(backupId, backupDir)`, which validates the manifest and archive basename. After verification returns true, it reads the manifest again and joins the second manifest's `archive_filename` directly to `backupDir`, without repeating the safe-basename check. A local concurrent replacement between verification and the second read can change the filename after validation.

### Impact

This is a time-of-check/time-of-use gap. A replaced manifest may redirect the second read outside the backup directory or cause a different archive to be loaded after the first verification. The backup ID is validated, but the second manifest instance is not bound to the one whose archive checksum was verified.

### Solution

Read the manifest once into an immutable buffer/object, validate it, open the corresponding archive safely, hash/decompress/validate that exact opened file, and return the parsed state from the same verified bytes. Do not re-read the manifest or archive by path after validation. Bind the report to manifest and archive hashes.

### Alternative

Have `verifyBackupRestorability` return an opaque verified artifact handle containing the exact manifest bytes, archive bytes or open descriptor and validated state; `readVerifiedBackupState` consumes only that handle.

### Dependencies/security/data implications

Requires a single-read verification API and safe file-handle lifecycle. Keep all source files and backup artifacts read-only during verification.

### Verification

Race manifest replacement between validation and state read, archive replacement, symlink substitution and file truncation. Assert the reader either uses the exact bytes already verified or fails closed; it must never read a different path or return unverified state.

**Approval:** backup verification API changes require Owner review.  
**Exact next action:** design a single-read immutable verification result and race-injection tests.

## 6. RE-168 — Quarantine copy fallback unlinks the source without read-back hash verification

**Status:** Identified; investigated; remediation designed.

### Root cause and evidence

When rename into quarantine fails, `quarantineCorruptFile` writes the original raw buffer to the destination with `atomicWriteFile` and then unlinks the source. It records the source SHA-256 in metadata but does not read the destination back and compare its hash before unlinking the original.

### Impact

The fallback relies on write/fsync success without independently verifying the quarantined copy. A silent storage fault or unexpected filesystem behavior could leave an incomplete/corrupt quarantine copy after the original is removed. No such failure was executed or observed.

### Solution

After copying, read the destination back, compare exact byte length and SHA-256 with the original raw buffer, fsync/verify the metadata, and only then unlink the source. If any verification fails, leave the original untouched and block recovery writes.

### Alternative

Use a same-filesystem atomic rename when possible and retain the source when cross-device copy verification cannot complete. Require Owner-controlled manual recovery for that case.

### Dependencies/security/data implications

Requires copy/read-back verification, metadata ordering and failure injection. Never unlink or overwrite the original corrupt file until a separately verified quarantine copy exists.

### Verification

Inject short writes, disk-full, destination corruption, metadata-write failure, read-back failure and unlink failure. Assert source remains intact until destination and metadata hashes are verified; verify all resulting files by SHA-256.

**Approval:** quarantine/recovery code changes require Owner approval.  
**Exact next action:** add read-back verification before source unlink and isolated filesystem fault tests.

## 7. Cycle acceptance and preservation

Read-only source review. No backup listing against live directories, verification, archive creation, pruning, quarantine, restore, deletion, database, permission, canonical-root or protected-descendant operation was executed.

RE-164–RE-168 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. The existing automatic pruning behavior is explicitly incompatible with the current Owner preservation instruction and must not be treated as acceptable retention policy.

**Next cycle:** Cycle 110 — inspect backup creation and manifest generation for immutable artifact identity, unique naming, write ordering and verification-before-advertisement; propose safe additive improvements without creating backups. No live backup creation.
