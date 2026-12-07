# Owner Project ZIP Runtime-State Exclusion and Symlink Safety Audit

**Cycle:** 154  
**Scope:** Owner project ZIP collection, exclusion policy, session repository defaults and file-open race safety.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473; session path evidence from PR #33 draft head 10257a9be088905968bbc89062aea0d87f4677ce.  
**Method:** read-only source inspection. No ZIP was generated, downloaded or exported; no project file, session file or backup was changed.

## Finding RE-240 — default authentication-session repository is not excluded from the Owner project ZIP

### Evidence

- server/sessionRepository.ts blob 015583e1d3b528b03bff60d9cd43152acff7006c, line 11: DEFAULT_SESSION_FILE resolves RECURSIVE_EARTH_SESSION_FILE or the default relative path .recursive-earth-sessions.json against process.cwd().
- server/projectArchive.ts blob f50a2bcab1b9209ab1675ce4a0ce711e556b9266:
  - Lines 18–28 exclude directories such as node_modules, dist, .git and backups, but not .recursive-earth-sessions.json.lock.
  - Lines 30–36 exclude a small set of exact files and certain suffixes; .recursive-earth-sessions.json and .recursive-earth-sessions.json.recovery-required are not excluded.
  - Lines 70–93 exclude .env variants, .recursive-earth-state, selected backup extensions and sensitive key extensions, but do not exclude the session repository file or its marker.
  - Lines 96–130 recursively collects regular files; it does not consult .gitignore.
- buildRecursiveEarthProjectZip() defaults rootDir to process.cwd() (line 132). Therefore, with the default SessionRepository path, the session file is within the project root scanned by the Owner ZIP generator.
- The session file contains session IDs, user IDs, token fingerprints, expiry/revocation metadata and possibly external-auth session identifiers. It does not need to contain raw bearer tokens to remain sensitive authentication state.
- The lock directory and recovery marker can also be included if present during the scan; the lock directory is not in EXCLUDED_DIRS and its owner.json is an ordinary file.
- The Owner project-archive route calls buildRecursiveEarthProjectZip() and returns the ZIP after Owner authentication. The project archive documentation/runbook says live runtime/session state is excluded, but this exclusion is not implemented in the inspected projectArchive.ts.

### Root cause and impact

The ZIP builder uses a custom recursive walker and explicit denylist, but the denylist was not updated when the dedicated SessionRepository was introduced. The .gitignore rule does not protect the custom ZIP walker because it never reads .gitignore.

The Owner ZIP can therefore contain the default live authentication-session file and possibly lock/recovery artifacts. This violates the intended runtime-state exclusion boundary and can disclose sensitive session metadata when the Owner stores or shares the archive. No ZIP was generated in this audit, so actual inclusion was established by code-path analysis, not by inspecting a generated archive.

### Preferred remediation

1. Add exact exclusions for .recursive-earth-sessions.json, .recursive-earth-sessions.json.lock, .recursive-earth-sessions.json.recovery-required, and all known temporary session file patterns.
2. Also resolve RECURSIVE_EARTH_SESSION_FILE at runtime and exclude that file plus its lock/marker/temp companions whenever the configured path is within the archive root. If it is outside the root, record only a non-sensitive exclusion count.
3. Add a centralized runtime-state exclusion registry shared by project ZIP, application backup, export and recovery tooling; do not rely on .gitignore as the security boundary.
4. Make directory exclusions case-insensitive and normalize names/relative paths before applying policy. Preserve .env.example only if explicitly approved.
5. Add an archive manifest that states runtime state, session artifacts, secrets and backup data are excluded, without exposing sensitive absolute paths.
6. Keep the archive Owner-only and require explicit confirmation before generating/downloading it.

### Alternative

Exclude all hidden runtime/session artifacts under a narrowly defined protected-name/pattern policy, and fail the ZIP generation if any recognized auth/session/recovery artifact is found but cannot be safely excluded. Do not silently include an unknown session file.

## Finding RE-241 — ZIP collection has a file replacement race between lstat and readFileSync

### Evidence

- server/projectArchive.ts blob f50a2bcab1b9209ab1675ce4a0ce711e556b9266, lines 96–130: collectProjectFiles() rejects symlinks using Dirent.isSymbolicLink() and lstatSync(), then stores absolutePath and size/mtime for later reading.
- Lines 158–165: buildRecursiveEarthProjectZip() later calls fs.readFileSync(item.absolutePath) by pathname without O_NOFOLLOW or a second file-identity check.
- Collection and reading are separate phases. A local actor able to replace a collected file in a writable directory could swap it for a symlink after lstat and before readFileSync; the later path-based read follows the replacement.
- The archive route is Owner-only, and no race was executed. Exploitability depends on local write access to a scanned directory and platform/filesystem semantics.

### Root cause and impact

The code validates a pathname at collection time but does not bind the later read to the same opened file object. A time-of-check/time-of-use race can cause the ZIP generator to read a different file than the regular file it inspected, potentially including data outside the project root. Path-prefix checks do not prevent replacement of the final path after validation.

### Preferred remediation

1. Open each collected file using no-follow semantics and read through the verified file descriptor/handle, not a second path lookup.
2. Use O_RDONLY|O_NOFOLLOW where supported; fail closed on unsupported platforms unless a verified platform adapter provides equivalent reparse-point protection.
3. fstat the opened handle and compare device/inode/file type/size/mtime to the collected metadata; reject any mismatch.
4. Ensure the project root and scanned directories are not writable by untrusted principals, and use safe directory-handle-relative operations where supported.
5. Recheck file size while reading and enforce per-file and total byte ceilings on actual bytes read, not only the earlier lstat size.
6. Never follow directory symlinks or junctions; preserve the existing no-symlink policy.

### Alternative

Create the archive from an immutable, permission-restricted snapshot or repository worktree after verifying that it contains no symlinks and no runtime state. This adds a snapshot step and storage cost but reduces live-tree races. It still requires explicit exclusion rules.

## Verification

Use only a disposable temporary project tree:
- Place a fake .recursive-earth-sessions.json, lock directory/owner.json and recovery marker in the root; assert none appears in ZIP entries.
- Place a fake .recursive-earth-state file, .env, .env.example, backups and nested backup folders; assert policy matches approved exclusions.
- Place a symlink to an external sentinel secret; assert it is never read or included.
- Deterministically replace a regular file with a symlink between collection and read; assert ZIP creation fails closed and external sentinel bytes never appear.
- Test case-variant backup directory names, nested symlink/junctions, hardlinks, FIFOs/devices, path separator variants and configured session path both inside and outside root.
- Test file growth after lstat, file-count and total-byte limits, UTF-8 paths and ZIP central-directory consistency.
- Verify generated manifest and archive hash match the exact included files.
- Assert all source files and existing backups remain unchanged.

## Approval and status

**Owner approval required:** archive exclusion policy, project ZIP behavior, configured session-path handling, no-follow platform adapters and any snapshotting approach. No ZIP should be generated from a live tree until these controls are verified.

**Status:** RE-240 default session-file inclusion confirmed by static path analysis; RE-241 conditional TOCTOU risk identified; no ZIP generated; no runtime race test executed; preferred and alternative remediation designed; not independently verified. No project file, session, backup, key, database, permission or deployment changed.

**Exact next action:** Owner review of runtime-state exclusion and handle-based file-read requirements. After approval, add disposable archive tests first and verify the session file/marker/lock artifacts are absent before any Owner archive is generated.
