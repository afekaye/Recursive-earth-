# Cycle 231 — Framed journal and torn-write recovery

**Date:** 7 December 2026  
**Branch:** `prototype/cycle-231-framed-journal-torn-write-recovery-2026-12-07`  
**Parent:** Cycle 230 corrected head `3b8096b719292f40c867356f499660989520e1d5`  
**Status:** Isolated Python prototype; in-memory byte-store test double only.

## Finding

Cycle 230 modeled authorization intent/commit recovery but assumed an append operation produced a complete journal event. A process or host failure can interrupt writes between the frame header, payload and integrity trailer. Recovery must distinguish a torn final append from corruption in a complete frame, preserve prior valid records, and fail closed when integrity cannot be established.

## Prototype resolution

Added a length-prefixed frame format with:
- fixed magic/version marker and bounded payload length (1 MiB maximum);
- canonical JSON object payload;
- SHA-256 integrity trailer covering header and payload;
- recovery that truncates only an incomplete final frame, preserving all earlier complete frames;
- quarantine on invalid magic, impossible length, full-frame checksum mismatch, invalid/non-canonical JSON, or non-object records;
- append disabled once the journal is quarantined.

The byte store deliberately simulates write interruption at boundaries; it is not represented as a real durable filesystem implementation.

## Verification

**16/16 focused Python tests passed**, 0 failures and 0 errors. Tests cover complete multi-record replay; crash after partial/full header, partial/full payload and partial checksum; valid checksum; torn second frame preserving the first; middle-frame corruption; invalid magic; oversized lengths; invalid JSON; non-object payload; quarantine blocking append; size bounds; and empty-store recovery.

Python syntax compilation passed for both prototype files.

## Mandatory Fix-or-Solution: production requirements

The prototype cannot establish fsync ordering, atomic sector writes, storage-controller cache behavior, filesystem journaling, power-loss guarantees, multi-process coordination, replication, or recovery after real host failure. Production resolution requires:
1. select a storage engine/filesystem with documented durability guarantees and explicit flush/fsync behavior;
2. implement framed or transactional records with bounded lengths, checksums, monotonic sequence numbers, and durable commit markers;
3. define the exact recovery policy for a torn final record versus corruption in the middle of the log;
4. test real process termination, host reboot, disk-full, short writes, failed flushes, bit rot, restore, and replica failover;
5. ensure recovery itself is idempotent and auditable, and never silently discards a complete but invalid record;
6. obtain independent review and explicit Owner approval before production integration.

If those durability guarantees cannot be proven, keep the production journal in read-only/quarantined mode and require a verified backup plus manual Owner-supervised recovery. That is containment, not a substitute for durable storage.

## Safety and status

No production files, application runtime, databases, SQL/Supabase, deployments, permissions, keys, backups, protected roots/descendants, or canonical ledger were changed. PR is for sequential review only; canonical accepted count remains **162/500**.
