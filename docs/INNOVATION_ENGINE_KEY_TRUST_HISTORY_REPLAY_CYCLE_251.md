# Recursive Earth — Cycle 251: key-trust history replay and state-projection verification

Date: 2026-12-07  
Base: `7c7f39f73d4352db0222a1393e7a7e2aa789fc63` (Cycle 228 prototype head)  
Branch: `prototype/cycle-251-key-trust-history-state-replay-2026-12-07`  
Scope: isolated synthetic key-trust ledger, regression tests and documentation only.

## Finding and root cause

Cycle 228 `SyntheticKeyTrustLedger.verify_history()` verified only event sequence, previous hash and event hash. It did not replay KEY_ENROLLED / KEY_ROTATED / KEY_REVOKED transitions and compare the reconstructed state to the mutable `self.keys` projection. Consequently, the hash chain could be valid while current key owner, version, status or event coordinates diverged from the history. An attacker able to alter the projection could affect permit decisions without invalidating the history hash chain.

## Resolution implemented

- Verify exact event schema, sequence type/value, owner/key identifiers, version type/range, previous hash and event digest.
- Replay KEY_ENROLLED, KEY_ROTATED and KEY_REVOKED transitions from an empty genesis projection.
- Reject duplicate enrollment, unknown event types, rotation after revocation, owner mismatch, non-monotonic versions and revocation-version mismatch.
- Reconstruct per-key owner, version, status, latest event sequence and event hash.
- Compare the complete reconstructed projection with the live key-state map; any divergence fails closed.
- Added regressions for valid transition replay, status/owner/version/coordinate projection tampering, and semantic event tampering even when the attacker recomputes the unkeyed event hash.

## Security qualification

The ledger and hash chain remain synthetic and in-memory. An unkeyed hash chain can be recomputed by an attacker with write access to the entire event history and projection. This correction detects inconsistent history/projection and illegal transitions; it does not provide authenticity, protected key custody, durable storage, external anchoring or distributed consensus. Production needs signed events, protected key custody, external or independently protected checkpoint anchoring, durable atomic persistence and a reviewed authorization fence.

## Verification status

The original Cycle 228 prototype had 13 tests and CI evidence. This follow-up adds six focused replay/projection tests. The updated test suite and syntax compilation must pass on the exact final branch head before Cycle 251 can be accepted. No test is claimed passed yet.

## Data and approval boundaries

Synthetic fixtures only. No production source, real credentials, SQL/Supabase, database, migration, backup, permissions, canonical roots, protected descendants, financial records or deployment changed. No Owner approval is required for isolated prototype work. Production integration, signing-key architecture, durable event storage, external anchoring and execution fencing require separate Owner approval and independent security review.

## Next action

Run exact-head CI; inspect logs and final diff; then independently review event schema/replay invariants and add any missing negative tests. Keep this branch isolated and unmerged. The Cycle 228 production finding remains open until a real authenticated and durable trust-history mechanism is approved, implemented and independently verified.
