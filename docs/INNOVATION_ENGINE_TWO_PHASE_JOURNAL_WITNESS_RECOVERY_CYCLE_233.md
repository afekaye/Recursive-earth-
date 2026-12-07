# Cycle 233 — Two-phase witness/journal recovery protocol

**Date:** 7 December 2026  
**Branch:** `prototype/cycle-233-two-phase-journal-witness-recovery-2026-12-07`  
**Parent:** Cycle 232 head `01a5110cfc4c7217a30e962e20440f27a8c70ad1`  
**Status:** Isolated Python protocol simulator; in-memory journal and witness only.

## Finding

Cycle 232 detected an unanchored complete frame after a crash between writing the journal and advancing the external high-water witness. It correctly failed closed, but left a recoverable ambiguity requiring manual reconciliation. A protocol is needed to make the crash window explicit without treating incomplete data as committed.

## Prototype resolution

Introduced a two-phase witness transition:
1. **PREPARE:** the witness reserves the next sequence, exact resulting byte length and expected complete-frame digest before journal bytes are written.
2. **WRITE:** the journal appends the framed record.
3. **COMMIT:** after the complete frame is present, the witness atomically promotes the pending reservation to the committed high-water mark.

Recovery verifies the committed prefix first. For a pending reservation:
- no bytes or a partial frame at the reserved suffix is truncated back to the committed boundary and the reservation is aborted;
- a complete frame matching the exact prepared digest, sequence and previous hash is promoted to committed;
- corrupt, semantically mismatched, or extra bytes quarantine the journal.

A pending reservation blocks new appends until recovery resolves it. Recovery is repeatable after an abort or promotion.

## Verification

**14/14 focused Python tests passed**, 0 failures and 0 errors. Tests cover normal replay; crash after prepare; partial header, payload and checksum; complete frame before commit; prepared-frame corruption; extra bytes; unprepared bytes; committed-prefix loss; pending-operation blocking; repeated recovery; and witness transition guards.

Python syntax compilation passed for both prototype files.

## Mandatory Fix-or-Solution: production requirements

The two-phase witness is an in-memory test double and does not establish distributed durability or atomicity. Production must implement PREPARE and COMMIT in an independently durable, authenticated trust domain; define quorum and lease behavior; guarantee compare-and-swap and anti-rollback; coordinate journal fsync/flush with witness transitions; and test host/power failure, network partitions, stale replicas, failover, and witness restoration. The recovery policy must be independently reviewed and Owner-approved before integration.

If no durable external witness can be made trustworthy, keep the journal read-only on any pending or ambiguous transaction and reconcile from a separately verified backup/checkpoint under Owner supervision. Do not infer commitment from journal bytes alone.

## Safety and status

No production runtime/files, application data, SQL/Supabase, deployments, permissions, keys, backups, protected roots/descendants, or canonical ledger were changed. PR is for sequential review only; canonical accepted count remains **162/500**.
