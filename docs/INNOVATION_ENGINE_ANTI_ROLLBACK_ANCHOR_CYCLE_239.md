# Cycle 239 — independent anti-rollback anchor and restore recovery

**Status:** isolated protocol prototype; draft review only.

## Finding and evidence
Cycle238's epoch record resides on the same filesystem as the data it protects. Restoring an older filesystem image can roll back both the snapshot and its local epoch, allowing a stale writer state to appear current. Advisory file locks do not prevent rollback across restore operations.

## Resolution design
Added `docs/prototypes/independent_anti_rollback_anchor.py` and tests. The protocol requires an independently administered monotonic anchor exposing:
- Read of an anchored tuple: epoch, state digest, and generation.
- Compare-and-advance using the expected generation, exactly-next epoch, and new state digest.
- Conflict detection so stale concurrent writers cannot overwrite a newer anchor.

The gate denies writer admission when the anchor is unavailable, local epoch is behind/ahead, or local state digest differs. It does not provide a local-file fallback.

### Crash ordering and recovery
The anchor may advance before the local manifest commit becomes visible. That creates a recoverable but unavailable intermediate state. The new recovery method permits finalization only if a staged candidate's epoch and digest exactly match the independent anchor. If no candidate matches, recovery is blocked and the replica must be quarantined/restored from a separately trusted checkpoint. The protocol deliberately prefers temporary unavailability over silently accepting rollback.

## Verification
- Tests cover matching state, restored old epoch, local epoch ahead, same-epoch digest mismatch, unavailable anchor, monotonic advance, stale-generation conflict, invalid epoch/digest, corrupt local metadata, anchor-ahead recovery with exact candidate, and mismatch rejection.
- **Local verification:** 12/12 protocol-level tests passed (0 failures, 0 errors) in a reconstructed local harness, including anchor outage, rollback detection, compare-and-advance conflicts, crash recovery matching/mismatch, and malformed advancement receipts. A test defect found during source inspection (missing imports and overly broad exception assertions) was corrected; the suite was rerun with precise exception types and passed. This is not byte-for-byte execution of the committed Git blobs, not independent CI, and not production-anchor verification. Exact-blob execution remains open.
- The memory anchor is only a deterministic test double; it is not durable, independent, or suitable for production.

## Mandatory resolution register
| Finding | State | Credible remedy | Dependencies / acceptance | Next action |
|---|---|---|---|---|
| Filesystem restore rolls back local writer epoch | Solution designed; not production implemented | Anchor epoch+digest in a separate trust/failure domain; CAS generation prevents stale updates | Select remote quorum service or hardware monotonic counter; independent security review; rollback/restore chaos tests | Execute exact-blob tests and compare anchor options |
| Anchor can be ahead after crash before local manifest commit | Recovery protocol designed | Stage candidate durably before advancing anchor; after restart finalize only candidate matching anchored epoch+digest | Crash at each ordering boundary; candidate and anchor verification must be atomic with fenced manifest publication | Add integration-level crash matrix |
| Anchor unavailable | Fail-closed behavior specified | Deny writer admission; allow only safe read-only mode; recover when anchor returns | Availability/SLA and recovery runbook | Define Owner-approved availability policy before production |
| No production anchor implementation exists | Explicit blocker | Remote quorum-backed witness in separate administrative/failure domain; hardware monotonic counter as alternative where supported | Independent service, authenticated channel, key governance, quorum durability, audit retention | Prepare comparison and Owner approval request; no deployment or external service setup now |

## Alternatives
1. **Remote quorum witness (preferred candidate):** authenticated compare-and-advance with replicated durable state, independent operators/failure domain, audited recovery and quorum policy.
2. **Hardware monotonic counter / TPM-backed secure element:** useful for local device identity and anti-rollback, but platform availability, counter wear, backup/replacement, and multi-replica coordination need evaluation.
3. **Consensus log with independently retained checkpoints:** can work if its quorum and recovery domain is genuinely independent from the data filesystem; copying the epoch into another file on the same disk is not an alternative.

## Security and preservation
No local-only fallback is allowed. Anchor outage, stale generation, digest mismatch, or missing matching candidate blocks writer admission. Do not auto-reset or lower the anchor during restore. A restore that requires anchor rollback needs explicit Owner-governed disaster-recovery procedure with independently verified evidence; the normal writer path must never decrease the anchor.

## Scope and governance
Draft branch only. No production runtime/data, SQL/Supabase, deployment, permissions, keys, external service, backup, protected root/descendant, or canonical ledger changed. No merge requested. Canonical accepted progress remains **162/500**.
