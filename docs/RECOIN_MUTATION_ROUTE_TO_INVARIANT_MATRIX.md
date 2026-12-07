# Cycle 209 — RECOIN Mutation Route-to-Invariant Matrix

**Status:** Accepted read-only source audit and documentation deliverable; no application mutation.
**Cycle:** 209
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`
**Source files and blob SHAs:**
- `server.ts` — `3342b3c8422bfbcc060c236d071ca68e5b3f853b`
- `server/store.ts` — `030aee399229c5a0a5975eac80343fec101173f3`
- `src/types/recursiveEarth.ts` — `63d8080a99b1c85dc54f77008f1e11fa5ac2f216`
- Cycle 208 contract — `docs/RECOIN_DETERMINISTIC_ACCOUNTING_SNAPSHOT_CONTRACT.md`, blob `684f398b565a3533f6673ad243bc8c47e050a8ba`
**Mode:** Static source inspection only. No API route was called, no wallet or ledger was mutated, no financial operation was executed, and no tests were run.

## 1. Executive result

The Cycle 208 deterministic accounting snapshot contract is a design proposal; current main does not implement its transaction/journal guarantees. Cycle 209 traced the actual routes, store methods and persistence calls and produced the matrix below.

Two additional actionable findings were identified:

- **RE-353 — Pending reward approval has no Owner review/release path in the inspected current-main server/store implementation.**
- **RE-354 — Owner RECOIN policy mutation ignores a failed pre-operation backup result and continues.**

Previously recorded findings were revalidated, not duplicated: RE-045, RE-046, RE-049, RE-113, RE-114, RE-125, RE-126, RE-160, RE-210, RE-286, RE-287, RE-289, RE-290, RE-294, RE-295 and RE-296.

## 2. Shared persistence and data model

### 2.1 Persistence boundary

| Source | Observed behaviour | Contract implication |
|---|---|---|
| `server/store.ts:2570–2608` `persistToDisk()` | Returns `void`. Serializes state, writes the primary state file, then writes `.last-good` unless skipped. It catches write errors, sets `lastPersistError`, pushes an in-memory failure audit and logs; the caller receives no commit result. | A caller cannot distinguish committed from failed/blocked persistence. Primary and last-good writes are sequential, not one cross-file transaction. |
| `server/store.ts:4831–4842` `recordAudit()` | Appends an audit entry, runs retention/archive handling, calls `persistToDisk()`, then starts Supabase audit sync without awaiting it. | Audit creation is not a durable commit receipt; the remote sync is not part of a single local RECOIN transaction. |
| `server/store.ts:1880–1939` `createPreOperationBackup()` | Returns `BackupManifest` or `null`; on failure it records a failure audit and returns `null`. | Callers must explicitly check for `null` before proceeding with protected operations. |
| `server/store.ts:6046–6092` `getRecoinState()` | Owner-facing ledger is sliced to 80 entries; the underlying current ledger is itself capped at 300 by award methods. Owner balance summaries are derived from retained ledger entries. | UI history and balance summaries are not a complete, independently reconciled financial journal. |
| `server/store.ts:7821–7952` `getEconomyOverview()` | Global `total_circulating` sums user, descendant and intelligence wallet balances. Intelligence mirror credits are therefore included alongside user credits. Category aggregates derive from the retained ledger. | Mirror credits can be counted as additional circulation; this revalidates RE-126. |
| `server/store.ts:340–420`, `6186–6228` | Default Treasury/Reserve balances and user generosity allocations are placed directly into wallet projections. `ensureWallet()` can create a wallet with an opening generosity balance. | Opening balances require explicit, approved genesis entries and provenance; no source debit/credit event is inferred. |

### 2.2 Current types

`src/types/recursiveEarth.ts:859–873` defines `RecoinLedgerEntry` with optional `wallet_id` and `event_id`, but no required transaction ID, debit/credit direction, counterparty, durable idempotency key, sequence, previous hash or event hash.

`src/types/recursiveEarth.ts:1060–1085` defines wallet projections and bucket fields. `LoveContributionRecord` and `UlveesExchangeRecord` use separate status enums; neither provides an Owner approval event or atomic transaction receipt.

## 3. Route-to-invariant matrix

| Route / trigger | Store call chain | Mutation and persistence boundary | Required contract invariants / current status |
|---|---|---|---|
| `POST /api/auth/claim-owner` and `POST /api/auth/login` (`server.ts:425–525`) | Successful auth calls `awardLoginCoin()` (`store.ts:6339–6430`); Supabase password fallback in login also calls it. | Wallet buckets, login ledger entry, session-ID guard and timestamp mutate; `recordAudit()` persists, then an explicit second `persistToDisk()` occurs. The auth route returns a token and reward result even though persistence has no success return. | Atomic reward + durable receipt; unique request key; full history; frozen-wallet check. Frozen check exists here. Session guard is capped at 500 and ledger at 300, so replay protection is bounded. Revalidates RE-045/114/160/287. |
| `POST /api/descendants` (`server.ts:644+`) | `createDescendant()` (`store.ts:3185–3425`) invokes `awardVerifiedRecoin()` for positive-face creation. | Descendant, UCRE record and descendant wallet are added before reward call. The reward method itself persists; outer method later appends audit and persists again. | Descendant creation and reward should commit together or neither; evidence must bind reward to the durable descendant ID; frozen-wallet and double-entry rules apply. Revalidates RE-046/113/126/160/294. |
| `POST /api/negative/sandbox-simulate` (`server.ts:2123+`) | `runNegativeSandboxSimulation()` (`store.ts:5417–5550`) invokes `awardVerifiedRecoin()`. | Simulation is inserted first; reward method persists the shared state; then audit and another explicit persistence occur. | Reward must be tied to reproducible verified outcome/evidence, not a canned or merely asserted score; transaction atomicity and durable source provenance apply. Revalidates RE-046/160/289. |
| `POST /api/balance/evaluate` (`server.ts:2151+`) | `createBalanceComparison()` (`store.ts:5553–5673`) invokes `awardVerifiedRecoin()` before constructing and appending the report. | Reward is persisted before the report is appended; report then receives audit persistence and a further explicit persist. A crash between these steps can leave reward without its report. | Report and reward must be one transaction; source report hash and policy version must be included. Revalidates RE-046/160/289. |
| `POST /api/negative/challenges` (`server.ts:2734+`) | `executeNegativeChallenge()` (`store.ts:7721–7814`) invokes `awardVerifiedRecoin()` before appending the challenge. | Reward persistence occurs before challenge record; audit and final persistence happen afterward. | Challenge evidence, anti-gaming result, reward and journal posting must commit together; no reward for unverified source. Revalidates RE-046/160/289. |
| `POST /api/economy/love-contributions` (`server.ts:2768+`) | `submitLoveContribution()` (`store.ts:7953–8066`) invokes `awardVerifiedRecoin()`, then creates value-registry, ULVEES and contribution records. | Reward persists first. Value item, ULVEES exchange and contribution are appended later, followed by audit persistence and another persist. Partial state is possible if interrupted between phases. | One atomic transaction across reward, contribution, valuation, ULVEES linkage and audit. Verified evidence, explicit Owner approval, no heuristic value inference, and truthful pending/verified status required. Revalidates RE-046/047/125/160/210/290. |
| `POST /api/economy/transfer` (`server.ts:2843+`) | `transferRecoin()` (`store.ts:8111–8192`). | Mutates source/destination wallet projections, appends one destination-side ledger entry with a newly random event ID, then `recordAudit()` persists and an explicit second persist occurs. | Balanced debit/credit legs under one transaction ID; stable idempotency key and payload hash; integer smallest-unit amount; frozen-wallet and generosity-ring-fence checks. The peer-to-peer user path remains blocked pending verification, consent and Owner authorization. Revalidates RE-045/287/295. |
| `PATCH /api/owner/recoin/policy` (`server.ts:2276+`) | `updateRecoinPolicy()` (`store.ts:6095–6183`). | Calls pre-operation backup, changes policy in memory, calls `recordAudit()` (which persists), then calls `persistToDisk()` again. Backup return is ignored. | Require a verified pre-operation backup before policy mutation; policy hash/version and Owner action receipt; fail closed on backup or durable-commit failure. **New RE-354.** |
| `POST /api/economy/value-registry` (`server.ts:2805+`) | `registerValueAsset()` (`store.ts:8070–8107`). | Adds a value-registry metadata item and persists. It does not create a wallet posting or RECOIN journal leg. | Treat as internal valuation metadata only, never as issued/spendable RECOIN. Preserve evidence and provenance; require explicit approval before any external-market claim. |
| `GET /api/recoin/status`, `GET /api/economy/overview` (`server.ts:2267, 2759+`) | `getRecoinState()`, `getEconomyOverview()`. | Read/summary path; lazy defaults may be initialized in memory. Returned ledger views are bounded; overview aggregates wallet projections and retained entries. | Never present bounded display history as complete accounting history; disclose incomplete history and mirror treatment. Revalidates RE-114/126/286. |

The shared `awardVerifiedRecoin()` primitive is at `server/store.ts:6230–6336`. It calculates anti-gaming duplicate and daily-cap checks against the retained `recoin_ledger`, which is truncated to 300. It credits the recipient and, if `intelligence_pool_id` is supplied, credits the pool by the same amount, but writes only one recipient-side ledger entry. It does not check `userWallet.frozen`. Its persistence call has no observable success result.

The login reward path is the exception on frozen-wallet checking: `awardLoginCoin()` checks `userWallet.frozen`, but its session-ID guard is truncated to 500 and its ledger to 300. The transfer path checks both wallets for frozen status but rounds fractional amounts with `Math.round`.

## 4. New finding register

### RE-353 — pending Owner approval has no review/release path

- **Evidence:** `awardVerifiedRecoin()` sets `pending_owner_approval` at `server/store.ts:6280–6287`. A full text scan of current-main `server/store.ts` finds this as the only occurrence of that status; the inspected `server.ts` route set contains no pending-reward review/approve/reject endpoint, and no store approval method was found.
- **Root cause:** award creation can create a pending state, but there is no matching state-transition workflow to record an Owner decision and post the approved financial event.
- **Impact:** pending rewards can remain stranded; LOVE contribution status can still be labelled `verified` even when the underlying reward is pending, because the contribution builder only distinguishes anti-gaming rejection from the other states.
- **Required remedy:** add an Owner-only review state machine (pending → approved/rejected → posted/reversed) with explicit approval reference, actor, timestamp, policy version, evidence hash, durable idempotency key and balanced journal posting. Approval must not mutate an existing pending entry in place; it should append a linked decision/posting event.
- **Safe alternative until authorized:** keep pending entries non-posting and visibly pending; do not imply that reward approval or settlement occurred. If no review workflow is available, prevent new above-threshold reward creation from entering an unresolvable pending state, using an explicitly approved policy choice.
- **Dependencies / approval:** Owner approval is required for financial semantics and any new review endpoint or state transition. No live pending records were inspected or changed.
- **Acceptance criteria:** pending entries are visible to Owner; only Owner can decide; duplicate approval requests return the same receipt; rejected entries never change balances; approved entries post exactly once with balanced legs; user-facing contribution status reflects pending/rejected/posted accurately; restart and failed-persistence tests prove durable decision state.

### RE-354 — RECOIN policy mutation ignores pre-operation backup failure

- **Evidence:** `createPreOperationBackup()` at `server/store.ts:1880–1939` returns `BackupManifest | null`; it returns null after a caught backup failure. `updateRecoinPolicy()` calls it at line 6096 but does not inspect the result before assigning `this.state.recoin_policy = next` and recording/persisting the policy update.
- **Root cause:** the safety backup helper is treated as best-effort even though the caller's operation is a protected Owner policy mutation.
- **Impact:** policy changes can proceed when the pre-operation backup was not created, weakening rollback and auditability. Subsequent `persistToDisk()` also returns void and may silently report a write failure to the caller.
- **Required remedy:** require a non-null manifest and independently verify its archive/manifest integrity before changing policy; if creation or verification fails, abort before mutating `recoin_policy`. Return a typed failure to the route. After commit, return a durable commit receipt rather than assuming that a void persistence call succeeded.
- **Safe alternative until authorized:** keep the policy unchanged whenever the pre-operation backup cannot be verified; expose the exact failure to the Owner. Do not bypass the backup gate.
- **Dependencies / approval:** implementation is a source-code change and requires separate Owner approval under the current project boundaries. No policy was changed and no backup was created by this audit.
- **Acceptance criteria:** injected backup creation failure and malformed/missing manifest leave policy bytes/hash unchanged; verified backup precedes policy mutation; persistence failure returns failure rather than success; successful update has a stable audit/commit receipt; regression tests prove existing policy permissions and bounds remain unchanged.

## 5. Existing findings revalidated

| Existing IDs | Revalidated current-main evidence |
|---|---|
| RE-045, RE-287 | No paired debit/credit journal; transfer event ID is freshly random per invocation; no request idempotency key |
| RE-049, RE-296 | Treasury/Reserve and generosity opening balances are seeded directly into wallet projections without genesis journal legs |
| RE-113, RE-294 | Generic award path does not reject frozen recipient wallet; login and transfer paths do |
| RE-114, RE-286 | Award history capped at 300; login session guard capped at 500; status/overview display slices are bounded |
| RE-126 | Recipient and intelligence pool receive same reward amount; overview includes intelligence wallets in total circulation |
| RE-160 | Persistence returns void, swallows errors and does not provide callers a durable commit receipt |
| RE-125, RE-210, RE-290 | LOVE value score is description-length heuristic; approval is inferred from reward success; fallback valuation can be positive when reward is zero; pending reward can still be represented as verified |
| RE-289 | Reward paths rely on source identifiers and caller-supplied/heuristic evidence; independent verification and immutable evidence hash are not required by current method contract |
| RE-295 | Transfer rounds fractional input rather than rejecting non-integer smallest-unit amounts |

No new issue ID was assigned to these revalidations.

## 6. Pending approval workflow and lending search

The inspected current-main `server/store.ts` contains one assignment to `pending_owner_approval` and no corresponding approval/review method. The inspected `server.ts` route inventory contains no pending-reward decision route. No RECOIN loan/borrow/lend store method or API route was found in the inspected files. Do not infer lending capability; keep lending disabled until an approved subsystem exists.

## 7. Resolution register and next action

| ID | Status | Next action |
|---|---|---|
| RE-353 | Open; remedy designed; Owner approval required before adding financial approval workflow | Approve or defer an Owner-only review/release state machine; until then keep pending non-posting and visibly pending |
| RE-354 | Open; remedy designed; Owner approval required before source modification | Approve or defer fail-closed pre-operation backup check in `updateRecoinPolicy()` |
| RE-045/046/049/113/114/125/126/160/210/286/287/289/290/294/295/296 | Revalidated; existing remediation records retained | Map existing tests to the route matrix in Cycle 210 |

**Cycle acceptance:** the distinct read-only route-to-invariant matrix is complete. It traces every discovered current-main RECOIN posting trigger, policy mutation, value metadata route and read path to its store method, exact persistence boundary and required contract invariants. RE-353 and RE-354 each have evidence, root cause, impact, remedy, safe alternative, approval blocker and measurable acceptance criteria. No API route was called, no financial operation was executed, no source code or project data was modified, and no test was represented as run.

**Next task — Cycle 210:** inspect current-main RECOIN-related test files and package scripts; map each route/method in this matrix to existing tests, missing failure-injection cases, idempotency/replay tests and acceptance gaps. Read-only; do not run financial operations or change source/tests until separately approved.
