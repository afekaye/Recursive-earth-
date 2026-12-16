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

## Implementation update — partial code fix landed

Implemented in `server/backupManager.ts` and tested in `tests/backupManagerFaultInjection.test.ts`:

- The manifest archive filename must equal the canonical `${backupId}.json.gz`.
- The archive is opened with `O_NOFOLLOW`; if that flag is unavailable, verification fails closed.
- The opened descriptor must identify a regular file.
- Descriptor metadata (device, inode, size, modification time and change time) is compared before and after reading, and the read length must match the final descriptor size.
- The verifier hashes and decompresses the bytes read from that descriptor.
- `readVerifiedBackupState()` now consumes the parsed state produced by that same verification operation. It no longer reopens the archive pathname after verification.
- Regression tests cover a canonical archive path replaced with a symlink to a valid outside archive, a directory at the canonical archive path, and a non-canonical traversal filename.

Exact-head CI passed on `6ccd59e4787d8ee24cc87d96ef0070d82a16ec70`:
- Workflow `49913672482`: four jobs succeeded.
- Workflow `49913672492`: typecheck-and-build succeeded.
- Total: five successful jobs.

### Remaining limitations — not qualified as complete

- The archive is still read into memory without a local compressed-size ceiling; decompression still uses `gunzipSync` without a local output ceiling. Resource-exhaustion hardening remains open.
- `O_NOFOLLOW` protects the final archive path component, not a symlinked backup-directory parent. Parent-directory anchoring and descriptor-relative path resolution remain unimplemented.
- A hard link to an outside inode is still a regular file and is not rejected by this change.
- Before/after metadata comparison narrows mutation races but is not a cryptographic filesystem snapshot guarantee against a privileged concurrent writer.
- The manifest itself is still read and later updated by pathname; immutable manifest generations and safe manifest file identity remain separate work.
- Windows and macOS behavior has not been independently qualified. Unsupported no-follow semantics fail closed; no cross-platform guarantee is claimed.
- No full backup/restore atomicity, state+journal pairing, retention evidence holds, or production recovery readiness is established.

## Acceptance evidence

- Exact source commit and platform/filesystem recorded.
- Regression tests pass on each claimed supported platform.
- Tests demonstrate descriptor identity continuity from hash through decompression/parse.
- Negative tests demonstrate no symlink target read and no path escape.
- Independent security review confirms the threat model and race handling.
- No platform is declared qualified solely because the tests pass on Linux.

Until these gates are met, local backup verification is not a sufficient file-identity guarantee for hostile or concurrently mutable backup directories. This gate does not authorize changes to encrypted backup v1 semantics, paired state+journal restore, retention policy, or production recovery workflows.


## Local archive resource ceilings — implemented; exact-head CI verified

At branch commit `531abfb0f75da16347aee72153ce03eb6af640cd`, local backup creation and verification gained shared resource ceilings:

- Maximum decompressed local state: 128 MiB. This aligns with the existing encrypted-import plaintext ceiling (`MAX_IMPORT_PLAINTEXT_BYTES`).
- Maximum compressed local archive: 129 MiB, allowing 1 MiB above the state ceiling for gzip framing/overhead and incompressible payloads.
- Local archive reads check the opened descriptor size before reading, then read in bounded 64 KiB chunks with a cumulative byte ceiling.
- Local decompression uses Node's `maxOutputLength` with the 128 MiB ceiling.
- New backup creation rejects serialized state or gzip archives above the same limits before publishing either file.

This is an explicit compatibility boundary: a local backup whose serialized state exceeds 128 MiB is rejected at creation, and a legacy local archive above 129 MiB or expanding beyond 128 MiB is rejected by this verifier. The encrypted-import ceiling is a defensible existing project limit, not evidence that all historical local backups fit it. A read-only inventory of retained archives and representative maximum-size states remains required before release.

Regression tests cover a sparse archive above the compressed ceiling and a gzip payload expanding one byte beyond the decompressed ceiling. On live PR head `174eedc995bcfd8e9c8369571c75b6d16581905a`, exact-head CI completed successfully:
- Workflow `49918048665`: typecheck-and-build passed; its steps included the existing hardening regression tests.
- Workflow `49918048706`: all four jobs passed, including persistence/authorization tests, canonical application/server TypeScript, server/test TypeScript, and production build.
- Total: five successful jobs across both workflows.

These CI results establish successful execution of the configured checks on that exact source head; they do not establish retained-backup compatibility, filesystem durability, parent-directory anchoring, or platform qualification. No historical archive was modified or migrated.

At branch commit `531abfb0f75da16347aee72153ce03eb6af640cd`, local backup creation and verification now share explicit resource ceilings:

- Maximum decompressed local state: 128 MiB. This deliberately aligns with the existing encrypted-import plaintext ceiling (`MAX_IMPORT_PLAINTEXT_BYTES`).
- Maximum compressed local archive: 129 MiB, allowing 1 MiB above the state ceiling for gzip framing/overhead and incompressible payloads.
- Local archive reads check the opened descriptor size before reading and then read in bounded 64 KiB chunks with a cumulative byte ceiling. This also prevents a concurrently growing regular file from causing an unbounded one-shot `readFileSync(fd)` allocation.
- Local decompression uses Node's `maxOutputLength` with the 128 MiB ceiling.
- New backup creation rejects a serialized state or gzip archive above the same limits before publishing either file.

This is an explicit compatibility boundary: a local backup whose serialized state exceeds 128 MiB is now rejected at creation, and a legacy local archive above 129 MiB or expanding beyond 128 MiB is not accepted by this verifier. Before treating this as release-ready, inventory actual retained backup sizes and representative maximum-size states. The encrypted import ceiling is a defensible existing project limit, not evidence that all historical local backups fit it.

Regression tests added for a sparse archive above the compressed ceiling and a gzip payload expanding one byte beyond the decompressed ceiling. Exact-head CI and test output are pending. No historical archive was modified or migrated.
