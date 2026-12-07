# Innovation Engine — Cycle 245: receipt signing-key lifecycle

## Finding
The earlier receipt model authenticated storage receipts using a static trusted-key map without key identifiers, validity windows, rotation overlap, or revocation state. This could leave an expired or withdrawn signing key trusted indefinitely.

## Scope
This is isolated prototype/documentation work. No production runtime, database/Supabase, deployment, permissions, credentials, backups, protected roots/descendants, or canonical progress ledger are changed.

## Reference-model controls
- Each receipt includes a key ID, and the key ID is covered by the canonical signed payload.
- A trusted key record binds key ID to issuer, test secret, validity start/end, and revocation state.
- Verification rejects unknown key IDs, issuer/key mismatches, not-yet-valid keys, expired keys, and revoked keys.
- An injected clock enables deterministic validity-boundary tests.
- Old and new keys may overlap during a bounded rotation window; retirement is modelled by expiry or revocation.

## Verification
The source and tests are committed on this isolated branch. The test suite now contains 24 test methods, including signed key-ID binding, key validity, revocation, and successful verification under both old and new keys during rotation overlap. This is not a passing test result: GitHub Actions execution must complete successfully before the cycle can be considered verified. Application regression checks are separate and do not prove provider durability or production readiness.

## Limitations
This is an in-memory reference model using HMAC test secrets. It does not implement asymmetric issuer signatures, hardware-backed key storage, certificate chains, secure key distribution, revocation publication/consistency, compromise recovery, provider immutability, or independent physical-durability proof. Production design must specify protected trust roots, asymmetric algorithms, key rotation/revocation distribution, clock-skew policy, historical-receipt semantics after revocation, and independent object/version read-back.

## Acceptance criteria
1. Isolated prototype CI passes all tests.
2. Key ID and issuer are cryptographically bound to each receipt.
3. Unknown, not-yet-valid, expired, and revoked keys are rejected.
4. Rotation overlap permits only keys inside their validity window and not revoked.
5. Production integration remains blocked pending independent security review, threat modelling, provider contract review, and explicit Owner authorization.

## Outstanding remediation register carried forward
- Durable serializable transaction for lease/fence, anti-rollback high-water, generation, and manifest pointer.
- Independent storage-provider confirmation of exact immutable object/version, digest, size, and retention.
- Provider-level immutable version guarantees and read-back.
- Durable replicated commit authority and crash/quorum/split-brain/replay/restore testing.
- Production identity binding and receipt ACLs.
- Express error-boundary CI remediation (RE-240).
- Offline queue account ownership and cross-account replay (RE-241).
- RE-143 and RE-144, retaining original evidence and acceptance criteria.
- Production asymmetric issuer trust, key distribution, rotation, revocation, and compromise recovery.

## CI verification — 2026-12-07
GitHub Actions push run `47852684136` completed successfully on commit `69336bbdb6664cd7293532d17a60315ed1fa0b6f`: **24 tests, 0 failures, 0 errors**. This verifies the isolated HMAC/in-memory key-lifecycle reference model only. It does not verify production asymmetric signing, protected key custody, revocation distribution, provider durability or production readiness.

## Next action
Complete independent review of key lifecycle and receipt semantics, compare provider/trust-root options, and retain production blockers. Do not merge or integrate without explicit Owner approval.
