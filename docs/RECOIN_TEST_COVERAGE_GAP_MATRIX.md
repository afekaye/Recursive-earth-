# Cycle 210 — RECOIN Test Coverage and Failure-Injection Gap Matrix

**Status:** Accepted read-only test inventory and coverage analysis; no tests executed and no code changed.
**Cycle:** 210
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`
**Package manifest:** `package.json`, blob `29de41aeaaea5486b4556ac03e3149f699bc618f`
**Primary RECOIN test file:** `tests/economyAndAtomicAccess.test.ts`, blob `b3fb9c13159eaddf4f742736a7dcfe7d6f20ae9a`
**Generic persistence/idempotency test file:** `ws1_ws2_hardening.test.ts`, blob `7cf1b90aea6643c3f66468e8c3c8f52ebb370eb8`
**Mode:** Static inspection of package scripts, test declarations and test bodies. No test command was executed.

## 1. Inventory result

The `package.json` `test` script invokes `tsx --test` over **14 test files containing 90 test cases**. The test command includes no dedicated RECOIN transaction suite and no separate RECOIN-specific test script.

| Test file | Test cases | RECOIN relevance |
|---|---:|---|
| `ws1_ws2_hardening.test.ts` | 13 | Generic offline idempotency, restart, persistence-failure and backup/restore tests; not RECOIN posting |
| `game-sector-authorization.test.ts` | 11 | Game-sector authorization |
| `tests/offlineSyncPersistence.test.ts` | 2 | Browser/offline queue persistence |
| `tests/desktopWindowActions.test.ts` | 4 | Window/unsaved-work behaviour |
| `tests/desktop-module-governance.test.ts` | 2 | Sector catalogue and desktop registration |
| `tests/sectorCatalogue.test.ts` | 5 | Sector catalogue and lifecycle |
| `tests/supabaseMigrationContract.test.ts` | 13 | Bridge and append-only audit sync contracts; not RECOIN journal posting |
| `tests/desktopRegistryAccess.test.ts` | 12 | Includes RECOIN desktop capability gating |
| `tests/descendantAccessPolicy.test.ts` | 3 | Descendant and connection access |
| `tests/reverseEngineeringAccess.test.ts` | 2 | Reverse-engineering visibility |
| `tests/dualEcosystemSnapshotAccess.test.ts` | 1 | Private sandbox/report/checkpoint access |
| `tests/gameSectorAccess.test.ts` | 4 | Includes restricted-role NEGATIVE/BALANCE route denial |
| `tests/economyAndAtomicAccess.test.ts` | 5 | Direct RECOIN permission, view isolation, Treasury/transfer restriction and wallet-history tests |
| `tests/roleCapabilityAccess.test.ts` | 13 | General role/capability enforcement |
| **Total** | **90** | **14 files** |

The repository's other scripts include `build`, `lint`, `lint:server`, `typecheck:server` and `typecheck:legacy`. This inventory records their definitions only; none was run in Cycle 210.

## 2. Existing RECOIN coverage

### 2.1 Direct tests in `tests/economyAndAtomicAccess.test.ts`

| Test / lines | What it proves | What it does not prove |
|---|---|---|
| Explicit permissions and private records, lines 24–160 | Missing RECOIN capability blocks direct award, login reward, transfer, LOVE contribution and value registration; Owner/Steward/Love access predicates are checked. | Successful issuance correctness, transaction balance, replay protection, durable commit or failure rollback |
| HTTP route access predicates, lines 161–170 | Static assertions cover `GET /api/recoin/status`, `GET /api/economy/overview` and `POST /api/economy/transfer` capability checks. | Runtime route behaviour, LOVE/value/policy/auth route enforcement, status transitions or persistence outcomes |
| Personal economy view isolation, lines 172–223 | Successful LOVE contributions are created for two actors; wallet, contribution, value-registry and ULVEES visibility is actor-scoped. | Atomicity if interrupted between reward, value, ULVEES and contribution writes; pending Owner approval correctness |
| Treasury deposits and paused peer/system transfers, lines 224–296 | A test reward can be issued; an authorized non-Owner Treasury deposit succeeds; non-Owner system-wallet and peer transfers are rejected; Owner system transfer succeeds. | Paired debit/credit legs, stable request idempotency, fractional amount rejection, restart replay, or injected write failure |
| Missing wallets with ledger history, lines 297–319 | Empty wallet projections are not automatically reseeded when ledger history exists. | Genesis journal entries, full ledger reconciliation, wallet/ledger hash integrity or backup/restore of RECOIN postings |

### 2.2 Relevant supporting tests

- `tests/desktopRegistryAccess.test.ts:155–170` checks that RECOIN desktop controls require Owner or explicit boolean capability. This is UI gating, not transaction authorization or accounting.
- `tests/roleCapabilityAccess.test.ts` checks broader server/client role capability behaviour, but does not test RECOIN journal posting.
- `tests/descendantAccessPolicy.test.ts` tests descendant permissions, not positive-descendant RECOIN award atomicity.
- `tests/gameSectorAccess.test.ts:276+` denies restricted/suspended users from NEGATIVE sandbox and BALANCE routes; it does not test successful RECOIN reward persistence.
- `ws1_ws2_hardening.test.ts:380–470` tests offline descendant mutation idempotency across restart, stale revision conflict and blocked persistence. It is not a RECOIN transaction test.
- `tests/supabaseMigrationContract.test.ts:42–50` checks append-only bridge audit insertion. It does not prove local RECOIN postings and remote audit sync commit atomically.

## 3. Route-to-test coverage matrix

| Cycle 209 route / mutation | Existing direct coverage | Status |
|---|---|---|
| Login Coin from `POST /api/auth/claim-owner` and `POST /api/auth/login` | Unauthorized direct call only; no successful login-reward route test | **Gap** |
| Positive descendant reward | Descendant authorization tests, but no reward/posting assertions | **Gap** |
| NEGATIVE sandbox reward | Restricted/suspended route denial only | **Gap** |
| BALANCE evaluation reward | Restricted/suspended route denial only | **Gap** |
| NEGATIVE challenge reward | No direct RECOIN reward test found | **Gap** |
| LOVE contribution and ULVEES | Successful contribution and privacy isolation tested | Partial — no crash/failure atomicity or pending-status test |
| Wallet transfer | Treasury deposit and blocked peer/system cases tested | Partial — no double-entry, stable idempotency, replay or write-failure test |
| Owner RECOIN policy update | Success path is invoked in a Treasury test | Partial — no pre-operation backup failure or persistence failure test |
| Value registry | Access denial and personal visibility tested | Partial — no audit/provenance or non-financial valuation invariant test |
| Pending Owner approval | No review/release method or route found; no test | **Gap** |
| Wallet genesis and opening balances | Missing-wallet preservation test exists | Partial — no explicit balanced genesis event test |
| Ledger retention and summaries | No direct 300-entry/500-session/80-entry boundary tests found | **Gap** |
| Mirror pool and circulation summary | No direct pool debit/credit or total-circulating reconciliation test found | **Gap** |
| RECOIN persistence failure and restart | Generic offline mutation failure test only | **Gap for RECOIN paths** |

## 4. New finding

### RE-355 — RECOIN transaction paths lack dedicated atomicity and failure-injection coverage

- **Evidence:** `package.json` runs 14 test files. The only direct RECOIN-focused file is `tests/economyAndAtomicAccess.test.ts`; its five cases cover permissions, privacy, Treasury/transfer restrictions and missing-wallet preservation. Generic offline idempotency/persistence tests exercise descendant mutations, not RECOIN methods. No direct tests were found for the pending approval or policy-backup failure paths in RE-353/RE-354.
- **Root cause:** RECOIN tests were added to a broad access-control suite, but no dedicated transaction test suite was added when wallet posting and multi-record contribution paths were introduced.
- **Impact:** regressions in reward replay, transfer balance, partial commits, policy backup failure, pending approvals, ledger retention and persistence failure could pass the current suite.
- **Required remedy:** after Owner approval, add an isolated-store RECOIN transaction suite using temporary state/backup directories and deterministic fault injection. Test each Cycle 209 route/method across success, denial, duplicate/replay, restart and persistence-failure cases.
- **Minimum test groups:**
  1. `awardVerifiedRecoin`: frozen wallet, daily cap, duplicate source, duplicate request, ledger truncation, pool mirror debit/credit and restart replay.
  2. `awardLoginCoin`: successful issuance, duplicate session, 500-session retention boundary, frozen wallet and persistence failure while authentication remains truthful.
  3. `transferRecoin`: exact integer smallest-unit validation, paired debit/credit legs, stable idempotency key, payload mismatch, replay after restart, frozen wallets and failure between projection/journal/commit.
  4. LOVE/ULVEES: interruption after reward, after value registry, after exchange and before contribution commit; truthful pending/verified/rejected status; exact replay behaviour.
  5. POSITIVE/NEGATIVE/BALANCE: reward and source record commit together; no orphan reward after injected failure; evidence binding and anti-gaming outcomes.
  6. Owner policy: backup creation returns null, manifest verification fails, state hash remains unchanged; successful backup precedes policy commit.
  7. Pending approval: Owner-only decision, duplicate decision, rejection with no balance change, one-time balanced posting and restart recovery.
  8. Genesis and summaries: opening balances have explicit genesis journal entries; intelligence mirrors are not double-counted; 300/500/80 retention boundaries do not erase financial idempotency.
- **Safe alternative until approved:** treat the listed invariants as unverified. Do not enable new financial paths or infer accounting safety from access-control tests. No test/source changes were made.
- **Dependencies / approval:** Owner approval is required before adding or changing test/source files. Tests must use isolated temporary stores only; no production, Supabase or live RECOIN operations.
- **Acceptance criteria:** every Cycle 209 mutation route has at least one success, denial, duplicate/replay and persistence-failure test where applicable; multi-record flows prove all-or-nothing outcome after restart; journal legs balance exactly; idempotency survives restart and retention; RE-353 and RE-354 tests prove their safeguards; the full existing suite remains green.

## 5. Resolution register and next action

| ID | Status | Next action |
|---|---|---|
| RE-353 | Open; workflow remedy documented | Owner decision on whether/when to add pending reward review/release state machine |
| RE-354 | Open; fail-closed backup remedy documented | Owner approval required before changing policy mutation source |
| RE-355 | Open; test plan documented | Owner approval required before adding dedicated RECOIN transaction/fault-injection tests |
| RE-045/046/049/113/114/125/126/160/210/286/287/289/290/294/295/296 | Revalidated | Preserve existing remediation records and map them to the proposed tests |

**Cycle acceptance:** the 14-file, 90-test inventory and route-to-test matrix are complete. Existing coverage is distinguished from partial coverage and missing cases; RE-355 has source evidence, root cause, impact, remedy, safe alternative, dependencies and measurable acceptance criteria. No tests were executed, no financial operation was run and no source/test file was changed.

**Next task — Cycle 211:** read-only design of a deterministic RECOIN failure-injection harness, reusing the existing isolated-store test fixture and persistence-hook patterns. Identify exact injectable boundaries for award, transfer, LOVE, pending approval and policy backup without changing or executing tests.
