# Recursive Earth — Startup Loader and Persistence Fault-Injection Test Specification

**Cycle:** 106  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Test design only. No test code or production code changed; no local tests executed.

## 1. Existing relevant test coverage inspected

### ws1_ws2_hardening.test.ts — 13 tests
Includes:
- non-destructive audit archive overflow;
- encrypted backup restore and rollback;
- injected last-good promotion failure during encrypted restore;
- offline reconciliation persistence failure and conflict behavior;
- checkpoint restore and displaced archive.

The injected last-good test targets confirmEncryptedBackupRestore() and verifies exact original primary/.last-good bytes after restore failure. It does not exercise ordinary persistToDisk() state commits or startup loadFromDisk() migrations.

### tests/economyAndAtomicAccess.test.ts — 5 tests
Includes “RECOIN does not reseed empty wallets when ledger history exists.” The test directly mutates in-memory store state and calls getEconomyOverview(), which exercises the ensureWallet guard. It does not construct a store from a persisted state file with missing wallets, so it does not exercise the loadFromDisk() backfill path that bypasses that guard (RE-118).

## 2. RE-150 — Startup financial backfill and malformed-ledger paths have no direct regression tests

### Root cause/evidence
No test in the 14-file package test command constructs a persisted startup fixture with:
- non-empty ledger + missing/empty wallets;
- malformed non-array RECOIN ledger;
- backup creation failure during dirty startup backfill;
- restart after failed startup migration.

Existing tests cover related store-level guards and encrypted restore rollback, not these loader paths.

### Impact
RE-118/119/120 can regress without current CI detecting them. A green test suite does not currently establish startup RECOIN data preservation.

### Solution
Add isolated startup-loader tests using temp directories and a known-good serialized state fixture. Test raw file hashes before/after, backup manifest verification, persistence state, and fail-closed behavior. Keep production files and user data untouched.

### Alternative
Extract a pure migration planner that can be unit-tested without constructing the full server store, then integration-test the commit gate separately.

### Dependencies/security/data
Store constructor injection, temp data/backup paths, deterministic backup failure hooks, no network or live database credentials.

### Verification
Run tests on Linux and Windows CI where available; assert exact bytes, hashes, in-memory state, last-good state, backup presence and readiness status.

**Approval:** test-only changes on a separate isolated branch are safe to propose; source behavior changes require Owner approval.  
**Exact next action:** add the following tests to an isolated test branch after branch creation is confirmed.

## 3. Required fault-injection cases

| ID | Fixture/failure | Required result |
|---|---|---|
| SL-01 | Valid state, non-empty ledger, missing wallets | No default wallets seeded; raw file unchanged; RECOIN writes blocked |
| SL-02 | Valid state, non-empty ledger, empty wallets | Same as SL-01 |
| SL-03 | Valid state, malformed ledger object/string | Preserve original bytes/quarantine; never replace with [] |
| SL-04 | Genuine new install, no ledger and no wallets | Only approved initialization/genesis path may seed; genesis provenance recorded |
| SL-05 | Dirty startup migration, backup archive path unwritable | Abort before persist; primary and .last-good hashes unchanged |
| SL-06 | Backup archive succeeds but manifest/read-back verification fails | Abort before persist; report backup failure |
| SL-07 | Backup verified, process crashes before primary commit | Original primary remains authoritative; verified backup retained |
| SL-08 | Primary write fails before rename | Memory and disk remain original; typed failure |
| SL-09 | Primary rename succeeds, .last-good promotion fails | Typed committed_degraded outcome; memory matches primary; redundancy stale; no false rollback |
| SL-10 | Primary and .last-good malformed | Quarantine exact raw bytes; no defaults or automatic reset |
| SL-11 | Restart after each failure point | State outcome is deterministic and matches durable commit receipt |
| SL-12 | Successful migration | Pre-migration backup hash verifies before mutation; new state schema validates; restore reproduces original state |

## 4. Test harness design

1. Use a temp directory for dataFile and backupRoot.
2. Create a valid store fixture, serialize exact state and record SHA-256.
3. Modify only the fixture bytes to represent each missing/malformed field.
4. Reconstruct RecursiveEarthStore from that dataFile to exercise real loadFromDisk.
5. Inject backup manager/atomic writer failures at named points without altering production source.
6. Assert primary, .last-good, backup archive and manifest bytes/hashes.
7. Assert in-memory state and persistenceBlockedOnCorruption/readiness flags.
8. Restart a fresh store instance from the same directory and re-assert.
9. Never use real user data, canonical roots, live backups or Supabase.
10. Do not treat a test that merely throws as a pass; assert preservation and recovery outcomes.

## 5. Cycle acceptance and preservation

Read-only inspection of current test files and CI wiring. No code/test/workflow changes; no local test execution; no database, backup, permission, secret, canonical root or protected descendant touched.

RE-150 has root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. RE-118–RE-120 remain unresolved and must be revisited until the tests and source corrections are actually implemented and independently verified.

**Next cycle:** Cycle 107 — design a pure migration planner and typed startup persistence outcome contract that prevents default seeding/reset and requires verified backup before state mutation; keep it as an isolated design artifact.
