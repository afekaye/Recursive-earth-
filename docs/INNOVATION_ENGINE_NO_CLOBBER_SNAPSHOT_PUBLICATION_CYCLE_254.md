# Cycle 254 — no-clobber immutable snapshot publication

**Date:** 2026-12-07  
**Base:** Cycle 253 branch head `9b2ce9ec455a7eba5343bd9ec86b4370659159eb`  
**Scope:** isolated POSIX prototype and synthetic temporary-directory tests only. This is a draft follow-up, not a production fix or accepted canonical cycle.

## Finding and evidence

Cycle 253 correctly preserves ambiguous snapshots during recovery, but its install path still publishes a new immutable snapshot using `os.replace(snapshot_tmp, snapshot_final)`. The preflight guard checks the transaction marker and temporary files, but does not check whether the final content-addressed destination already exists.

If an orphaned or unowned final snapshot file exists at that destination, `os.replace` silently overwrites it. A second writer or non-cooperating process can also create the destination after preflight, creating a TOCTOU window. This contradicts the prototype's non-destructive evidence-preservation guarantee.

Source blob inspected: `docs/prototypes/durable_snapshot_filesystem.py`, SHA `0d5dcc0f97f6c0670ae0ac77ba68e8f27d66b45a`. Test blob inspected: `docs/prototypes/test_durable_snapshot_filesystem.py`, SHA `e91da6e9d59c9122e1ddfc26e674fa3be74fa446`. Neither suite had a test for a pre-existing final destination.

A temporary-directory reproduction of the exact `os.replace` publication primitive showed an existing artifact's bytes were replaced by the candidate bytes.

## Isolated remedy proposed

- Refuse installation before writing the transaction marker if the final destination already exists; preserve the existing artifact unchanged.
- Replace overwrite-capable publication with same-filesystem atomic no-clobber publication (`os.link` from the fsynced temporary file to the final immutable name). If the destination appears after preflight, the link must fail with `FileExistsError`; convert this to a structured `SnapshotError` and preserve both the raced destination and transaction evidence.
- Fsync the directory after creating the final link, then unlink the temporary name and fsync the directory again.
- If hard-link publication is unsupported by a target filesystem, fail closed and keep the replica quarantined; do not fall back to `os.replace`.

## Regression and acceptance criteria

- Pre-existing destination: install refuses before creating a marker and destination bytes remain byte-for-byte unchanged.
- TOCTOU destination creation after preflight: no-clobber link refuses; raced destination bytes, marker and temp file remain intact.
- Existing crash-injection, manifest commit, historical snapshot preservation and recovery tests remain green.
- Exact branch-head GitHub Actions run executes all tests and strict `py_compile`; inspect logs and final diff.
- Independent review confirms no snapshot or unowned artifact can be overwritten by any install/recovery path.

## Alternatives and dependencies

Alternative: open the final destination with `O_CREAT|O_EXCL` and write/fsync directly, but partial-file recovery and cleanup ownership require additional protocol state. The hard-link approach reuses the already-fsynced temp file and has an atomic no-clobber primitive on supported same-filesystem POSIX filesystems.

Dependencies: POSIX same-filesystem hard-link semantics and directory fsync. Filesystem/mount qualification, cross-process writer fencing and the atomic commit authority remain separate unresolved production requirements (Cycles 238–241).

## Security, data preservation and approval

No production files, user data, database, SQL/Supabase, backups, canonical roots, descendants, credentials, permissions, deployment or release were changed. Only an isolated prototype branch was amended. Production integration still requires independent review and explicit Owner approval. No backups or snapshot artifacts were deleted.

**Status:** isolated code/test correction committed for CI; not independently verified until exact-head CI completes. PR remains Draft/unmerged. Canonical accepted count remains 162/500.
