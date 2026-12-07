# Cycle 224 — Append-only lease history and fencing validation prototype

**Date:** 7 December 2026  
**Repository:** `afekaye/Recursive-earth-`  
**Branch:** `prototype/cycle-224-lease-history-validation-2026-12-07`  
**Parent checkpoint:** Cycle 223 prototype branch head `43a9f62aa49a51ac7ef370a3f2e43e9852b0ed2c`  
**Cycle status:** Companion prototype implemented, tested, committed and independently re-fetched. It demonstrates a credible lease-history remedy but is not integrated into the task journal. Canonical ledger acceptance is pending sequential review/merge.

## Finding and root cause

The current isolated task journal stores only the latest lease per task. Lease grants replace the previous entry, and task events carry a layer and epoch but do not reference a verifiable append-only lease-grant history. On restore, event schema validation checks that the layer is a configured member and the epoch is a positive integer, but it cannot prove that the event was actually authorized by a lease issued to that holder at that time.

This leaves a gap between event metadata validation and historical fencing authorization.

## Implemented companion solution

Created an isolated `LeaseHistoryLedger` with:

- Append-only, globally sequenced lease-grant records.
- Per-record intent hash, previous-record hash and record hash.
- Exact task ID, holder, fencing epoch, issue/expiry interval, certificate ID and acknowledgement list.
- Strictly increasing per-task fencing epochs.
- Quorum membership, uniqueness, threshold and holder-in-quorum validation.
- Explicit `LeaseCertificateVerifier` interface with a deny-all default.
- Event-to-lease validation by task, holder, epoch and event timestamp.
- Historical lease rotation handling: an old lease may validate events before the next lease's issue time, but cannot authorize events at or after that rotation.
- Export/replay validation of the full lease-history chain and each certificate.
- Defensive copies so caller mutation of grant inputs or returned records cannot mutate stored history.

## Files created

| File | Git blob SHA |
|---|---|
| `docs/prototypes/lease_history_validator.py` | `e99985fa15eac343bcfe33bb85904e1b224985dc` |
| `docs/prototypes/test_lease_history_validator.py` | `c213cf949fb7a8a8398eddc6973a0d9cf6cf2e31` |

Both files were re-fetched from the branch and their Git blob IDs exactly match the local tested files.

## Exact verification

Runtime: Python 3.13.

Commands:

```text
python3 -m unittest discover -v
python3 -m py_compile innovation_engine_journal_model.py test_innovation_engine_journal_model.py innovation_engine_control_events.py test_innovation_engine_control_events.py lease_history_validator.py test_lease_history_validator.py
git hash-object lease_history_validator.py test_lease_history_validator.py
```

Results:
- Lease-history tests: **17 passed, 0 failures, 0 errors**.
- Combined prototype tests: **81 passed, 0 failures, 0 errors** (51 task-journal, 13 Owner-control and 17 lease-history).
- Syntax compilation passed for all six prototype source/test files.
- Exact local Git blob IDs match both independently re-fetched lease-history files.
- Compare against Cycle 223 parent: exactly two new companion prototype files; 293 additions, zero deletions.

New lease-history tests cover:
1. Valid grant and event reference.
2. Strictly increasing fencing epochs.
3. Duplicate acknowledgements.
4. Unknown quorum members.
5. Holder absent from acknowledgements.
6. Invalid certificate.
7. Deny-all verifier default.
8. Event without a matching lease.
9. Wrong event epoch or layer.
10. Event before issue or after expiry.
11. Rotation fencing while preserving prior valid events.
12. Export/restore of a multi-epoch history.
13. Tampered record rejection.
14. Reordered lease sequence rejection.
15. Defensive-copy/record immutability.
16. Boolean version rejection.
17. Invalid event reference types.

## Mandatory Fix-or-Solution and safety status

- The historical lease/fencing gap now has a tested isolated solution path. The existing Cycle 223 task-journal model is not yet wired to this companion ledger, so its event authorization is **not** marked fixed.
- No production source, database, Supabase, SQL, migrations, permissions, backups, canonical roots, protected descendants, financial records, credentials, deployment or external service was changed.
- The verifier is a test double; a real signed quorum certificate verifier, trust-root management, key rotation and revocation remain unimplemented.
- A production integration requires an explicit versioned journal-schema migration to preserve lease-grant history without silently upgrading old version-1 journals. A migration must be additive, read-only validated before activation, and preserve existing events/checkpoints.
- Production event commit must validate the lease at the authoritative append boundary, not only during a later read/restore.
- No distributed consensus, durable fsync, production fencing or HA guarantee is claimed.

## Cycle acceptance

A distinct historical lease authorization gap was identified and addressed with a concrete companion prototype and 17 deterministic tests. The full 81-test suite and syntax compilation passed; exact committed files were independently re-fetched and matched local tested blobs. **Cycle 224 is submitted for sequential review.** The canonical accepted count remains 162/500 until the PR chain is merged and the canonical ledger is updated.

## Next task

**Cycle 225 — design and validate a versioned journal-v2 migration path for lease history.** Specify version-1 read-only import/quarantine behavior, version-2 root and lease-history schema, event lease-reference rules, deterministic migration evidence, rollback/backup preservation, mixed-version rejection and Owner approval gates. Build a migration simulator using synthetic v1/v2 fixtures only. No production migration, SQL or database change.
