# Backup archive path and file-identity hardening gate (Agent 1)

Status: source-review finding and acceptance specification only. This document does not modify backup code, restore behavior, routes, permissions, production state, or deployment.

## Source reviewed

- Baseline: `server/backupManager.ts` at main commit `334de7caccfa906218dd23c9cd58f4ea2849d126`.
- Relevant functions: `verifyBackupRestorability()` and `readVerifiedBackupState()`.
- The current verifier applies `path.basename(manifest.archive_filename)` and rejects a name that differs from the supplied value. This blocks ordinary `../` traversal.
- The verifier then uses `existsSync()` and `readFileSync()` on the resulting path. It does not reject a symbolic link or prove that the opened object is a regular file contained in the backup directory.
- `readVerifiedBackupState()` invokes verification and subsequently reopens the archive by pathname for decompression. The verification and consumption are therefore separate path resolutions.

## Finding: basename validation is not file-identity validation

A basename-only check does not prevent a manifest archive name from resolving to a symbolic link inside the backup directory whose target is outside that directory. The current source does not establish a no-follow open or verify the identity/type of the opened file descriptor.

There is also a time-of-check/time-of-use boundary: even if a future verifier performs a path-level check, a pathname can be replaced between verification and the later reopen in `readVerifiedBackupState()`. A successful verification report therefore must not be treated as proof that a later pathname reopen consumes the same bytes.

This is a source-level security finding, not a claim that an exploit has been reproduced in production. Exploitability depends on the local filesystem permissions and who can modify backup-directory entries or manifests.

## Required implementation direction

Before local archives are trusted for automated recovery:

1. Validate the archive filename against the expected canonical filename for the validated backup ID; do not accept arbitrary basenames.
2. Open the archive with a no-follow mechanism where the platform supports it. Fail closed where the required safe-open semantics cannot be provided; document platform-specific behavior rather than silently weakening it.
3. Validate the opened descriptor with `fstat`: require a regular file and enforce the intended file-type and size policy.
4. Hash, decompress, and parse from the same already-opened file identity (or from a private immutable staged copy derived from that descriptor). Do not verify one pathname resolution and later reopen the path for consumption.
5. Treat symbolic links, directories, devices, FIFOs, and other non-regular objects as invalid archives.
6. Keep the manifest untrusted input. A matching digest in a replaceable manifest is an integrity comparison, not authenticity or proof of origin.
7. Preserve evidence on failure. Do not unlink, rewrite, quarantine, or otherwise mutate an unexpected archive object as part of verification.

## Focused regression/qualification cases

- A canonical archive filename that is a symlink to a valid gzip archive outside the backup directory is rejected without reading the target as the archive.
- A symlink to a malformed or oversized target is rejected before decompression.
- A directory or other non-regular filesystem object at the canonical archive path is rejected.
- A race that replaces the archive pathname after descriptor open cannot change the bytes hashed/decompressed by that verification operation.
- The bytes consumed by `readVerifiedBackupState()` are exactly the bytes whose archive digest and decompressed-state digest were verified.
- Unsupported no-follow semantics fail closed or use an explicitly reviewed platform-specific safe alternative.
- All tests use isolated temporary directories, preserve outside-target bytes, and assert that no unexpected file is deleted or modified.

## Acceptance evidence

- Exact source commit and platform/filesystem recorded.
- Regression tests pass on each claimed supported platform.
- Tests demonstrate descriptor identity continuity from hash through decompression/parse.
- Negative tests demonstrate no symlink target read and no path escape.
- Independent security review confirms the threat model and race handling.
- No platform is declared qualified solely because the tests pass on Linux.

Until these gates are met, local backup verification is not a sufficient file-identity guarantee for hostile or concurrently mutable backup directories. This gate does not authorize changes to encrypted backup v1 semantics, paired state+journal restore, retention policy, or production recovery workflows.
