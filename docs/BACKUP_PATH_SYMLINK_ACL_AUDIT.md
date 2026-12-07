# Recursive Earth — Backup Path, Symlink and Filesystem Permission Audit

**Cycle:** 85  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only path/filesystem source review. No live backup directory or files were accessed.

## 1. Existing safeguards observed

- Backup IDs are checked against SAFE_BACKUP_ID_REGEX.
- verifyBackupRestorability() uses path.basename(manifest.archive_filename) and rejects names that differ from the basename.
- Audit archive reads similarly validate chunk filenames with path.basename.
- atomicWriteFile() creates unique temp names in the target directory, opens temp files with mode 0600, fsyncs file content and renames atomically.
- cleanupAbandonedStagingDirs() uses path.resolve and only accepts directory entries (symlink entries are not treated as directories by Dirent.isDirectory()).

These are useful controls; retain them.

## 2. RE-099 — Verified backup read has a manifest/archive TOCTOU and does not revalidate the archive path on the final read

### Root cause and evidence
readVerifiedBackupState() first calls verifyBackupRestorability(), which validates the manifest archive filename using path.basename, checks the archive hash and reads/decompresses it. After verification returns, readVerifiedBackupState() re-reads the manifest from disk and calls `path.join(backupDir, manifest.archive_filename)` directly, without repeating the basename/containment check or rechecking the archive hash on the exact bytes it then decompresses.

The manifest and archive are separate filesystem objects; they can change between verification and the second read. fs.readFileSync follows symlinks. The current code therefore has a local TOCTOU window if an actor can modify the backup directory between those operations.

### Impact
A local attacker or concurrent process with write access to the backup directory could race the manifest/archive after verification, potentially redirecting the final read outside the intended backup root or substituting different bytes. This is not a demonstrated remote exploit; backup directory write access is a prerequisite.

### Solution
Use a single verified file descriptor / immutable read result:
1. open manifest and archive with no-follow semantics where supported;
2. fstat and require regular files, expected owner/permissions and stable identity;
3. validate the archive filename and resolved containment under the canonical backup root;
4. read/hash/decompress from the same opened descriptor whose bytes were verified;
5. do not re-read mutable manifest metadata after verification; return the verified manifest and payload from one function;
6. where no-follow is unsupported, use a platform adapter with equivalent safe-handle semantics or fail closed.

### Alternative
Copy the validated archive bytes into a private, permission-restricted staging file, hash that copy, and then decompress only the staged copy; the copy operation itself must use a safe file handle and verify source identity.

### Dependencies/security/data
Cross-OS safe file open/no-follow support, canonical backup root, file identity checks, ACL policy, staging permissions and race-injection harness. Do not delete or rewrite the original archive.

### Verification
- Manifest archive_filename containing ../, absolute path, alternate separator or drive prefix is rejected.
- Replace manifest between verification and final read; operation uses the original verified descriptor or fails.
- Replace archive with symlink between checks; operation rejects it.
- Replace archive bytes after hash; same-descriptor read detects mismatch.
- Test POSIX symlink and Windows reparse-point/junction equivalents in isolated directories.
- Confirm no file outside the temp backup root is opened or read.

**Approval:** filesystem adapter and restore code changes require Owner review. No change made.  
**Exact next action:** design a verified-open handle API for backup manifests/archives and cross-platform tests.

## 3. RE-100 — Backup directory confidentiality/ACLs are not explicitly enforced across operating systems

### Root cause and evidence
backupManager.atomicWriteFile() opens temporary files with mode 0600, but createBackupBundle() creates the backup directory using `fs.mkdirSync(backupDir, { recursive: true })` without an explicit restrictive mode or post-creation ACL verification. POSIX mode bits are subject to umask; Windows ACL behavior is not established by the Node mode argument. The configured backup root may also point to an existing directory with broader permissions.

### Impact
File contents are created with restrictive mode on POSIX, but directory listing/metadata confidentiality and Windows access control depend on host defaults and existing ACLs. This weakens the guarantee that local backup artifacts remain accessible only to the intended Owner/service identity.

### Solution
Add a platform-specific backup storage adapter:
- canonicalize and validate the backup root;
- create new directories with restrictive POSIX mode (0700) and verify effective mode;
- on Windows, set and verify an explicit ACL for the service identity and Owner recovery administrators;
- reject shared/public/network locations unless explicitly approved and protected;
- verify archive/manifest file ACLs after write;
- expose only a protection status, not paths or contents, in Owner UI.

### Alternative
Require the entire backup root to reside on a verified encrypted volume with pre-provisioned OS ACLs; verify at startup and fail backup readiness if protection is not met.

### Dependencies/security/data
OS-specific ACL adapters, platform capability detection, backup-root configuration, secure service identity and tests on Linux/Windows/macOS. Do not silently chmod or rewrite existing directories without an approved migration.

### Verification
Create temp roots on each supported OS; verify directory/file owner and permissions, reject world/group-readable paths where policy disallows, test pre-existing permissive directories, symlink roots, Windows junctions and network shares. Ensure existing backups are untouched on failure.

**Approval:** platform ACL and backup path changes require Owner review. No change made.  
**Exact next action:** define minimum backup-root protection policy per OS and inspect actual configured path only through approved runtime diagnostics, without reading backup contents.

## 4. Cycle acceptance and preservation

Read-only source review only. No live backup path, directory, manifest, archive or staging file accessed. No tests run. No source, data, database, permissions, secrets, backup files, canonical roots or protected descendants changed.

RE-099 and RE-100 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Existing basename checks, 0600 temp files and atomic rename are recorded as positive controls.

**Next cycle:** Cycle 86 — inspect filesystem durability semantics (file fsync, directory fsync, rename and cross-device behavior) and reconcile the prior directory-fsync issue with the universal OS adapter design.
