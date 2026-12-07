# Cycle 221 — Immutable checkpoint snapshots and full-prefix recovery validation

**Date:** 7 December 2026  
**Repository:** `afekaye/Recursive-earth-`  
**Branch:** `prototype/cycle-221-checkpoint-history-validation-2026-12-07`  
**Parent checkpoint:** Cycle 220 prototype branch head `e2e6524776ed61348f8d9197c4a7d904a79e0e4d`  
**Cycle status:** Isolated prototype correction implemented, regression-tested, committed and independently re-fetched. Canonical ledger acceptance is pending the preceding Cycle 220 PR and this sequential PR.

## Objective

Resolve R-05: the Cycle 219 innovation journal could ignore stale/ahead checkpoints during restore. Fault injection exposed a second root cause: checkpoint task snapshots shared mutable dictionaries with the live journal, so later task transitions mutated earlier checkpoints without updating their stored state hashes.

## Root causes and evidence

1. `checkpoint()` previously retained direct references to task dictionaries. Later transitions mutated historical checkpoint contents.
2. `restore_json()` only checked the latest checkpoint when its sequence exactly equalled the final event count. Ahead, stale, reordered or intermediate checkpoints could escape verification.
3. Checkpoint sequence values were not comprehensively validated before replay.

## Implemented correction

- `checkpoint()` now deep-copies task snapshots so prior checkpoints remain immutable when live task state changes.
- Restore validates the checkpoint collection type, record shape, integer/non-boolean sequence, monotonic ordering and upper bound against the event count.
- Each checkpoint is validated at its exact replayed event prefix, including version, global sequence, last event hash, materialized task state and SHA-256 state hash.
- Checkpoints at sequence zero are also checked.
- Historical checkpoints that correctly match an earlier event prefix remain valid; they are not incorrectly rejected merely because newer events exist.
- Ahead-of-stream, reordered, malformed, state-divergent, hash-divergent and unprocessed checkpoints fail closed.
- Pause state must be a boolean.
- Existing event replay, lease validation, idempotency and Owner-approval checks remain in place.

## Files modified

| File | Git blob SHA |
|---|---|
| `docs/prototypes/innovation_engine_journal_model.py` | `5fe516aa1c962d22fbdce1260d4e39f9fc762abc` |
| `docs/prototypes/test_innovation_engine_journal_model.py` | `29a406845e845e2d7942fac6b8e2127f1851ebe5` |

Both files were fetched again from the branch and their Git blob IDs exactly matched the local tested files.

## Exact verification

Runtime: Python 3.13.

Commands:

```text
python3 -m unittest discover -v
python3 -m py_compile innovation_engine_journal_model.py test_innovation_engine_journal_model.py innovation_engine_control_events.py test_innovation_engine_control_events.py
git hash-object innovation_engine_journal_model.py test_innovation_engine_journal_model.py innovation_engine_control_events.py test_innovation_engine_control_events.py
sha256sum innovation_engine_journal_model.py test_innovation_engine_journal_model.py innovation_engine_control_events.py test_innovation_engine_control_events.py
```

Results:

- Combined tests: **37 passed, 0 failures, 0 errors** (24 innovation-journal tests and 13 Cycle 220 control-event tests).
- Python syntax compilation: passed for all four prototype source/test files.
- Exact local Git blob IDs match GitHub-re-fetched blobs for the two modified journal files and both Cycle 220 files.
- Git compare against Cycle 220 parent: exactly two existing prototype files modified; 109 additions and 7 deletions; no production files changed.

New checkpoint tests:
1. Snapshot immutability after later task transitions.
2. Validation of every checkpoint at its exact event prefix.
3. Rejection of a checkpoint ahead of a truncated event stream.
4. Rejection of checkpoint state divergence even when the altered checkpoint state hash is recomputed.
5. Rejection of reordered checkpoint history.
6. Acceptance of a valid historical checkpoint preceding the final event.
7. Rejection of boolean checkpoint sequence values.

## Mandatory Fix-or-Solution and safety status

- R-05 now has a verified isolated prototype correction; production durability is not claimed.
- No production source, database, Supabase, SQL, migrations, permissions, backups, canonical roots, protected descendants, financial records, deployment, secrets or external services were changed.
- The checkpoint SHA-256 is an integrity checksum, not a signature or external trust anchor. An attacker able to rewrite both the event stream and every checkpoint can recompute unkeyed hashes. A signed/external checkpoint anchor and durable fsync/read-back storage remain required before production use.
- Checkpoint verification currently reconstructs snapshots while replaying and may require additional memory/time benchmarking for very large journals.
- Cycle 220's verifier interfaces remain test doubles; no cryptographic Owner or quorum verifier has been implemented.
- Production integration remains Owner-approval-gated.

## Cycle acceptance

A distinct defect was reproduced, its two root causes corrected in the isolated prototype, and the full regression suite passed. The exact committed source/test blobs were independently re-fetched and matched local tested blobs. **Cycle 221 is submitted for sequential review.** The canonical accepted count remains 162/500 until the PR chain is merged and the canonical ledger is updated.

## Next task

**Cycle 222 — bounded journal recovery and resource-exhaustion controls.** Inspect and test limits for event count, payload size, checkpoint count, nesting depth, JSON input size and replay work. Reject malformed or oversized journals before excessive memory/CPU use; add deterministic boundary and adversarial tests. Synthetic fixtures only.
