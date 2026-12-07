# Cycle 242 — canonical SHA-256 digest validation

**Status:** isolated prototype hardening; no production adapter.

## Cycle 241 verification addendum
The exact Cycle 241 committed source and test files were independently fetched at commit `4c5032b701669723b98a75e03c396e34e20de711`. Their Git blob hashes matched the fetched GitHub blob SHAs. The exact files were executed locally: **10/10 tests passed**, and Python bytecode compilation passed. GitHub Actions run 610 succeeded with 4/4 existing application jobs (build, server TypeScript validation, canonical lint, persistence/authorization tests); those jobs did not execute the Cycle 241 Python prototype suite.

The accepted canonical progress tally remains **162/500**. Cycle 241 remains a draft prototype and is not a production durability proof.

## Finding
Cycle 241 accepted any 64-character string as a candidate digest. A direct negative probe confirmed that `"z" * 64` was accepted and published into the model state. That is not a valid canonical SHA-256 hexadecimal digest and weakens the model's input-validation claim.

## Resolution
The isolated model now requires exactly 64 lowercase hexadecimal characters (`[0-9a-f]{64}`) before state publication. The test suite adds explicit rejection cases for a 64-character non-hex string and uppercase hex, and confirms rejected inputs leave state unchanged.

## Verification
- Exact Cycle 242 source and test files were re-fetched from commit `d175301f6714c23e0b47fdbde7d2e9d6ee294fea`; Git blob hashes matched the locally executed files (`0d41df8db4eede3045df0d4d4b1b85026712f504` and `4807783201e18290ee7881c1c2a3d2c174530283`).
- **11/11 focused tests passed**, 0 failures and 0 errors; Python syntax compilation passed for both exact files.
- GitHub Actions run 611 passed **4/4 existing application jobs**: production build, server TypeScript validation, canonical lint, and persistence/authorization tests. These jobs do not execute the Python prototype suite; the 11/11 result is from the independent exact-blob local run.
- No independent review has yet been submitted. The test-only correction does not prove candidate bytes are bound to the digest or that storage durability is cryptographically attested.
- Scope is limited to the documentation prototype and its tests.

## Outstanding remediation register — retained
| Finding | Current outcome | Remaining blocker | Acceptance criteria | Next action |
|---|---|---|---|---|
| TOCTOU between writer validation and manifest publication | Cycle 241 serializable in-memory authority model | No durable consensus/database transaction | Lease/fence, high-water epoch, generation and manifest pointer updated in one durable serializable transaction | Compare backend designs; Owner review before integration |
| Candidate durability caller-attested | Explicit model gate only | Authority does not verify immutable object receipt itself | Signed/storage-issued durability receipt bound to digest and retention | Design receipt protocol |
| Commit authority is in-memory | Prototype only | No durable replicated authority/recovery | Crash/restart, quorum-loss, split-brain, replay and restore tests | Backend selection and explicit Owner approval required |
| Production identity/token and receipt access | Model checks current lease before replay | No production identity binding or receipt access controls | Revoked principal cannot commit or read protected receipt | Add to production authorization matrix |
| Cycle 242 digest syntax validation | Narrow prototype correction | No binding to actual candidate bytes or cryptographic storage receipt | Canonical digest format validated; production verifies digest against immutable bytes | Exact-blob test and independent review |
| Earlier RE-240 / RE-241 register items | Remain open; not silently closed | Express error-boundary CI and shared offline queue account-ownership/cross-account replay issues, plus RE-143/RE-144 | Each original acceptance criterion independently demonstrated | Retain and revisit against their source records |

## Credible implementation paths
1. Preferred: quorum-backed transactional commit service; one serializable transaction owns lease/fence, anti-rollback high-water, generation, idempotency and manifest pointer. Independently verify immutable candidate bytes and storage-issued durability receipt before commit.
2. Alternative: serializable database compare-and-swap as sole epoch/pointer authority plus immutable object storage and authenticated durability receipts.
3. If these guarantees cannot be proven, keep writer admission disabled/read-only and quarantine uncertain state.

## Governance
Draft prototype branch only. No production runtime/data, SQL/Supabase, deployment, permissions, credentials, external services, backups, protected roots/descendants, or canonical ledger changed. No merge requested. Owner approval remains mandatory before any external backend selection/configuration, database/schema/policy change, credential creation, or production integration.

Canonical accepted progress remains **162/500**.
