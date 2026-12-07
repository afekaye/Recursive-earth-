# Cycle 222 — Bounded journal recovery and resource-exhaustion controls

**Date:** 7 December 2026  
**Repository:** `afekaye/Recursive-earth-`  
**Branch:** `prototype/cycle-222-bounded-journal-recovery-2026-12-07`  
**Parent checkpoint:** Cycle 221 prototype branch head `086ab76a12da4703dca7726175b72ce227d9b78d`  
**Cycle status:** Isolated prototype correction implemented, regression-tested, committed and independently re-fetched. Canonical ledger acceptance remains pending the sequential PR chain.

## Objective and finding

The isolated journal's JSON recovery previously parsed an unbounded input string and replayed unbounded event/checkpoint collections. It did not impose explicit payload, event, checkpoint, task or nesting budgets. This creates a resource-exhaustion risk if journal content is malformed or hostile.

## Implemented prototype limits

| Resource | Limit |
|---|---:|
| Serialized journal input/export | 16 MiB |
| JSON nesting depth | 32 |
| Events | 10,000 |
| Checkpoints | 256 |
| Tasks | 2,000 |
| Serialized event | 128 KiB |
| Event payload | 64 KiB |
| Serialized checkpoint | 1 MiB |

These are conservative prototype defaults, not production capacity commitments. Production values require representative workload measurement and Owner-approved operational sizing.

## Implemented controls

- Reject non-text input and oversized UTF-8 journal strings before JSON parsing.
- Scan JSON nesting depth before parser invocation; reject excessive nesting and malformed structural balance.
- Convert JSON parser recursion/syntax failures into explicit journal validation errors.
- Enforce event/checkpoint collection limits before replay.
- Bound individual event, payload and checkpoint sizes.
- Enforce task-count limits during task creation, checkpoint validation and recovery.
- Bound checkpoint creation, event append and journal export.
- Preserve idempotent retries at the event limit by checking already-committed operation receipts before rejecting new appends.
- Ensure failed limit checks do not partially append events or checkpoints.
- Keep all existing checkpoint-prefix validation and Owner/lease/replay controls.

## Files modified

| File | Git blob SHA |
|---|---|
| `docs/prototypes/innovation_engine_journal_model.py` | `233d1473e8f551676b9713053479f14e748ea27c` |
| `docs/prototypes/test_innovation_engine_journal_model.py` | `6c4a5b063658f5d1853a335062a9c078fa9b6772` |

Both committed files were re-fetched from this branch; their Git blob IDs exactly match the local tested files.

## Exact verification

Runtime: Python 3.13.

Commands:

```text
python3 -m unittest discover -v
python3 -m py_compile innovation_engine_journal_model.py test_innovation_engine_journal_model.py innovation_engine_control_events.py test_innovation_engine_control_events.py
git hash-object innovation_engine_journal_model.py test_innovation_engine_journal_model.py innovation_engine_control_events.py test_innovation_engine_control_events.py
sha256sum innovation_engine_journal_model.py test_innovation_engine_journal_model.py
```

Results:

- Combined tests: **48 passed, 0 failures, 0 errors** (35 innovation-journal tests and 13 Cycle 220 control-event tests).
- Syntax compilation: passed for all four prototype source/test files.
- Exact local Git blob IDs match GitHub-re-fetched blobs for both modified journal files and both Cycle 220 files.
- Git compare against Cycle 221 parent: exactly two prototype files modified; 156 additions and 2 deletions; no production files changed.

New bounded-recovery tests cover:
1. Input byte limit before parsing.
2. Excessive JSON nesting.
3. Event-count limit.
4. Checkpoint-count limit.
5. Event-payload size limit.
6. Event-record size limit.
7. Checkpoint size limit.
8. Task-count limit.
9. Append/checkpoint limits without partial writes.
10. Idempotent retry still returning its prior receipt at the event limit.
11. Export-size limit.

## Mandatory Fix-or-Solution and safety status

- The unbounded recovery/resource-consumption weakness now has a concrete isolated prototype remedy and deterministic boundary tests.
- No production code, database, Supabase, SQL, migrations, permissions, backups, canonical roots, protected descendants, financial records, credentials, deployment or external service was changed.
- The byte/depth/count limits have not been benchmarked against real Recursive Earth production workloads. Too-low limits could reject legitimate large histories; too-high limits weaken resource protection. Before production use, benchmark representative maximum histories, define back-pressure/compaction/archive strategy, and approve capacity targets.
- The pre-parse scanner is a bounded structural guard, not a replacement for a strict JSON parser or schema validator. The complete input-size cap remains the primary memory ceiling.
- No production persistence, fsync, streaming parser, incremental replay, compaction or distributed journal behavior is claimed.

## Cycle acceptance

A distinct resource-exhaustion weakness was identified and addressed in the isolated prototype. Eleven new deterministic boundary tests and the full 48-test combined suite passed. Syntax compilation passed; exact local/remote Git blob identities were verified. **Cycle 222 is submitted for sequential review.** The canonical accepted-cycle count remains 162/500 until the PR chain is reviewed, merged in order and reflected in the canonical ledger.

## Next task

**Cycle 223 — recovery schema and malformed-record hardening.** Inspect and test exact field/type/range validation for journal root metadata, voter membership/quorum, leases, events, payload keys, task IDs, operation/idempotency IDs and checkpoint records. Reject booleans masquerading as integers, missing/unknown fields where version 1 requires a closed schema, malformed identifiers and inconsistent pause/lease state. Preserve explicit forward-version handling. Synthetic data only.
