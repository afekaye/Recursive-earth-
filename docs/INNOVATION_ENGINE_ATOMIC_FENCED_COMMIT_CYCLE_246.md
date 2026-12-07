# Innovation Engine — Cycle 246: signed receipt issuance-time semantics

## Finding
Cycle 245 introduced key validity windows but checked whether the key was valid at verification time. A storage receipt issued while a key was valid could therefore become unverifiable merely because that key later expired, even when the receipt's retention promise remained active. Conversely, without a signed issuance timestamp, the verifier could not establish whether a receipt was created inside the key's authorized signing interval.

## Resolution in the reference model
- Add `issued_at` to the storage durability receipt and include it in the canonical signed payload.
- Validate that `issued_at` is an integer (not bool), is not in the future, and falls within the signing key's half-open validity interval `[valid_from, valid_until)`.
- Continue rejecting revoked keys. Expiry alone prevents new receipts but does not invalidate a previously issued receipt whose signed timestamp was within the key's validity interval.
- Retain the independent current-time retention check: `retained_until` must still meet the minimum remaining retention period at verification time.

## Verification status
The source and tests are isolated on this branch. Five regression cases were added for:
1. Historical receipt verification after key expiry.
2. Rejection of receipts issued after key expiry.
3. Rejection of future-dated issuance timestamps.
4. Rejection of boolean timestamps.
5. Cryptographic binding of issuance time.

**Verified test result:** GitHub Actions run #8 on exact code/test head `0ea0e3e8b399b55587437055f8a1770e9bd737dc` completed successfully: 29 tests, 0 failures, 0 errors. The first two attempts exposed incomplete positional test fixtures; those failures were corrected and the subsequent exact-head run passed all 29 tests. The final documentation-only commit does not alter the tested source or tests. This verifies the prototype suite only, not production durability or provider integration.

## Security qualification
A signed `issued_at` value is not, by itself, trusted proof of time if the issuer's signing key is compromised. Production use requires a trustworthy timestamp source or independently verifiable timestamping, clock-skew policy, protected signing keys, revocation publication and historical-receipt semantics. This model deliberately continues to reject all receipts signed by a revoked key; it does not attempt to distinguish compromise-before-issuance from revocation-after-issuance.

## Scope and safety
Prototype and documentation only. No production runtime, database/Supabase, deployment, permissions, credentials, backups, protected roots/descendants, or canonical progress ledger changed.

## Acceptance criteria
1. Every receipt signs an issuance timestamp.
2. The timestamp is validated against the key's validity window and current verifier time.
3. Expiry does not invalidate an otherwise valid historical receipt before its retention deadline.
4. Post-expiry, future-dated, malformed, and tampered timestamps are rejected.
5. Isolated CI passes the complete suite and independent review confirms the time and revocation semantics.
6. Production integration remains blocked pending explicit Owner authorization and the trust/timestamp controls above.

## Boundary-test follow-up
An additional independent review checked the half-open signing-key interval `[valid_from, valid_until)`. Two tests now exercise the exact start boundary (accepted) and exact end boundary (rejected), with the end-boundary test using a verifier clock after the key expiry to isolate the interval check. GitHub Actions run `47855805136` completed successfully on exact source/test commit `1c1e02774449b559772f66e9e88deef0dfab933d`: **31 tests, 0 failures, 0 errors**. This includes the two exact-boundary tests; the earlier 29-test result is superseded for current verification.

## Outstanding remediation register carried forward
- Durable serializable transaction for lease/fence, anti-rollback high-water, generation, and manifest pointer.
- Independent storage-provider confirmation of exact immutable object/version, digest, size, and retention.
- Provider-level immutable version guarantees and read-back.
- Durable replicated commit authority and crash/quorum/split-brain/replay/restore testing.
- Production identity binding and receipt ACLs.
- Production asymmetric issuer trust, key distribution, rotation, revocation, timestamp trust, and compromise recovery.
- RE-240 — Express error-boundary remediation: implemented in a separate draft identity/session PR with successful CI evidence at its inspected head; integration and Owner review remain pending.
- RE-241 — offline queue account ownership and cross-account replay: open; original source/evidence and exact acceptance criteria must be re-inspected before remediation.
- RE-143 and RE-144: preserve original evidence and acceptance criteria; do not infer closure.

## Next action
Independently review historical receipt and revocation semantics, compare trusted timestamp options, and obtain explicit Owner approval before any integration. Do not merge or integrate without explicit Owner approval.
