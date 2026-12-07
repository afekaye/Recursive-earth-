# Cycle 236 — Crash-safe staged snapshot installation

**Date:** 7 December 2026  
**Branch:** `prototype/cycle-236-crash-safe-snapshot-install-2026-12-07`  
**Parent:** Cycle 235 head `2594af4718cd3ae56a0fb0403bc31cf027594618`  
**Status:** Isolated Python state-machine simulator; storage and atomic pointer are in-memory test doubles.

## Finding

Cycle 235 defined how a stale replica may validate a checkpoint before rejoining, but not how to install a large snapshot safely if the process stops during transfer, verification, pointer replacement, or final commit. A partially restored snapshot must never become the active committed state or vote.

## Prototype resolution

Added a staged installation state machine:
1. Persist a transaction marker and retain the previous committed bytes/manifest.
2. Stream ordered chunks into an isolated staging area, checking each chunk digest.
3. Verify exact chunk count, total byte length, whole-state digest, canonical serialization and manifest digest.
4. Mark the candidate VERIFIED before swapping the active pointer.
5. Atomically swap the active bytes/manifest in the simulator, then separately commit the new manifest and clear staging.

Recovery behavior:
- interrupted STAGING or VERIFIED candidates are discarded while the previous committed snapshot remains active;
- a SWAPPED candidate is finalized only if its bytes, digest, sequence and head hash still match the verified marker;
- if the swapped candidate is corrupt but the previous committed snapshot is independently re-verifiable, restore the previous snapshot;
- if neither candidate nor previous committed state can be proven, quarantine the installer.

A second install is blocked while a transaction is pending. Sequence rollback, chunk reorder, incomplete chunk sets, digest mismatch and marker corruption are rejected.

## Verification

**16/16 focused Python tests passed**, 0 failures and 0 errors. Python syntax compilation passed for both files.

The exact committed file contents were fetched and executed locally:
- model blob: `c719ea5c0f8e5aa3458bad332708bd9172d83dcc`
- test blob: `efb343f4ce74c39c428fe703383a66550f6c29e6`

The suite covers normal installation, crash during chunk staging, crash after verification, crash after active-pointer swap, restart recovery, incomplete/out-of-order chunks, tampered manifest/chunks, concurrent install blocking, rollback to previous committed state, quarantine when previous state cannot be proven, sequence rollback and unknown recovery phases.

## Mandatory Fix-or-Solution: production requirements

This is not proof of disk durability or real atomic filesystem/database replacement. The store, marker and pointer are in-memory objects. It does not implement fsync ordering, durable write-ahead logging, filesystem rename semantics, encryption/authentication, signed quorum certificates, independent anti-rollback state, or actual replica voting admission.

Production resolution requires:
1. durable write-ahead transaction markers and staged snapshot files on the target storage;
2. explicit fsync/file and parent-directory flush ordering for every phase;
3. verified atomic pointer/manifest replacement on the selected filesystem or transactional storage engine;
4. signed quorum checkpoint manifests and an independently durable monotonic high-water mark;
5. crash/power-loss testing at every write/flush/rename boundary, including disk-full and torn metadata;
6. startup recovery that keeps the replica non-voting until the consensus layer independently confirms the installed state and incremental log catch-up;
7. independent review and explicit Owner approval before integration.

If durable atomic replacement cannot be demonstrated, do not attempt in-place restoration. Keep the replica non-voting, preserve both old and candidate evidence, quarantine the target, and restore from a separately verified checkpoint under Owner supervision.

## Safety and status

No production runtime/files, application data, SQL/Supabase, deployments, permissions, keys, backups, protected roots/descendants, or canonical ledger were changed. PR is for sequential review only; canonical accepted count remains **162/500**.
