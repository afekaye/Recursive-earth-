# Cycle 228 — Approval-key revocation and rotation lifecycle

**Date:** 7 December 2026  
**Repository:** `afekaye/Recursive-earth-`  
**Branch:** `prototype/cycle-228-key-revocation-rotation-race-2026-12-07`  
**Parent:** Cycle 227 head `ff604c5ade82c34c2c8ebfc2c3921f524437897c`  
**Status:** Synthetic, read-only prototype. No production integration or migration execution.

## New finding

Cycle 227's receipt schema bound a key ID but not its key version. If a key identifier were reused or its underlying key rotated, an approval could not prove which trust generation was intended. A second issue is the time-of-check/time-of-use race: a key can be revoked after approval verification but before a migration executor acts.

## Prototype resolution

Added a synthetic append-only key-trust event ledger for enrollment, monotonic key rotation and revocation. The new receipt shape adds a **signed key_version** claim. A successful check issues a short-lived in-memory permit bound to the receipt digest, candidate digest, key ID/version, and the key's latest trust-event sequence/hash.

Immediately before any future execution, the permit must be revalidated. Revocation, rotation, candidate mutation, trust-history tampering, or permit expiry causes rejection. The prototype has no executor and explicitly returns `execution_authorized: false`.

## Verification

**13 tests passed, 0 failures, 0 errors.** Tests cover valid permit issue/revalidation, revocation after issue, rotation after issue, stale receipt after rotation, already-revoked key, signature binding of key version, candidate mutation, permit expiry, nonce replay, trust-history tampering, Owner mismatch and monotonic key versions. Syntax compilation passed for both new files.

## Remaining issue and mandatory alternative

**The TOCTOU race is not fully closed by a standalone revalidation call.** A revocation could still occur in the interval after revalidation and before a separate executor commits. The safe production alternative is a shared transactional authorization fence: the executor must atomically check the current key version/revocation epoch and reserve the migration execution under the same durable transaction or consensus-backed lock that prevents revocation from racing past the commit boundary. If the platform cannot provide that atomicity, execution must remain blocked and require a controlled maintenance window plus explicit Owner authorization. This prototype does not claim either mechanism exists.

## Security boundaries

- Synthetic HMAC keys and in-memory trust/nonce ledgers only; not production cryptography, key custody, identity governance, durable audit, or distributed consensus.
- No key provisioning in a real account, key rotation in production, Owner permission change, migration, persistence, SQL/Supabase write, cutover, deployment, backup change, protected-root/descendant change, or canonical ledger update.
- The trust-event hash chain is unkeyed and can be recomputed by an attacker with write access; production evidence needs authenticated signatures and external anchoring.
- Permit revalidation is evidence only and does not authorize execution.

## Status

Cycle 228's 13 focused tests and syntax checks pass. This cycle is submitted for sequential review only. Canonical acceptance remains 162/500 pending Owner review and sequential PR merges.
