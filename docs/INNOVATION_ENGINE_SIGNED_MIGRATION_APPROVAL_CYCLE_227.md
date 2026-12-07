# Cycle 227 — Signed migration approval verification

**Date:** 7 December 2026  
**Repository:** `afekaye/Recursive-earth-`  
**Branch:** `prototype/cycle-227-signed-migration-approval-2026-12-07`  
**Parent:** Cycle 226 branch head `afdea0ff484a49f386da3e6fbb47868b2bb12f70`  
**Status:** Isolated approval-verification prototype and tests committed to a new sequential draft branch. Not merged or production-integrated.

## Finding and resolution

Cycle 226 left a clear trust boundary: a candidate's unkeyed manifest digest detects unsynchronized edits but cannot prove Owner authorization. A migration must not proceed based only on that digest.

Added a fail-closed receipt-verification contract. The receipt binds:
- Owner ID and exact `owner:<id>` actor;
- key ID and the narrow `apply-migration` scope;
- exact source SHA-256, complete candidate SHA-256, and lease-history digest;
- migration ID and source/target schema versions;
- issue and expiry times with a bounded maximum lifetime;
- a one-time nonce and signature over canonicalized claims.

The verifier checks exact candidate bindings, Owner identity, scope, digest formats, time window, lifetime, signature, and nonce replay. The default verifier denies all. Successful verification consumes the nonce and returns a verification-only result; it has no migration or persistence operation.

## Tests and verification

**17 tests passed, 0 failures, 0 errors.** Covered valid synthetic receipt, default deny, bad signature, source/candidate/lease digest tampering, candidate mutation, Owner/actor mismatch, wrong scope, unknown key, expired/future receipt, excessive lifetime, same-nonce replay, cross-migration nonce replay, missing claims, and schema-version mismatch. Python syntax compilation passed for both new files.

The tests use a synthetic HMAC key only. The prior Cycle 226 parent checkpoint reported 102 combined tests passing; the full parent suite was not re-executed in this cycle, so this report does not claim a 119-test combined regression run.

## Mandatory Fix-or-Solution and security limitations

- **Resolved in prototype:** approval evidence is cryptographically bound to exact migration content and claims; default-deny behavior and replay rejection are tested.
- **Not production-ready:** synthetic HMAC is not production Owner identity. No key custody, rotation, revocation, hardware-backed signing, external transparency anchor, durable nonce storage, or distributed atomic replay protection exists here.
- The in-memory nonce registry is process-local and not safe for concurrent production workers. Production must atomically reserve/consume a nonce in durable shared storage and bind it to the Owner, migration ID, and candidate digest.
- A signed receipt proves authorization only if its signing key is securely governed and the key-to-Owner mapping is independently trusted.
- No production migration, file write, SQL/Supabase operation, cutover, deployment, permission change, backup mutation, protected-root/descendant change, or canonical ledger update occurred.

## Acceptance criteria for a future production implementation

1. Owner-controlled key enrollment, revocation and rotation with audited key-to-Owner identity binding.
2. Strong signature algorithm and protected signing-key custody; no embedded/shared test secrets.
3. Signed manifest externally anchored to an independently controlled append-only evidence store.
4. Durable atomic nonce consumption with concurrency and crash-recovery tests.
5. Explicit separation between approval verification and migration execution; every execution requires a separately authorized action.
6. Independent security review, threat model, negative tests, recovery/rollback rehearsal, and Owner approval before any production use.

## Cycle status

Cycle 227 prototype verification: **17/17 tests passed**; syntax compilation passed. Parent full-suite result remains the Cycle 226 recorded 102/102 and was not rerun. This cycle is submitted for sequential review only; canonical acceptance remains pending PR review/merge and ledger update. No cycle count is added to the canonical 162/500.

## Next task

Cycle 228 should examine receipt revocation and key-rotation evidence, including the race between approval verification and later key revocation. Continue as a read-only/synthetic prototype; do not introduce production key management or migration execution.
