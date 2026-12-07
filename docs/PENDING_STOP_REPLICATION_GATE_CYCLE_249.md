# Cycle 249 — Pending emergency-stop replication gate

**Date:** 7 December 2026  
**Repository:** afekaye/Recursive-earth-  
**Branch:** prototype/cycle-249-pending-stop-replication-gate-2026-12-07  
**Base:** Cycle 246 prototype branch ce5e2223afcce00522e4107ad5490622d3fa129b  
**Status:** Isolated prototype implemented; CI verification pending. Not production-integrated and not counted in the canonical accepted-cycle tally.

## 1. Finding and root cause

Cycle 220 permits a locally recorded emergency-stop event when quorum is unavailable and labels it PENDING_REPLICATION. The event correctly latches the prototype as paused/stopped. However, the existing clear path only checks that health and quorum are available at the time of CLEAR_EMERGENCY_STOP; it does not prove that the exact pending stop event has since been replicated and acknowledged by quorum.

Consequently, quorum availability alone could permit a clear even when the stop event itself had never reached the quorum. The existing Cycle 220 tests reject clear while quorum is still unavailable, but do not test the distinct case where quorum returns while the stop event remains unreplicated.

This is a prototype-level safety gap. It is not evidence of a production incident; the control-event model is not production-integrated.

## 2. Evidence

- Cycle 220 model: docs/prototypes/innovation_engine_control_events.py, Git blob 927222b69e1b03dd1e8e72437a323d42e4fa07db.
- Cycle 220 tests: docs/prototypes/test_innovation_engine_control_events.py, Git blob 3fa9905ef24d27dbd1f223cd312cf9ed15aa0420.
- Cycle 220 report explicitly states that a local emergency stop is pending replication and production must reconcile it before any resume.
- Cycle 220 tests verify that clear fails while quorum is unavailable, but do not verify that clear remains blocked after quorum returns until the exact stop event has a replication receipt.
- The Cycle 246 branch still contains the unchanged Cycle 220 control-event model and tests.

## 3. Remediation implemented in the isolated prototype

New files:

| File | Purpose |
|---|---|
| docs/prototypes/pending_stop_replication_gate.py | Adapter requiring a verifiable, exact-event quorum replication receipt before clearing a locally pending emergency stop |
| docs/prototypes/test_pending_stop_replication_gate.py | Deterministic regression tests |
| tests/pendingStopReplicationGate.test.ts | Runs the Python regression suite from the repository's existing test command |
| .github/workflows/prototype-security-tests.yml | Adds the new isolated test to the prototype workflow |

The adapter:
- Derives pending stops from the immutable control-event stream and confirmed-replication receipts.
- Rejects all further control actions while a stop is pending replication.
- Requires a receipt bound to the exact stop event sequence, event hash, and control-chain head.
- Hash-chains replication receipts and verifies them again during restart replay.
- Requires the subsequent clear certificate to bind both the exact pending-stop hash and the exact replication-receipt hash.
- Rejects a clear that bypassed the gate during replay, even if the underlying base journal accepted it.
- Uses a deny-all replication verifier by default.
- Preserves the existing Cycle 220 control model without modifying production application code.

## 4. Alternatives

1. Preferred: retain the pending-stop latch and require a cryptographically verified quorum receipt for the exact event before clear/resume.
2. Conservative fallback: if replication cannot be proven, keep the stop latched and require Owner/security review; do not infer replication from connectivity or quorum availability alone.
3. Not acceptable: automatically clear when quorum returns, replay a stop without its event hash, or treat a locally pending stop as quorum committed.

## 5. Dependencies and approval

Prototype dependencies are limited to the existing isolated Cycle 220 Python model and synthetic test verifiers.

Production integration would require:
- The shared three-layer journal's real quorum certificate format and verifier.
- Durable local emergency-stop persistence and immediate local worker fencing.
- A replicated receipt bound to the exact stop event, chain head, membership/epoch and commit sequence.
- Recovery logic that reconciles pending stops before any clear/resume.
- Independent fault-injection and partition tests.

No Owner approval is needed for this isolated synthetic prototype. Separate explicit Owner approval is required before production integration, shared journal/schema changes, infrastructure changes, permissions, or deployment.

## 6. Security and data-preservation implications

- Synthetic data only.
- No production secrets, Owner credentials, database, Supabase, SQL, wallet, financial record, backup, canonical root, descendant, permission or deployment is accessed or changed.
- Failure to verify replication leaves the stop latched; it never grants authority or resumes work.
- Replication receipts are test evidence, not real cryptographic proof until a trusted production verifier is implemented.

## 7. Verification plan and acceptance criteria

The suite must prove:
1. Quorum availability alone cannot clear an unreplicated stop.
2. Resume and other control actions remain blocked while replication is pending.
3. A receipt for the wrong event hash or sequence is rejected.
4. A valid receipt is bound to the exact stop hash and chain head.
5. Clear must reference the exact receipt hash.
6. Restart preserves pending status and rejects bypassed clears.
7. Tampered receipts, duplicate receipts and invalid certificates are rejected.
8. A genuinely quorum-committed stop does not require a local pending-replication receipt.
9. The default replication verifier denies confirmation.
10. Duplicate emergency-stop events and control-chain changes while the stop is active are rejected during replay.
11. Boolean and malformed replication receipt metadata are rejected.
12. Existing application tests, type validation and build remain green.

Initial status: implementation committed to the isolated branch; repository CI has not yet been observed for this branch. No test is claimed passed until the actual run result is inspected.

## 8. Cycle acceptance status

- Finding: identified and investigated.
- Root cause: confirmed by source and missing regression case.
- Solution: implemented as an isolated adapter and regression suite.
- Owner approval: not required for this prototype; production integration remains approval-gated.
- Tests: pending CI.
- Independent verification: pending exact branch re-fetch and CI result.
- Canonical accepted-cycle count: unchanged at 162/500 until review/merge and ledger update.
