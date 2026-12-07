# Cycle 234 — Quorum witness, split-brain prevention and leader failover

**Date:** 7 December 2026  
**Branch:** `prototype/cycle-234-witness-quorum-failover-2026-12-07`  
**Parent:** Cycle 233 verification-addendum commit `f1a08a15d735444b9f9295790c1062e8978d70d7`  
**Status:** Isolated Python model; all replicas and clocks are in-memory test doubles.

## Finding

Cycles 232–233 modeled an independent witness and a two-phase append protocol, but did not establish how multiple witness nodes agree during network partitions, how conflicting leaders are fenced, or how a new leader safely takes over after lease expiry. A single witness instance would remain a single failure domain and could not prove split-brain resistance.

## Prototype resolution

Added a fixed-membership quorum witness model:
- requires at least three unique voters and uses a strict majority quorum;
- each voter persists an immutable per-sequence proposal promise in the model and rejects a conflicting digest for the same sequence;
- proposal certificates bind sequence, leader epoch, proposal digest and distinct voter acknowledgements;
- commit and history verification require matching evidence from a quorum;
- leader leases require a majority, increasing fencing epochs, and prevent a different holder from taking over while the old lease is still live on a quorum;
- minority partitions cannot create a quorum certificate;
- a new leader can continue the hash-linked sequence after the previous lease expires;
- stale leader epochs and tampered certificates are rejected.

## Verification

**17/17 focused Python tests passed**, 0 failures and 0 errors, against a local reconstruction of the updated prototype logic and test cases. Python syntax compilation passed for the local prototype/test files. The committed GitHub files were fetched and reviewed; the executed local files were not byte-for-byte identical to the fetched blobs, so this is not claimed as exact-blob execution. Coverage includes majority/minority partitions, conflicting leader views sharing replica state, retry after minority preparation, quorum membership, lease expiry and takeover, stale epochs, expired-leader rejection, wrong-holder rejection, live-lease-quorum loss, certificate tampering, and history verification.

## Additional finding and correction

Review identified that the first prototype revision checked the leader epoch but did not re-check the holder identity, expiry time, and live lease quorum on every proposal. That could allow a stale holder to submit after its lease expired if no replacement leader had yet been elected. The model now requires the holder identity and logical time on each proposal, checks the lease expiry, and independently confirms a live lease quorum. Tests cover expired leaders, impostor holders, and loss of the live lease quorum. This is a prototype correction, not proof of real clock or distributed lease safety.

## Mandatory Fix-or-Solution: production requirements

This is not a production consensus algorithm or durable replicated implementation. It uses shared in-memory objects and a caller-supplied logical clock. It does not prove network fault behavior, durable voter promises, Byzantine resistance, cryptographic certificate authenticity, clock drift bounds, quorum reconfiguration safety, or partial-commit recovery.

Production resolution requires selection and independent review of a proven consensus implementation (rather than promoting this prototype), durable quorum-backed voter state, authenticated node identities and signed quorum certificates, monotonic fencing tokens enforced by every protected resource, safe membership reconfiguration, lease/clock assumptions or lease-free consensus, and chaos testing for partitions, process crashes, delayed/reordered messages, stale replicas, and recovery. Until that work is complete and explicitly Owner-approved, production witness changes and migration execution remain disabled.

If quorum or leadership cannot be established, the safe alternative is fail-closed read-only operation; do not elect a leader from a minority or accept competing histories. Recover only from a verified quorum snapshot/checkpoint with an auditable Owner-approved procedure.

## Safety and status

No production runtime/files, application data, SQL/Supabase, deployments, permissions, keys, backups, protected roots/descendants, or canonical ledger were changed. PR is for sequential review only; canonical accepted count remains **162/500**.
