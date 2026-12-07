# Cycle 226 — Dual-read reconciliation and no-cutover rollback proof

**Date:** 7 December 2026  
**Repository:** `afekaye/Recursive-earth-`  
**Branch:** `prototype/cycle-226-dual-read-rollback-proof-2026-12-07`  
**Parent checkpoint:** Cycle 225 prototype branch head `88afb159139eb8198e3461425eb033ac6b13669b`  
**Cycle status:** Read-only dual-read/rollback proof implemented, tested, committed and independently re-fetched. No cutover or persistent migration occurred. Canonical ledger acceptance remains pending sequential review/merge.

## New finding

While building the dual-read review, a provenance gap was found: the version-2 migration candidate's migration ID and status fields were not bound by a digest. A candidate's migration metadata could be altered without invalidating the source semantic hash or lease-history digest.

**Correction:** add a migration-manifest SHA-256 over all migration metadata fields (excluding the manifest-hash field itself), and verify it before accepting a candidate. Tampering with migration ID or status is now rejected.

## Implemented dual-read and rollback proof

Created `journal_v2_dual_read.py`:

- Validates the original v1 source and v2 candidate independently.
- Requires the candidate's exact source-byte digest to match the supplied original v1 bytes.
- Reconstructs the v1 semantic projection from the candidate and compares it with the original source.
- Replays both projections and compares task state, event history, checkpoints, current leases and pause state.
- Produces a review manifest only when all projections match.
- Records source digest, semantic digest, candidate digest, migration ID, rollback mode, dual-read status, no-cutover status and pending Owner approval.
- Verifies rollback by checking the original v1 source bytes against the source digest and returning those exact original bytes unchanged.
- On any mismatch, returns `QUARANTINED_NO_CUTOVER`; no cutover or write occurs.

## Files changed/created

| File | Git blob SHA |
|---|---|
| `docs/prototypes/journal_v2_migration.py` | `a1c6e5b62c091253b138c3dc6f0468d806acae1e` |
| `docs/prototypes/test_journal_v2_migration.py` | `f1b7ec56d12814ddbd9d2fe551f15c2553152f45` |
| `docs/prototypes/journal_v2_dual_read.py` | `ba442b255e97e9ef07adda49d84785e46d3fb47a` |
| `docs/prototypes/test_journal_v2_dual_read.py` | `b55b375b93bd78f2c5d74e6bfa84acfcd2667308` |

All four files were re-fetched from the branch; their Git blob IDs exactly match the local tested files.

## Exact verification

Runtime: Python 3.13.

Commands:

```text
python3 -m unittest discover -v
python3 -m py_compile innovation_engine_journal_model.py test_innovation_engine_journal_model.py innovation_engine_control_events.py test_innovation_engine_control_events.py lease_history_validator.py test_lease_history_validator.py journal_v2_migration.py test_journal_v2_migration.py journal_v2_dual_read.py test_journal_v2_dual_read.py
git hash-object journal_v2_migration.py test_journal_v2_migration.py journal_v2_dual_read.py test_journal_v2_dual_read.py
```

Results:
- Dual-read/rollback tests: **8 passed, 0 failures, 0 errors**.
- Migration tests: **13 passed, 0 failures, 0 errors**.
- Combined tests: **102 passed, 0 failures, 0 errors** (51 journal, 13 Owner-control, 17 lease-history, 13 migration, 8 dual-read).
- Syntax compilation passed for all ten prototype source/test files.
- Exact local Git blob IDs match all four independently re-fetched files.
- Compare against Cycle 225 parent: two new files and two migration files modified; 180 additions, 1 deletion; no production files changed.

## Mandatory Fix-or-Solution and safety status

- Migration provenance metadata is now integrity-bound in the isolated simulator.
- Dual-read projection and rollback checks are validated in synthetic fixtures.
- The original v1 source remains unchanged; rollback means discard the in-memory candidate and continue with the original v1 bytes.
- No file/database/Supabase/SQL write, production migration, cutover, permission change, backup change, canonical-root or protected-descendant change, financial operation, credential use or deployment occurred.
- This is not a production dual-read rollout or actual backup/restore. A production cutover still requires Owner approval, a separately verified backup, signed evidence, durable rollback media, measured dual-read operation, concurrency/write fencing, and a controlled cutover/abort plan.
- The migration-manifest hash is unkeyed SHA-256. It detects accidental or unsynchronized metadata edits, but an attacker able to rewrite the candidate can recompute it. A signed Owner approval and externally anchored manifest digest are still required for trust.
- The synthetic verifier remains a test double.

## Cycle acceptance

A distinct migration-provenance integrity weakness was found and corrected. The dual-read and rollback simulator was implemented with eight new tests; the migration regression suite and full 102-test combined suite passed. Syntax compilation and exact local/remote blob checks passed. **Cycle 226 is submitted for sequential review.** The canonical accepted count remains 162/500 until the sequential PR chain is merged and the canonical ledger is updated.

## Next task

**Cycle 227 — signed migration approval and externally anchored manifest verification design.** Specify a fail-closed Owner approval verifier contract binding the exact source digest, candidate digest, lease-history digest, migration ID, schema versions, expiry, scope and one-time nonce. Prototype verification interfaces with deny-all defaults and tamper/replay/expiry tests using synthetic keys only. No production key management or migration execution.
