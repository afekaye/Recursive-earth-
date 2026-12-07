# Cycle 225 — Read-only journal v1-to-v2 migration simulator

**Date:** 7 December 2026  
**Repository:** `afekaye/Recursive-earth-`  
**Branch:** `prototype/cycle-225-v1-v2-migration-simulator-2026-12-07`  
**Parent checkpoint:** Cycle 224 prototype branch head `22ac4a89854edc80bc4b427953d81b360e6f88b7`  
**Cycle status:** Read-only migration simulator implemented, tested, committed and independently re-fetched. No migration was applied. Canonical ledger acceptance is pending sequential review/merge.

## Finding and migration constraint

Version-1 journals preserve only the latest lease per task. They do not contain enough evidence to reconstruct historical lease grants or prove that every past event was authorized by its recorded holder/epoch.

It is unsafe to invent lease history or automatically promote a version-1 journal whose event history cannot be verified. Such a journal must remain preserved in a read-only legacy/quarantine path until adequate evidence and Owner authorization exist.

## Implemented simulator

Created `journal_v2_migration.py`, a pure in-memory simulator that:

1. Validates the source with the strict version-1 journal reader.
2. Records both exact source-byte SHA-256 and canonical semantic SHA-256.
3. Requires independently verifiable append-only lease-history evidence.
4. Checks voter/quorum configuration consistency.
5. Validates every source event against its historical lease grant, holder, epoch and time window.
6. Confirms that the latest historical grant matches every current version-1 lease.
7. Builds a version-2 candidate preserving all version-1 semantic fields and adding the verified lease-history records and migration provenance.
8. Re-validates the complete candidate, source semantic digest and lease-history digest.
9. Marks the result `CANDIDATE_AWAITING_OWNER_APPROVAL`; it never marks it applied.
10. Returns `QUARANTINED_LEGACY_READ_ONLY` with a reason when source or lease evidence is incomplete or invalid.

There is deliberately no apply, write, SQL, database or deployment function in this simulator.

## Files created

| File | Git blob SHA |
|---|---|
| `docs/prototypes/journal_v2_migration.py` | `f050f16a0fc7ffecd522a48fba9aa2d78f6b7bae` |
| `docs/prototypes/test_journal_v2_migration.py` | `9afd8833c3890a22e0f03e6e8da7e5fe7c4c64e9` |

Both files were re-fetched from the branch; their Git blob IDs exactly match the local tested files.

## Exact verification

Runtime: Python 3.13.

Commands:

```text
python3 -m unittest discover -v
python3 -m py_compile innovation_engine_journal_model.py test_innovation_engine_journal_model.py innovation_engine_control_events.py test_innovation_engine_control_events.py lease_history_validator.py test_lease_history_validator.py journal_v2_migration.py test_journal_v2_migration.py
git hash-object journal_v2_migration.py test_journal_v2_migration.py
```

Results:
- Migration simulator tests: **12 passed, 0 failures, 0 errors**.
- Combined tests: **93 passed, 0 failures, 0 errors** (51 task-journal, 13 Owner-control, 17 lease-history and 12 migration).
- Syntax compilation passed for all eight prototype source/test files.
- Exact local Git blob IDs match both independently re-fetched migration files.
- Compare against Cycle 224 parent: exactly two new simulator/test files; 247 additions, zero deletions.

Migration tests cover:
1. Valid source and complete evidence produce an awaiting-approval candidate.
2. Missing evidence preserves the source in read-only quarantine.
3. Invalid source quarantine.
4. Wrong-task lease evidence rejection.
5. Current-lease/evidence mismatch rejection.
6. Event without matching historical lease rejection.
7. Preservation of all version-1 semantic fields.
8. Candidate source tampering detection.
9. Lease-history tampering detection.
10. Invalid migration timestamp quarantine.
11. Missing migration ID quarantine.
12. Rejection of a candidate falsely claiming applied status.

## Mandatory Fix-or-Solution and safety status

- Version-1 to version-2 migration now has a concrete, tested, non-destructive simulation path.
- Legacy data without verified lease evidence remains read-only/quarantined; no historical lease grants are fabricated.
- The candidate is only an in-memory object. No persistent file, production state, database, Supabase, SQL, migration, permission, backup, canonical root, protected descendant, financial record, credential or deployment was changed.
- Owner approval is required before any production migration. Separate implementation, backup/rollback, dual-read validation, cutover and post-migration reconciliation plans are still required.
- The verifier is a synthetic test double; production cryptographic certificate verification and key governance remain unimplemented.
- This simulator does not make version-1 production data safe to upgrade automatically.

## Cycle acceptance

A distinct schema-compatibility and historical-evidence problem was identified and addressed with a read-only migration simulator and 12 deterministic tests. The complete 93-test suite and syntax compilation passed; exact local/remote source/test blobs were independently matched. **Cycle 225 is submitted for sequential review.** The canonical accepted count remains 162/500 until the PR chain is reviewed, merged in order and the canonical ledger is updated.

## Next task

**Cycle 226 — migration rollback and dual-read reconciliation proof.** Extend the simulator to produce a reversible migration manifest, verify byte-for-byte preservation of the original version-1 source, compare v1/v2 task state and event projections, reject divergent balances/IDs/checkpoints/lease state, and define a no-cutover rollback path. Synthetic fixtures only; no production or database changes.
