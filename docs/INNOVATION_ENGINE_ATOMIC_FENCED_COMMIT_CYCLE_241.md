# Cycle 241 — atomic fenced commit authority reference model

**Status:** reference model only; no production adapter.

## Finding
Cycle240's coordinator still used separate writer-fence assertions, anchor compare-and-advance, and manifest publication callbacks. A time-of-check/time-of-use race remains unless the final storage authority validates fencing and updates high-water state plus manifest pointer in one atomic transaction.

## Resolution model
Added:
- docs/prototypes/atomic_fenced_commit_authority.py
- docs/prototypes/test_atomic_fenced_commit_authority.py

The reference model represents one serializable commit authority holding:
- Active writer lease epoch/token.
- Monotonic generation and anti-rollback epoch.
- Current state digest and manifest version.
- Idempotency receipts.

Within one critical section it validates current writer lease, expected generation/version/current digest, durable-candidate attestation, next epoch, and digest shape, then atomically updates generation, epoch, digest, and manifest version. Stale lease, revoked lease, stale expected state, unconfirmed candidate, and invalid epoch are denied. Idempotent retries return the original receipt only while the caller still holds the active lease.

## Verification
- **10/10 protocol-level tests passed** (0 failures, 0 errors) in a reconstructed local harness.
- Covered atomic state transition, replaced/revoked writer lease, stale generation, non-durable candidate, invalid epoch/digest, idempotent retry, idempotency-key misuse, revoked-writer receipt replay, and a two-thread race where exactly one writer wins.
- During review, found and corrected an authorization flaw: the initial model returned an idempotent receipt before checking the caller's current lease. Lease validation now precedes receipt lookup; a regression test verifies revoked writers cannot replay receipts.
- Qualification: local harness reconstructed from committed source, not byte-for-byte Git-blob execution. No independent CI, database, consensus service, or production persistence validation.

## Mandatory resolution register
| Finding | Outcome | Remaining blocker | Acceptance criteria | Next action |
|---|---|---|---|---|
| TOCTOU between writer validation and manifest publication | Single serializable authority model demonstrates the required atomic boundary | Real consensus/database transaction not selected or integrated | Lease/fence, high-water epoch, generation and manifest pointer updated in one durable serializable transaction | Compare supported transactional backends and prepare Owner review |
| Candidate durability is caller-attested in model | Required boolean gate is explicit | Production authority must verify immutable object receipt/digest itself, not trust caller boolean | Signed/storage-issued durability receipt bound to candidate digest and retention | Design object-store receipt protocol |
| Model state is in-memory | Test-only model, not a durable solution | Durable replicated commit authority and recovery | Crash/restart, quorum loss, split-brain, replay and restore tests | Implement only after Owner approval and chosen backend |
| Idempotent receipt replay by revoked writer | Fixed and regression-tested | Production identity/token binding and receipt access policy | Revoked principal cannot commit or read protected receipt | Include in authorization test matrix |

## Credible implementation paths
1. **Preferred:** a quorum-backed transactional commit service where lease state, anti-rollback high-water mark, idempotency record, and manifest pointer are in one serializable transaction. Immutable candidate object is staged and independently verified before transaction; transaction validates its digest and durable receipt.
2. **Alternative:** a transactional database with serializable compare-and-swap and strict RLS/service-role boundary, combined with immutable object storage and an authenticated object-durability receipt. The database transaction must be the sole authority for epoch and pointer.
3. If neither can meet quorum durability and recovery requirements, keep the writer path disabled/read-only and quarantine uncertain state.

Owner approval is required before selecting/configuring an external backend, changing Supabase schema or policies, creating service credentials, or integrating production writes. No such changes were made.

## Scope and governance
Draft branch only. No production runtime/data, SQL/Supabase, deployment, permissions, keys, external services, backups, protected roots/descendants, or canonical ledger changed. No merge requested. Canonical accepted progress remains **162/500**.
