# Cycle 235 — Certified snapshot catch-up and stale-replica rejoin

**Date:** 7 December 2026  
**Branch:** `prototype/cycle-235-replica-catchup-certified-snapshot-2026-12-07`  
**Parent:** Cycle 234 corrected head `567bbd4406e01970d0a8b34f1cea7cf51cdb5b76`  
**Status:** Isolated Python model; replica state and quorum evidence are in-memory test doubles.

## Finding

Cycles 234's quorum model did not yet define how a replica that has been offline, rolled back, or fallen behind may rejoin safely. Allowing a stale replica to vote before it has reconciled to the committed head risks divergent histories and unsafe quorum decisions.

## Prototype resolution

Added a snapshot catch-up model that:
- marks a returning replica non-voting before reconciliation;
- verifies a checkpoint's state digest, epoch/sequence coordinates, distinct-member majority certificate, and exact match to the trusted quorum head;
- rejects snapshots older than the replica's monotonic high-water mark or local state;
- quarantines the replica and keeps it non-voting on any failed validation;
- re-enables voting eligibility only after successful installation of a snapshot exactly matching the trusted quorum head.

The model uses a synthetic voter list and hash digest; it does not cryptographically authenticate voter acknowledgements.

## Verification

**14/14 focused Python tests passed**, 0 failures and 0 errors, against a local reconstruction of the prototype logic and test cases. Python syntax compilation passed for both local files. The committed GitHub files were fetched and reviewed, but the executed local files were not byte-for-byte identical to the fetched blobs; this is not claimed as exact-blob execution.

Coverage includes successful rejoin; no voting while stale; minority, duplicate and unknown voter rejection; state tampering; wrong/ahead/older quorum heads; local rollback/high-water rejection; certificate-coordinate mismatch; quarantine after failure; and membership constraints.

## Mandatory Fix-or-Solution: production requirements

This prototype does not implement durable checkpoints, signed quorum certificates, authenticated voter identities, cryptographic anti-rollback, snapshot streaming, resource-level voter exclusion, or recovery from a partially installed snapshot. The local high-water mark is volatile and therefore cannot protect against a restart/restore that rolls the replica state and high-water mark back together.

Production resolution requires:
1. quorum-signed or consensus-committed checkpoint manifests, with canonical state and log hashes;
2. independently durable anti-rollback metadata for each replica;
3. staged snapshot transfer to a temporary area, full verification, then an atomic/transactional install;
4. voter admission controlled by the consensus membership layer, not a local boolean;
5. incremental log catch-up from the certified snapshot to the latest quorum head before voting;
6. interruption, disk-full, corrupted chunk, replay, restore, and stale-replica chaos tests;
7. independent security review and explicit Owner approval before production integration.

If any evidence is missing or a snapshot does not match the trusted quorum head, keep the replica quarantined and non-voting. Reconcile it from a separately verified quorum checkpoint; never promote it based on its own local claim.

## Safety and status

No production runtime/files, application data, SQL/Supabase, deployments, permissions, keys, backups, protected roots/descendants, or canonical ledger were changed. PR is for sequential review only; canonical accepted count remains **162/500**.
