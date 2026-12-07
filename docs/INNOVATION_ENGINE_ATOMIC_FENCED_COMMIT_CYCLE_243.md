# Cycle 243 — cryptographically bound candidate durability receipts

**Status:** isolated reference-model hardening; no production adapter.

## Finding
Cycle 242 validated only the syntax of a claimed digest. The commit caller could still supply a digest unrelated to the candidate bytes, and a caller-controlled boolean was the only durability gate. This did not prove that the bytes being published were the bytes durably staged by trusted storage.

## Resolution model
The prototype now:
- Accepts immutable candidate bytes and computes SHA-256 itself.
- Requires a storage durability receipt identifying the immutable object, digest, byte length, retention deadline and issuer.
- Verifies a keyed HMAC-SHA256 receipt signature against a preconfigured trusted issuer key.
- Requires the receipt digest and byte length to match the exact candidate bytes.
- Enforces a minimum retention interval using an injected clock.
- Revalidates candidate bytes and receipt before idempotency replay.
- Checks active writer lease before receipt verification and idempotency lookup.
- Publishes only the digest computed from the verified bytes.

The test key is deliberately local/test-only. A production design should use asymmetric signatures, protected issuer trust roots/key rotation, independently queried storage state, and a receipt protocol whose issuer is outside the caller's control. This in-memory model does not prove physical durability.

## Verification plan
- Candidate substitution rejected with no state mutation.
- Forged signature and unknown issuer rejected.
- Short retention, size mismatch, missing object identifier and malformed receipt field types rejected.
- Idempotency replay revalidates the exact bytes and receipt.
- Existing fencing, stale-state and two-writer race cases retained.
- A dedicated GitHub Actions workflow runs the Python prototype suite on relevant pull requests with read-only repository contents permission.
- Exact Git blob hashes must match the files executed locally.

## Mandatory outstanding remediation register
| Finding | Current outcome | Remaining blocker | Acceptance criteria | Next action |
|---|---|---|---|---|
| TOCTOU between writer validation and manifest publication | In-memory serializable model | No durable consensus/database transaction | Lease/fence, high-water epoch, generation and manifest pointer updated in one durable serializable transaction | Compare backend designs; Owner review before integration |
| Candidate durability caller-attested | Cycle 243 verifies a signed receipt in the reference model | HMAC test key is not a production trust system; no independent object-store query | Production verifies asymmetric storage-issued receipt and independently confirms immutable object/version, digest, size and retention | Specify issuer trust, key rotation and object verification protocol |
| Commit authority is in-memory | Prototype only | No durable replicated authority/recovery | Crash/restart, quorum-loss, split-brain, replay and restore tests | Backend selection and explicit Owner approval required |
| Production identity/token and receipt access | Current writer lease checked before receipt replay | No production identity binding or receipt access controls | Revoked principal cannot commit or read protected receipt | Add to production authorization matrix |
| Earlier RE-240 / RE-241 register items | Retained open | Express error-boundary CI and shared offline queue account-ownership/cross-account replay issues; original RE-143/RE-144 acceptance evidence still required | Each original acceptance criterion independently demonstrated | Retrieve original source records and test each independently |

## Credible implementation paths
1. Preferred: quorum-backed transactional commit service; one serializable transaction owns lease/fence, anti-rollback high-water, generation, idempotency and manifest pointer. Before commit, independently hash immutable candidate bytes and verify an asymmetric storage-issued receipt against a trusted issuer and exact object version.
2. Alternative: serializable database compare-and-swap as sole epoch/pointer authority plus immutable object storage, authenticated receipts, and independent object HEAD/read-back verification.
3. If these guarantees cannot be proven, keep writer admission disabled/read-only and quarantine uncertain state.

## Governance
Draft prototype branch only. No production runtime/data, SQL/Supabase, deployment, permissions, credentials, external services, backups, protected roots/descendants, or canonical ledger changed. No merge requested. Owner approval remains mandatory before backend selection, database/schema/policy changes, credential creation, or production integration.

Canonical accepted progress remains **162/500**.


## Verification addendum
- Dedicated GitHub Actions prototype security workflow run **1 succeeded**; its test step executed the Python unittest suite on the pull-request commit.
- The suite contains **16 test cases**, covering candidate substitution, forged signatures, unknown issuers, short retention, size mismatch, missing object identifiers, malformed receipt field types, idempotency replay, writer fencing, stale state and a two-writer race.
- Existing application workflow run **613 succeeded with 4/4 jobs**: production build, server TypeScript validation, canonical lint, and persistence/authorization tests. These are application regression checks, not proof of production storage durability.
- The CI workflow has repository contents permission set to read-only.
- No independent human review has been submitted. The test-only HMAC model does not establish a production asymmetric trust architecture or physical durability.
