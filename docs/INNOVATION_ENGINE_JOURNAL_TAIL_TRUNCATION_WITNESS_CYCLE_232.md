# Cycle 232 — External high-water witness for journal-tail integrity

**Date:** 7 December 2026  
**Branch:** `prototype/cycle-232-journal-tail-truncation-witness-2026-12-07`  
**Parent:** Cycle 231 corrected head `f30dbc087444f00cddd9e4d5700f66ab95253d02`  
**Status:** Isolated Python prototype; in-memory store and witness test doubles only.

## Finding

Cycle 231 safely truncates an incomplete final frame. However, a fully committed journal tail that is later deleted or rolled back can look like a valid shorter journal unless recovery has an independent record of the last committed sequence and byte boundary. A local checksum/hash chain alone cannot detect deletion of the newest complete suffix if the attacker or failure removes the suffix intact.

## Prototype resolution

Added an independent monotonic high-water witness containing sequence, committed byte length and final-frame digest. The journal:
- binds each frame to a monotonically increasing sequence and previous-frame digest;
- advances the witness with compare-and-swap semantics only after a complete frame write;
- permits truncation of an incomplete tail only when it starts exactly at the externally witnessed byte boundary;
- quarantines if the journal is shorter than the witness, a complete frame exists beyond the witness, sequence/hash links disagree, the witnessed final digest differs, or a full frame is corrupt;
- rejects stale witness writers and refuses appends after quarantine.

A crash after a complete frame but before witness advancement is treated as an unanchored complete frame and quarantined for explicit reconciliation; it is not silently accepted or discarded.

## Verification

**14/14 focused Python tests passed**, 0 failures and 0 errors. Coverage includes normal replay; partial header, payload and checksum tails; preserving a committed prefix; complete-but-unanchored frames; committed tail truncation; anchor sequence/hash mismatch; full-frame corruption; stale-writer CAS; invalid witness advancement; frame reordering; and empty state.

Python syntax compilation passed for both prototype files.

## Mandatory Fix-or-Solution: production requirements

The witness is currently an in-memory object and is not independent durable evidence. Production needs a separately protected trust domain (for example, a transactional quorum-backed metadata store or independently administered append-only checkpoint service), with:
1. durable monotonic sequence/byte-length/hash updates and compare-and-swap;
2. an explicit protocol for the crash window between journal flush and witness advancement;
3. authenticated witness reads/writes and anti-rollback protection;
4. tested quorum loss, stale replicas, witness restore, key rotation, split-brain, and recovery reconciliation;
5. independent security review and explicit Owner approval before production integration.

If an independent durable witness cannot be guaranteed, the safe alternative is to keep the journal read-only on any ambiguous tail, compare against a separately verified backup/checkpoint, and require Owner-supervised recovery. Do not silently accept a shorter journal.

## Safety and status

No production runtime/files, application data, SQL/Supabase, deployments, permissions, keys, backups, protected roots/descendants, or canonical ledger were changed. PR is for sequential review only; canonical accepted count remains **162/500**.
