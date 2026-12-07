# Recursive Earth — Test Coverage, CI Evidence and Verification Gap Audit

**Cycle:** 105  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only test/workflow inspection. No tests executed locally and no workflow settings changed.

## 1. Current test command and inventory

package.json test script explicitly invokes 14 test files:
1. ws1_ws2_hardening.test.ts
2. game-sector-authorization.test.ts
3. tests/offlineSyncPersistence.test.ts
4. tests/desktopWindowActions.test.ts
5. tests/desktop-module-governance.test.ts
6. tests/sectorCatalogue.test.ts
7. tests/supabaseMigrationContract.test.ts
8. tests/desktopRegistryAccess.test.ts
9. tests/descendantAccessPolicy.test.ts
10. tests/reverseEngineeringAccess.test.ts
11. tests/dualEcosystemSnapshotAccess.test.ts
12. tests/gameSectorAccess.test.ts
13. tests/economyAndAtomicAccess.test.ts
14. tests/roleCapabilityAccess.test.ts

The package scripts also include build, lint, lint:server and typecheck:server.

## 2. Exact-main CI evidence

Repository Actions history for main at b26e12c1ec15377759ac540bac60be9c15c77473 showed two successful workflows on the same source revision:

- Run 47506838700: Production build, Persistence and authorization tests, Server and test TypeScript validation, Canonical application and server TypeScript validation — all jobs completed success.
- Run 47506838697: typecheck-and-build job; existing hardening regression tests, TypeScript validation, focused server/registry TypeScript validation and production build — all steps completed success.

This is genuine CI evidence for that exact main SHA. It is not evidence that untested failure modes are safe, and it is not a production recovery drill.

## 3. RE-149 — Two overlapping verification workflows run duplicate suites on the same main/PR revisions

### Root cause/evidence
.github/workflows/ci.yml and .github/workflows/recursive-earth-verify.yml both trigger on main pushes and pull requests to main. Both execute overlapping test, typecheck and production build steps. The two successful runs above were generated for the same main SHA.

### Impact
CI consumes extra runner time and produces duplicate green checks without necessarily adding independent coverage. Duplicate workflow names also make it harder to identify which verification contract is authoritative.

### Solution
Consolidate into one required verification workflow with clearly separated jobs: test, app/server typecheck, build, migration contract, security regression and source revision/template checks. Keep genuinely independent checks as distinct jobs. Retain exact source SHA and artifacts in the run summary.

### Alternative
Keep both workflows only if each has a non-overlapping responsibility and clearly distinct names/triggers.

### Dependencies/security/data
Branch protection/ruleset decision (earlier governance finding), CI job requirements and Owner review.

### Verification
For one PR/main push, confirm each required suite runs once, all jobs attach to exact SHA, no required check is skipped, and branch protection requires the intended workflow.

**Approval:** workflow/branch-protection changes require Owner review.  
**Exact next action:** propose a consolidated workflow; do not change repository settings.

## 4. High-priority remediation coverage gaps

| Finding | Existing related coverage | Missing regression test |
|---|---|---|
| RE-102/111 persistence commit/hydration ambiguity | ws1_ws2 hardening includes backup/restore checks | Primary committed + last-good failure must assert memory/disk outcome consistency |
| RE-118 startup wallet reseed bypass | economyAndAtomicAccess covers ensureWallet guard | loadFromDisk with ledger history + missing wallets must not seed |
| RE-119 malformed RECOIN ledger reset | No direct startup-loader fixture found | malformed/non-array historical ledger must be preserved/quarantined |
| RE-120 migration proceeds after backup failure | backup/restore tests exist | startup backfill must abort if pre-migration backup fails |
| RE-138 logout revocation persistence | no dedicated session revocation test found | revoke persistence failure + restart + replay token |
| RE-141 Owner claim backup failure | no dedicated Owner claim backup-gate test found | backup failure must leave owner_claimed/password_hash unchanged |
| RE-112–117 RECOIN accounting | economyAndAtomicAccess has basic economy/atomic access tests | non-finite policy/award, frozen credit, >300 history, dedupe/cap, idempotent transfer, genesis, double-entry |
| RE-121–127 reward provenance | basic reward access tests only | login daily cap, real evidence, synthetic sandbox no reward, Owner approval, pool accounting, Treasury postings |
| RE-128 sector authorization | game-sector-authorization/gameSectorAccess tests cover Game | NEGATIVE/BALANCE route and challenge-list access matrix |
| RE-134/137 Owner step-up/WebAuthn | no actual WebAuthn implementation tests | challenge/assertion, replay, origin/RP ID, step-up payload binding |
| RE-143–145 headers/cookie/proxy | no live HTTP header test found | production Secure cookie, CSP/HSTS, trusted proxy spoofing |
| RE-146–148 middleware/path | no path canonicalization suite found | parser-before-rate-limit, malformed JSON error headers, encoded traversal, dev-mode public bind |
| RE-052/053 three-layer/OS | simulator is on separate documentation/prototype branch | production failover, fencing, OS adapter contract and recovery drills |

### Specific test blind spot: startup wallet guard
The existing economy test exercises the store's ensureWallet guard when ledger history exists. It does not exercise the separate loadFromDisk startup backfill that seeds default wallets when recoin_wallets is missing/empty. The latter path bypasses the guard (RE-118).

## 5. Verification interpretation

- The current main test suite is wired into CI and passed on the exact inspected SHA.
- The existing suite provides useful coverage for offline persistence, descendant/sector access, game authorization, basic economy and backup/restore.
- The suite does not yet cover the critical RECOIN accounting, startup corruption, session revocation durability, Owner step-up, middleware ordering or three-layer runtime gaps listed above.
- No local test run was performed in this cycle; no new test pass is claimed.
- The main branch remains unprotected according to the earlier repository governance audit; green CI is not yet guaranteed as a merge requirement (RE-006).

## 6. Cycle acceptance and preservation

Read-only inspection of package.json, 14 test files, two workflows and GitHub Actions runs. No code, tests, workflows, branch protection, settings, secrets, database, backup, permission, canonical root or protected descendant changed.

RE-149 has root cause, evidence, solution, alternative, dependencies, verification criteria, approval status and exact next action. The coverage table maps existing tests and open remediation needs.

**Next cycle:** Cycle 106 — inspect persistence and backup test design against RE-102/RE-118/RE-119/RE-120; build an isolated startup-loader fault-injection test specification, without changing main.
