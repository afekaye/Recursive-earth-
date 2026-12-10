# Cycle 285 — quorum witness lease input validation

**Status:** isolated prototype correction; production consensus remains unavailable and unauthorized.

## Finding

The Cycle 234 in-memory quorum witness model did not validate lease epoch, holder, logical clock or duration before changing replica lease state. In particular, non-finite values such as an infinite duration could create a lease that never expires; a non-integer/unbounded epoch could poison future leadership transitions; malformed holder/clock values could create inconsistent model state.

This is a defect in the research prototype, not evidence of a production Recursive Earth consensus deployment.

## Correction

- Require epoch to be a positive bounded integer (signed 64-bit range).
- Require a non-empty string holder.
- Require non-negative finite logical time and positive finite duration.
- Require computed lease expiry to remain finite and strictly greater than current time.
- Validate these inputs at both cluster and individual replica boundaries before any lease-state mutation.
- Validate proposal epoch/clock inputs and refuse sequence rollover beyond the bounded sequence range.
- Add adversarial tests for NaN, positive infinity, negative time, zero duration, boolean/fractional/oversized epochs, empty holder and expiry overflow.
- Preserve the existing in-memory/test-only and no-production boundary.

## Verification

Await exact-head GitHub Actions. Required checks: focused Python test suite, Python syntax compilation and repository verification workflow. No passing result is claimed until the exact head completes.

## Limitations and production path

The model remains in-memory, uses caller-supplied logical time, and has no authenticated voter identities, durable promises, signed certificates, production clock guarantees, network transport or independently qualified commit storage. Input validation does not turn it into a production consensus service.

Production still requires a reviewed consensus implementation with durable voter promises, authenticated certificates, clock/lease bounds, atomic fencing at the real commit boundary, membership reconfiguration safety, durable recovery and chaos/failover qualification. On quorum loss or uncertainty, remain read-only.

No production runtime/data, SQL/Supabase, deployment, permissions, keys, backups, protected roots/descendants, canonical ledger or external infrastructure changed.
