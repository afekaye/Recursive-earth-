# Cycle 286 — replica catch-up must bind trusted writer epoch

**Status:** isolated prototype correction; no production integration.

## Finding

Cycle 235's replica catch-up proof compared the candidate checkpoint's sequence and head hash with the trusted quorum head, but the trusted head did not carry an epoch. The replica's voting-eligibility check likewise compared only sequence and head hash. A replica could therefore appear current for the same state head while retaining a stale writer epoch, and a candidate checkpoint's epoch was not anchored to the trusted quorum head.

This weakens the model's fencing/anti-rollback contract. It is a prototype defect, not evidence of a production replica.

## Correction

- Add current epoch to the trusted quorum-head coordinates.
- Bind checkpoint epoch, sequence and head hash to that exact trusted head.
- Track current and highest-seen epoch on each replica.
- Reject epoch rollback below replica high-water mark.
- Require voting eligibility to match sequence, state head and writer epoch.
- Validate checkpoint coordinate types/ranges and canonical state before install.
- Reject malformed certificates and ensure malformed/non-canonical checkpoint input quarantines the replica and leaves it non-voting.
- Add regression tests for mismatched epoch, missing trusted epoch, stale replica epoch, epoch rollback, malformed certificate, non-canonical state and invalid checkpoint coordinates.

## Verification

Await exact-head GitHub Actions: Python syntax compilation, focused replica-catch-up unit tests and repository verification suite. No pass is claimed until exact-head checks complete.

## Production blockers

The model still uses in-memory replicas and caller-supplied voter IDs/certificates. It does not authenticate quorum certificates, persist epoch high-water marks, prove independent failure domains or implement a durable production consensus service. Production integration requires independently reviewed authenticated quorum authority, durable anti-rollback, crash-safe installation and Owner approval.

No production state, SQL/Supabase, backups, keys, credentials, permissions, external infrastructure, deployment, canonical roots or protected descendants changed.

## CI correction note

The first exact-head CI run found two test-harness errors, not failures of the new epoch-binding assertions: the legacy minority/unknown-voter tests attempted to construct invalid certificates through `build_certificate()`, which correctly rejects those certificates before installation. The tests were corrected to construct malformed certificate data directly and exercise the `install_checkpoint()` verifier boundary. The final exact-head run must pass before Cycle 286 is accepted.
