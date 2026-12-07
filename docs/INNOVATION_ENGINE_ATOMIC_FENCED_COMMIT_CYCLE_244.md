# Cycle 244 — immutable object-version binding

**Status:** isolated reference-model hardening; no production adapter.

## Finding
Cycle 243 authenticated an object identifier, digest, size and retention deadline, but did not carry a separate immutable object-version identifier. A mutable storage key could be overwritten while retaining the same logical object identifier. The receipt therefore needed to bind the exact immutable version, not merely a key/name.

## Resolution
- Added a required immutable object-version field to the storage durability receipt.
- Included object version in the canonical signed payload.
- Rejects missing/empty object versions.
- Rejects a version altered after signing.
- Preserves digest, byte length, issuer, signature, retention, writer-fence and idempotency checks.

## Verification
- Dedicated prototype security workflow runs the complete Python suite.
- New regression cases cover missing version and tampered version.
- Application CI remains separate and does not prove storage semantics.
- Exact source/test blob hashes and CI results must be recorded after the run.

## Outstanding remediation register
| Finding | Outcome | Remaining blocker | Acceptance criteria | Next action |
|---|---|---|---|---|
| TOCTOU between writer validation and manifest publication | In-memory serializable model | No durable consensus/database transaction | Lease/fence, high-water epoch, generation and manifest pointer updated atomically and durably | Compare backend designs; Owner review |
| Candidate durability caller-attested | Receipt signature and exact bytes verified in prototype | Test HMAC only; no independent object-store query | Asymmetric issuer signature plus independent object-version, digest, size and retention verification | Specify production receipt and key lifecycle |
| Mutable object key/version ambiguity | Cycle 244 binds immutable version into signed receipt | No storage provider contract or proof version immutability | Provider guarantees immutable version ID; receipt binds it; read-back confirms bytes | Compare storage versioning/retention semantics |
| Commit authority is in-memory | Prototype only | No replicated persistence/recovery | Crash/restart, quorum loss, split-brain, replay and restore tests | Owner approval and backend selection |
| Production identity and receipt access | Writer lease checked before replay | No production principal binding or receipt ACL | Revoked principal cannot commit/read protected receipt | Authorization matrix |
| Earlier RE-240 / RE-241 and RE-143 / RE-144 | Remain open | Error-boundary CI, offline queue ownership/replay, original acceptance evidence | Original acceptance criteria independently demonstrated | Retrieve original source records |

## Safe implementation paths
1. Preferred: quorum-backed serializable commit authority plus immutable object storage with version IDs and asymmetric signed durability receipts.
2. Alternative: transactional database as sole epoch/pointer authority, object-version pinning, signed receipt and independent read-back.
3. If immutability or durability cannot be demonstrated, keep writer admission disabled/read-only and quarantine uncertain state.

## Governance
Prototype/docs only. No production runtime/data, SQL/Supabase, deployment, permissions, credentials, external services, backups, protected roots/descendants or canonical ledger changed. No merge requested. Owner approval required before production integration.

Canonical accepted progress remains **162/500**.
