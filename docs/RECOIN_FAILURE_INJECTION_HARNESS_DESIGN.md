# Cycle 211 — Deterministic RECOIN Failure-Injection Harness Design

**Status:** Accepted read-only test-harness design; no test or source code changed and no tests executed.
**Cycle:** 211
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`
**Existing fixture:** `ws1_ws2_hardening.test.ts`, blob `7cf1b90aea6643c3f66468e8c3c8f52ebb370eb8`
**Persistence implementation:** `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`
**RECOIN test file:** `tests/economyAndAtomicAccess.test.ts`, blob `b3fb9c13159eaddf4f742736a7dcfe7d6f20ae9a`
**Mode:** Design only. No test code was authored or run, no API route was called, no financial operation was executed and no project state was modified.

## 1. Existing safe test infrastructure

The current suite already provides the right starting pattern:

- `ws1_ws2_hardening.test.ts:10–35` creates a temporary singleton sandbox under `os.tmpdir()`, sets `RECURSIVE_EARTH_DATA_FILE` and `RECURSIVE_EARTH_BACKUP_ROOT` before dynamically importing `server/store.ts`, then provides `createIsolatedStore()` with a unique state file, backup root, Owner and Steward fixtures.
- `ws1_ws2_hardening.test.ts:779–812` casts the store to a test-only persistence hook, wraps `persistToDisk()`, calls the original implementation, then injects a deterministic exception at a selected phase. The test verifies exact primary and `.last-good` byte restoration.
- `tests/economyAndAtomicAccess.test.ts:24–319` already constructs isolated stores using temporary directories and tests RECOIN access, privacy, transfer restrictions and missing-wallet preservation.

**Design rule:** all future RECOIN transaction tests must use a unique temporary state/backup directory and deterministic fixtures. Never point the test harness at the live app state, production backup root, connected database or real wallet.

## 2. Exact injectable boundaries

| Boundary | Current implementation | Safe test injection | Expected invariant |
|---|---|---|---|
| Before any disk commit | `persistToDisk()` at `server/store.ts:2570–2608` returns early when `persistenceBlockedOnCorruption` is true | Set the private test flag through a narrow test-only cast; call the isolated store method; reload from the same temp path | A mutation must not report a durable success if no commit occurred; disk bytes and reloaded state must remain unchanged |
| During persistence | `persistToDisk()` writes primary state then `.last-good`; it catches write errors and returns void | Wrap the method using the existing `PersistHook` pattern; count calls; inject before a selected call or call the original then throw at a selected boundary | Caller receives a typed failure/commit result; recovery can distinguish pre-commit, partial-file and committed outcomes |
| After a successful first commit, before later records | `awardVerifiedRecoin()` persists inside higher-level flows such as LOVE and BALANCE | Wrapper calls original persistence on the first invocation, then throws before the higher-level method continues | Multi-record transaction must not leave an orphan reward; recovery/journal must reconcile the incomplete operation |
| Before protected policy mutation | `updateRecoinPolicy()` calls `createPreOperationBackup()` but ignores its `BackupManifest | null` result | Override the private helper in the isolated test to return `null` | Policy hash and state bytes remain unchanged; method returns a typed backup failure |
| After in-memory mutation but before audit commit | `transferRecoin()` mutates wallet projections and ledger before calling `recordAudit()` | Replace `recordAudit()` with a one-shot test hook that throws before persistence, or block persistence and reload from disk | No API/store result may claim durable transfer when no transaction commit occurred |
| Pending reward decision | `awardVerifiedRecoin()` can set `pending_owner_approval`; no review method/route exists in current-main source | First test the pending state as non-posting; after an approved workflow exists, exercise Owner-only approve/reject and replay | Pending remains non-posting; one Owner decision is durable and idempotent; approval posts once with balanced journal legs |

### 2.1 Persistence hook shape

The existing test uses a test-only function type compatible with the private method:

```ts
type PersistHook = (
  targetState?: unknown,
  options?: { skipLastGood?: boolean; allowRestoreCommit?: boolean }
) => void;
```

A future helper may temporarily replace the method, count invocations, and restore the original in `finally`. It must not leak hooks across tests. Injection mode should be explicit and deterministic:
- `block_before_write`: emulate the existing persistence-blocked guard;
- `throw_before_write`: throw before the original writer;
- `throw_after_commit_n`: call the original writer for the selected commit, then throw before the caller proceeds;
- `fail_primary_write` and `fail_last_good_write`: use a controlled temporary filesystem failure or a narrowly scoped atomic-write hook, never a real project path.

These are test-design names, not implemented functions.

### 2.2 Backup injection

The isolated test can cast the store to a narrow test-only shape containing `createPreOperationBackup`, replace it with a function returning `null`, and restore it in `finally`. This directly tests RE-354 without creating or deleting any real backup.

## 3. Operation-specific test sequence

### A. Generic verified reward — RE-113 / RE-126 / RE-160 / RE-286 / RE-294

1. Build an isolated store and explicitly authorized test recipient.
2. Record initial wallet projection, ledger length, state-file bytes and last-good bytes.
3. Set the persistence-blocked flag; call `awardVerifiedRecoin()`.
4. Assert the current implementation's returned award amount is not accepted as proof of durable success; reload from disk and compare balances/history.
5. Repeat with a duplicate source/idempotency key, a frozen wallet and a daily-cap boundary.
6. Seed more than 300 prior ledger entries and verify daily-cap/idempotency logic does not forget old entries merely because the display/retention window is bounded.
7. For intelligence-pool rewards, compare recipient debit/credit and pool movement; require a balanced transaction group rather than an unpaired mirror credit.

### B. Login reward — RE-045 / RE-114 / RE-160 / RE-287

1. Exercise successful login reward in an isolated store without calling a real authentication route.
2. Replay the same session ID immediately and after store restart.
3. Seed the 500-entry session guard to test the eviction boundary.
4. Inject persistence failure; assert the result does not claim a durable award and the authentication response semantics are explicit.
5. Confirm frozen recipients do not receive login rewards.

### C. Transfer — RE-045 / RE-287 / RE-295

1. Use an authorized test sender and a test Treasury/system destination.
2. Submit the same stable request key twice; expect one transaction and the same receipt.
3. Reuse the same key with a different payload; expect conflict.
4. Test fractional, negative, zero and unsafe integer amounts; fractional smallest-unit values must be rejected, not rounded.
5. Inject a failure after wallet projections mutate but before audit/commit; reload and assert either the complete balanced transaction exists or no part exists.
6. Inject a failure after the first successful persistence boundary; restart and assert recovery resolves the journal to one committed or rolled-back outcome.
7. Verify source and destination legs sum to zero and generosity balances remain ring-fenced.

### D. LOVE / ULVEES — RE-046 / RE-047 / RE-125 / RE-160 / RE-210 / RE-290 / RE-353

1. Submit a valid isolated contribution and snapshot state before the call.
2. Inject a failure after `awardVerifiedRecoin()` commits but before value-registry, ULVEES and contribution records are appended.
3. Reload and verify that the new transaction protocol does not leave an orphan reward.
4. Test pending Owner approval, blocked anti-gaming, rejected and approved contribution states separately.
5. Confirm the contribution's status and valuation cannot imply approval or settlement when the reward remains pending.
6. Replay the same contribution request and verify one contribution, one value item, one ULVEES record and one balanced transaction.

### E. BALANCE / NEGATIVE / POSITIVE reward sources — RE-046 / RE-160 / RE-289

1. For balance evaluation and negative challenge, inject a failure after reward persistence but before the report/challenge record is appended.
2. For sandbox and descendant creation, inject before and after their shared-state commit boundaries.
3. Assert each reward references a durable source record, evidence hash and policy version.
4. Verify no reward is posted for rejected, manufactured, unverified or incomplete source evidence.
5. Verify duplicate source IDs and replays cannot produce additional awards.

### F. Owner policy backup — RE-354

1. Capture exact policy state/hash and primary/last-good bytes.
2. Replace `createPreOperationBackup()` with a deterministic `null` result.
3. Call `updateRecoinPolicy()` and assert it aborts before changing the policy.
4. Repeat with malformed/missing backup manifest and with persistence blocked.
5. On success, verify backup integrity before policy mutation and require a durable Owner action receipt.

### G. Pending approval — RE-353

1. Create a test reward above the configured approval threshold.
2. Assert status is pending and no wallet balance is credited.
3. Until the Owner-only review workflow exists, assert no public route can approve or post it.
4. After the workflow is implemented with approval, separately test Owner-only decision, rejection, duplicate decision, restart recovery and one-time balanced posting.

## 4. Harness safeguards

- Use only temporary directories created with `mkdtempSync`; remove only those test-owned directories in `finally`.
- Set singleton environment variables before dynamic import, following the existing `ws1_ws2_hardening.test.ts` pattern.
- Use deterministic test IDs and a fixed clock abstraction if later approved; do not depend on timing races or production identities.
- Every injected hook must be restored in `finally`, even when assertions fail.
- Test both primary state and `.last-good` bytes, then instantiate a fresh store to verify restart behaviour.
- Do not use Supabase, live HTTP endpoints, real credentials, production paths or actual RECOIN wallets.
- Do not convert a successful in-memory return value into a claim of durable commit. Assert the persisted state and transaction receipt independently.

## 5. Resolution register and next action

| ID | Status | Next action |
|---|---|---|
| RE-353 | Open; approval workflow absent | Owner decision on pending reward review/release design; keep pending non-posting until implemented |
| RE-354 | Open; backup failure is ignored | Owner approval required before source change; test must prove fail-closed behaviour |
| RE-355 | Open; test coverage gap documented | Owner approval required before adding dedicated RECOIN tests |
| RE-160 | Revalidated | Persistence result/commit receipt must be observable to callers |
| RE-045/046/049/113/114/125/126/210/286/287/289/290/294/295/296 | Revalidated | Preserve existing remediation records and map them to the proposed harness |

**Cycle acceptance:** the existing isolated-store fixture, private-method casting pattern and persistence-hook injection point have been traced. The proposed harness specifies exact injection boundaries, operation-specific crash points, restart assertions and safety restrictions for award, login, transfer, LOVE, BALANCE/NEGATIVE/POSITIVE, pending approval and policy backup. This is a distinct read-only design deliverable; no tests were authored or run.

**Next task — Cycle 212:** read-only review of the Cycle 208 deterministic snapshot contract against current RECOIN state types and persistence functions; define a migration-free local journal/snapshot adapter boundary and an ordered implementation dependency graph. No code, database or financial changes.
