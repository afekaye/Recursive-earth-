# Cycle 220–227 remediation branch

**Base:** PR #52 exact head `ff604c5ade82c34c2c8ebfc2c3921f524437897c`.

**Branch:** `agent1/remediate-cycles-220-227-bounded-trust-20261227`.

This branch is an isolated remediation candidate. It does not modify the canonical ledger, prior prototype branches, PR #45–#52, or the PR #320–#325 implementation lineage.

## Remediation included

- Cycle 220: an append-only emergency-stop replication evidence ledger binds an independently verified quorum certificate to the exact local stop event hash, operation ID, sequence and replication time. Pending local stops remain pending until a certificate is independently verified and a receipt is replay-verified.
- Cycle 221: a keyed checkpoint-prefix attestation verifier binds Owner, narrow scope, exact checkpoint digest, prefix sequence, issue/expiry and nonce. The default verifier denies; synthetic HMAC exists only in tests.
- Cycle 222: final persisted event-size checking includes the event hash; bounded JSON output uses incremental encoder chunks; input/export budgets are applied before full serialization or parser invocation.
- Cycle 223: strict JSON rejects NaN/Infinity and duplicate keys; root/event versions require integer-not-boolean types.
- Cycle 224: lease history has byte, depth, item, record-count, record-size and certificate-size caps; replay requires strict integer version/sequence; indexed lease lookups avoid repeated full-history scans.
- Cycle 225: migration source bytes are bounded and strictly parsed before validation; migration candidate schema versions require actual integers; candidate output is bounded.
- Cycle 226: dual-read source, candidate and rollback bytes are bounded and strictly parsed before hashing/replay.
- Cycle 227: candidate and receipt payloads have explicit byte limits, strict root/metadata schema checks, strict schema-version types and an atomic in-process nonce reservation operation.

## Qualification boundaries

- Emergency-stop replication and checkpoint attestation are isolated verifier models. They do not contact peers, provide a production trust anchor, or persist evidence durably.
- The HMAC verifiers and nonce registry are synthetic test components. The nonce registry is thread-safe only inside one process; production requires durable, shared atomic reservation and governed Owner signing keys.
- Python regression tests do not qualify the native C/Node-API/TypeScript transaction coordinator.
- No migration, cutover, production persistence, SQL/Supabase, deployment, backup, protected-data or RECOIN operation is present.

## Required review

1. Run the full prototype regression suite and exact-head Actions on this branch.
2. Obtain separately authenticated Agent 2 review; the PR owner must not self-certify.
3. Continue native cross-directory transaction work on its own exact base, including expected-predecessor CAS, fresh-process recovery and journal-unlink/root-directory-fsync crash boundaries.
4. Keep the canonical ledger at 162/500 until formal sequential acceptance and Owner-approved ledger update.


### Cycle 220 follow-up — strict control journal replay

The consolidated branch now also ports the separate Cycle 220 strict-replay hardening:
- bounded strict JSON parser (byte, depth, node, string and event ceilings);
- duplicate-key and non-finite rejection;
- exact root/event schemas;
- strict non-boolean version/sequence/time and boolean health/quorum checks;
- bounded Owner/reason/operation fields and recursive validation of approval/quorum claims.

This closes the control journal's parser/schema gap identified in the 27-Dec reconciliation. It does not close the distinct durable replication gap: \`PENDING_REPLICATION\` still requires a real durable outbox, remote acknowledgement/retry, and cross-process reconciliation. The emergency-stop evidence ledger remains a synthetic verifier model, not a peer transport or production trust anchor.


### Cycle 227 approval binding against the actual Cycle 226 candidate

The consolidated branch also ports \`cycle226_candidate_approval.py\` and its adversarial tests from the separate Owner-binding follow-up. It binds the actual Cycle 226 root and migration metadata schema, including the source semantic digest, lease-history digest, migration manifest digest and full candidate digest. It requires an injected candidate-validation callback before signature verification and nonce consumption.

The production caller must adapt the Cycle 226 validator with its lease-certificate verifier (for example, a closure that calls \`validate_v2_candidate(candidate, lease_verifier)\`). The synthetic HMAC and in-memory nonce registry remain test-only. This is verification-only and performs no migration or cutover.
