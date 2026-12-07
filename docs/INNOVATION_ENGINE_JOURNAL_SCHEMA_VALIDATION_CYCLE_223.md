# Cycle 223 — Strict journal schema and metadata validation

**Date:** 7 December 2026  
**Repository:** `afekaye/Recursive-earth-`  
**Branch:** `prototype/cycle-223-journal-schema-validation-2026-12-07`  
**Parent checkpoint:** Cycle 222 prototype branch head `860868a359fb796375bf12321299332589b32bdc`  
**Cycle status:** Isolated prototype correction implemented, regression-tested, committed and independently re-fetched. Canonical ledger acceptance remains pending sequential review/merge.

## Objective and findings

Cycle 222 bounded the amount of input and replay work, but inspection showed remaining type/schema weaknesses:
- Python booleans can pass integer comparisons (`True == 1`).
- Root metadata and event records accepted unknown or missing fields.
- Malformed voter and lease records could cause ambiguous behavior or uncaught type errors.
- Event `request_hash` was stored inside the event hash but was not independently recomputed from the request fields.
- Event states, actor/layer identifiers and timestamps lacked a complete strict contract.

## Implemented corrections

**Journal root**
- Require the exact version-1 root field set.
- Validate version, voter list, uniqueness, non-empty bounded voter IDs, quorum integer/range, lease object and boolean pause state.
- Reject booleans masquerading as integer versions/quorum values.

**Events**
- Require the exact version-1 event field set.
- Validate integer/non-boolean version, global sequence, per-task sequence and fencing epoch.
- Validate bounded task, operation, idempotency and actor identifiers.
- Require the execution layer to be a configured voter.
- Validate finite numeric timestamps; reject booleans and NaN/infinity.
- Validate source/target state types and allowed transitions.
- Validate lowercase 64-character SHA-256 fields.
- Recompute `request_hash` from task ID, target state, payload and actor, independently of the event hash.
- Require task-creation payloads to have exactly the required fields and valid identifier/hash values.

**Leases and checkpoints**
- Require exact lease field sets, known task and holder, positive non-boolean fencing epoch, finite positive expiry, bounded certificate ID and unique string acknowledgements satisfying quorum.
- Preserve exact checkpoint field validation and prefix/state verification.

## Files modified

| File | Git blob SHA |
|---|---|
| `docs/prototypes/innovation_engine_journal_model.py` | `9c9683eb6e13cc4f4f5b3691c27b59e6f45f4047` |
| `docs/prototypes/test_innovation_engine_journal_model.py` | `9ace7ba2c6e9eb8403fa95d2a000ffffb757bc38` |

Both files were re-fetched from the branch; their Git blob IDs exactly match the local tested files.

## Exact verification

Runtime: Python 3.13.

Commands:

```text
python3 -m unittest discover -v
python3 -m py_compile innovation_engine_journal_model.py test_innovation_engine_journal_model.py innovation_engine_control_events.py test_innovation_engine_control_events.py
git hash-object innovation_engine_journal_model.py test_innovation_engine_journal_model.py innovation_engine_control_events.py test_innovation_engine_control_events.py
```

Results:
- Combined tests: **64 passed, 0 failures, 0 errors** (51 innovation-journal tests and 13 Cycle 220 control-event tests).
- Syntax compilation passed for all four prototype source/test files.
- Local Git blob IDs match the GitHub-re-fetched files.
- Compare against Cycle 222 parent: exactly two prototype files modified; 193 additions, 17 deletions; no production files changed.

New schema/adversarial tests cover:
1. Unknown root fields.
2. Missing root fields.
3. Boolean quorum.
4. Duplicate voter identities.
5. Boolean lease epoch.
6. Non-string lease acknowledgement.
7. Unknown event field.
8. Boolean global sequence.
9. Boolean event epoch.
10. Event layer outside voter membership.
11. Non-finite event timestamp.
12. Request-hash tampering with the event hash recomputed.
13. Extra task-creation payload field.
14. Unknown checkpoint field.
15. Non-boolean pause state.
16. Non-string task state.

## Mandatory Fix-or-Solution and safety status

- Strict version-1 schema and metadata weaknesses now have an isolated prototype correction and deterministic regression coverage.
- No production code, database, Supabase, SQL, migrations, permissions, backups, canonical roots, protected descendants, financial records, credentials, deployment or external service was changed.
- This is a closed version-1 prototype schema. Future schema evolution must use an explicit versioned migration/decoder; do not silently accept unknown fields or auto-upgrade historical journals.
- The model still uses unkeyed SHA-256 integrity checks and stub Owner-approval/quorum mechanisms. It is not production authentication, signed provenance, durable storage or distributed consensus.
- Production integration remains separately Owner-approval-gated.

## Cycle acceptance

A distinct schema/type validation weakness was identified and addressed in the isolated prototype. Sixteen new deterministic adversarial tests and the full 64-test combined suite passed. Syntax compilation and exact local/remote blob verification passed. **Cycle 223 is submitted for sequential review.** The canonical accepted count remains 162/500 until the sequential PR chain is merged and the canonical ledger is updated.

## Next task

**Cycle 224 — lease and task-state consistency validation.** Verify that every event's lease epoch/holder is consistent with the event layer and the lease history available in the journal; validate event transition actors, task creation provenance, and that stored lease state cannot be attached to an unrelated task. Define how historical lease rotations are represented without invalidating legitimate earlier events. Add stale-holder, epoch rollback, missing lease, foreign task lease, expired active lease and replay-after-rotation tests. Synthetic data only.
