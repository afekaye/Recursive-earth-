# Canonical innovation-engine lease history — 2026-12-27

## Scope

This change adds an inert TypeScript adapter for append-only quorum lease history. It does not start a lease worker, route, peer connection, or production service. A caller must explicitly construct `CanonicalLeaseHistory` with both a store-backed storage implementation and a cryptographic `LeaseCertificateVerifier`.

## Storage and transaction ownership

The history file is `innovation-engine-lease-history-v1.json` in the existing RecursiveEarthStore root. `RecursiveEarthStore` remains the authoritative application-state owner. The adapter reads through the already-retained native store directory descriptor and commits with the exact same `NativeStoreTransactionCoordinator` instance used by primary/.last-good and the canonical innovation journal.

No second coordinator, pathname fallback, new directory, data-path migration, or change to existing primary/.last-good semantics is introduced. The coordinator's recovery runs during existing store construction before lease-history reads.

## Certificate trust boundary

A lease certificate contains a canonical payload (cluster, lease, epoch, holder, validity interval and membership epoch/digest) and an ordered list of Ed25519 acknowledgements. The adapter does not accept or persist a `signature_verified` assertion as proof.

The injected `LeaseCertificateVerifier` must:
1. Resolve the authoritative membership snapshot for the exact cluster and membership epoch.
2. Bind its returned membership digest, voter identities, key IDs and quorum threshold to the configured trust source.
3. Verify every acknowledgement's actual Ed25519 signature over the canonical certificate payload using the public key bound to that peer/key identity.
4. Reject unknown voters, stale or mismatched membership, invalid signatures and insufficient quorum.

The adapter independently enforces exact certificate/acknowledgement schemas, sorted unique peer identities, Ed25519 signature encoding, voter/key binding, and quorum count. Cryptographic verification is repeated when reading history and before appending/replaying on top of existing history. The adapter cannot make an untrusted verifier trustworthy; the verifier implementation and its key/membership source require separate review.

## History invariants

- Versioned canonical JSON with a SHA-256 hash chain and contiguous sequence.
- Strict cluster identity, strictly increasing lease epochs, unique lease IDs, operation IDs and idempotency keys.
- Exact replay only when the full request digest matches; identifier reuse with changed content is rejected.
- Bounded to 8 MiB, 2,000 grants, 16 KiB per certificate and 64 acknowledgements per certificate.
- Restore re-verifies every candidate certificate, requires the exact current head, and refuses to remove or alter any committed prefix.
- Appends retry compare-and-swap conflicts; uncertain native commit outcomes poison the store instance and require close plus fresh-process recovery.

## Tests

The new test suite exercises actual Ed25519 signatures with distinct test keys, quorum and membership identity checks, duplicate acknowledgements, monotonic epochs and lease identity, exact idempotency, CAS retry/concurrency, tamper/schema/size rejection, prefix-safe restore, store close/reopen, and a fresh-process crash after durable transaction intent.

These tests are repository CI evidence only. They do not establish production membership provisioning, multi-host consensus, key rotation, network transport, power-loss behavior beyond the existing native coordinator qualification, or service activation.

## Explicit non-changes

- No runtime route, startup worker, peer transport or production service activation.
- No production store opened or written.
- No Supabase changes, migrations, deployments, secrets, permissions, protected-data changes, backup deletion or RECOIN transactions.
- No PR merge or rewrite; this branch is based on PR #347's exact head and should remain OPEN/DRAFT/UNMERGED pending exact-head CI, genuine independent Agent 2 review and Owner acceptance.
