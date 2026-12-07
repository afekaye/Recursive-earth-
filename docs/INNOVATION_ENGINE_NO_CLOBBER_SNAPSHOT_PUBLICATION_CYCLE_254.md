# Cycle 254 — no-clobber immutable snapshot publication

**Date:** 2026-12-07  
**Base:** Cycle 253 branch head `9b2ce9ec455a7eba5343bd9ec86b4370659159eb`  
**Scope:** isolated POSIX prototype and synthetic temporary-directory tests only. This is a draft follow-up, not a production fix or accepted canonical cycle.

## Finding and evidence

Cycle 253's install path published an immutable snapshot using `os.replace(snapshot_tmp, snapshot_final)`. The preflight guard did not check whether the final content-addressed destination already existed. A pre-existing orphaned/unowned artifact could therefore be overwritten; a destination created after preflight also created a TOCTOU window.

Inspected pre-fix source blob: `docs/prototypes/durable_snapshot_filesystem.py`, SHA `0d5dcc0f97f6c0670ae0ac77ba68e8f27d66b45a`. Inspected pre-fix test blob: `docs/prototypes/test_durable_snapshot_filesystem.py`, SHA `e91da6e9d59c9122e1ddfc26e674fa3be74fa446`. Neither suite covered a pre-existing final destination.

A temporary-directory reproduction of the prior `os.replace` publication primitive confirmed that the existing artifact's bytes were overwritten by the candidate.

## Isolated remedy implemented

- Refuse installation before writing the transaction marker if the final destination already exists.
- Replace overwrite-capable publication with same-filesystem atomic no-clobber publication using `os.link` from the already-fsynced temporary file to the final immutable name.
- If the destination appears after preflight, the link fails with `FileExistsError`; convert this to `SnapshotError` and preserve the raced destination and transaction evidence.
- Fsync the directory after creating the final link, unlink the temporary name, then fsync the directory again.
- Unsupported hard-link semantics fail closed; no fallback to `os.replace`.

## Exact verification

- GitHub Actions PR run `47922644104` on source/test commit `a68601bc7ed45b249314f22ee3dafc19a862734f`: **20 tests passed, 0 failures, 0 errors**.
- Strict `py_compile` passed for both prototype and test modules.
- Regression tests specifically passed for (1) a pre-existing candidate path and (2) a destination created after preflight; both assert that the existing artifact bytes remain unchanged. The TOCTOU test also confirms transaction marker and temporary evidence remain available.
- Existing crash-injection, manifest-commit, historical-snapshot preservation and recovery tests passed.
- Application workflow run `47922644199` completed successfully: persistence/authorization **88 passed, 0 failed, 2 skipped**; server TypeScript validation passed; lint passed; production build passed. These application checks are separate from the 20 prototype tests.
- The current PR head may contain a later documentation-only verification record; the tested source and test files are unchanged from the exact tested commit above.

## Security, data preservation and approval

No production files, user data, database, SQL/Supabase, backups, canonical roots, descendants, credentials, permissions, deployment or release were changed. Only an isolated prototype branch was amended. No snapshot or backup artifacts were deleted or overwritten by the tests.

Production integration still requires explicit Owner approval, independent review, filesystem/mount qualification, cross-process writer fencing, and the separate atomic commit-authority work in Cycles 238–241.

**Status:** isolated prototype correction implemented and exact source/test commit verified. PR remains Draft/unmerged. Not counted in the canonical accepted-cycle tally; canonical accepted count remains 162/500.
