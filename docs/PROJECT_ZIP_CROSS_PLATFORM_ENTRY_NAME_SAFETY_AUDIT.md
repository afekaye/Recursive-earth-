# Project ZIP Entry-Name Cross-Platform Extraction Safety Audit

**Cycle:** 155  
**Scope:** ZIP entry-name construction and cross-platform extraction semantics for POSIX filenames containing backslashes, drive prefixes, control characters and traversal-like strings.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only code inspection. No archive was generated or extracted; no filesystem entry was created.

## Finding RE-242 — ZIP entry names are not normalized against Windows separators or drive/UNC syntax

### Evidence

- server/projectArchive.ts blob f50a2bcab1b9209ab1675ce4a0ce711e556b9266, lines 119–120: relative entry name is created with path.relative(...).split(path.sep).join('/'). On POSIX, path.sep is '/', so a literal backslash inside a valid filename remains in the ZIP entry name.
- Lines 158–164: the ZIP writer writes Buffer.from(item.relativePath, 'utf8') directly into both local-file and central-directory headers. No rejection/normalization of backslash, drive prefix, UNC-like prefix, dot segments or control characters occurs.
- On POSIX, backslash is a legal filename character, so a file named '..\\..\\outside.txt' can remain inside the project root during collection while producing a ZIP entry name that some Windows extraction tools interpret as parent-directory traversal.
- Similarly, filenames containing drive-like or UNC-like backslash syntax may be interpreted differently by Windows extractors than by the POSIX path resolver used during collection.
- The current path containment check protects filesystem collection on the host OS; it does not guarantee that the ZIP entry will remain inside the destination directory when extracted on another OS.
- No archive was generated or extracted in this audit, so no extraction exploit was executed.

### Root cause

The ZIP builder uses host-platform path normalization and assumes forward-slash conversion is sufficient. It does not validate the resulting entry name according to a platform-independent ZIP extraction policy. A POSIX filename can contain backslashes that are treated as path separators by Windows extraction tools.

### Impact

A project file created by a local actor or tool with a traversal-like backslash name could be included in an Owner ZIP. When extracted by a vulnerable or permissive Windows tool, the entry may resolve outside the intended extraction root and overwrite/create an unintended file. This is a conditional cross-platform archive path traversal risk; actual exploitation depends on the recipient's extraction tool and permissions.

## Preferred remediation

1. Define ZIP entry names using a platform-independent POSIX path policy, not host path semantics alone.
2. Reject any relative path containing a backslash, colon/drive-prefix syntax, leading slash, UNC prefix, control character, NUL, empty segment, '.' or '..' segment.
3. Normalize each path to Unicode NFC and detect duplicate/case-folded collisions that may alias on Windows/macOS.
4. Require path.posix.normalize(name) === name and path.posix.isAbsolute(name) === false; independently reject backslashes rather than converting them.
5. Validate every path component and ensure the resulting ZIP name is a safe relative path under the extraction root.
6. If a filename cannot be represented safely, fail the archive generation with a bounded safe error and list only the count/opaque IDs of rejected entries; do not silently rename files.
7. Preserve the original source files unchanged. Do not follow symlinks or include excluded runtime/session artifacts (RE-240/RE-241).

### Alternative

Encode unsafe filename bytes into a reversible, collision-resistant safe component namespace and include a signed mapping manifest. This is more complex and risks changing filenames on restore. For Owner project exports, rejecting unsafe entry names is the safer default.

## Verification

Use a disposable POSIX test directory and create filenames containing:
- '..\\..\\outside.txt' and 'sub\\..\\..\\outside.txt';
- '\\\\server\\share\\payload';
- 'C:relative-drive.txt' and 'C:\\absolute-drive.txt';
- leading backslash, repeated separators and dot segments;
- control characters and Unicode normalization collisions;
- case-only duplicate names and long names.

Assert:
- unsafe names are rejected or encoded according to the approved deterministic policy;
- no ZIP local/central entry name contains backslash, absolute path, drive prefix, UNC syntax, control character or traversal segment;
- every entry resolves inside a simulated extraction root using both POSIX and Windows path semantics;
- duplicate/case-folded collisions are rejected;
- no source file or backup is modified;
- runtime session exclusions and no-follow handle protections remain effective.

No archive generation/extraction should be used against the live project. Run tests only in disposable directories.

## Cross-reference

- RE-240: session repository/lock/marker exclusion.
- RE-241: lstat/readFileSync symlink replacement race.
- RE-242: cross-platform ZIP entry-name traversal; distinct from source-tree containment.

## Approval and status

**Owner approval required:** ZIP naming policy, rejection/encoding behavior and export compatibility changes.

**Status:** entry-name weakness confirmed by source semantics; no archive exploit executed; remediation and alternative designed; no code changes; no runtime tests; not independently verified.

**Exact next action:** Owner review of the strict ZIP entry-name policy. After approval, add disposable POSIX filename tests and verify extraction-root containment on Windows and POSIX before any project archive is generated.
