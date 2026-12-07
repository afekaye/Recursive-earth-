# RECOIN — Read-Only Wallet / Ledger Reconciliation and Startup Recovery Audit

**Cycle:** 96  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Source-only reconciliation model. No live wallet records, balances, backup contents or database rows were read.

## 1. Source-defined opening balance model

Current-main server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3 defines these defaults in createDefaultWallets():

| Wallet class | Source-defined starting balance | Bucket |
|---|---:|---|
| Treasury | 10,000,000 | earned_balance |
| 15-Year reserve | 2,500,000 | generosity_balance |
| POSITIVE / NEGATIVE / BALANCE / AFEKAYE / WILL pools | 0 | all zero |
| Each user wallet | 100,000 default | generosity_balance |
| Descendant wallets | 0 | all zero |

The same function creates user wallets with generosity allocation; ensureWallet() can create a missing user wallet with initialGenerosity. No corresponding genesis/allocation ledger posting is created by either path. These are code-defined defaults, not evidence of actual live wallet balances or Owner-approved financial issuance.

The persisted ledger is truncated to 300 entries by awardVerifiedRecoin() and awardLoginCoin() (RE-114). Transfer entries may be removed by a later award/login operation.

## 2. RE-118 — Startup backfill can reseed wallets even when ledger history exists

### Root cause and evidence
- ensureWallet() explicitly checks whether ledger history exists and throws if wallet records are missing, to prevent automatic wallet reinitialization.
- loadFromDisk() startup backfill does not use that guard. If recoin_wallets is missing or empty, it assigns createDefaultWallets() even when parsed.recoin_ledger contains history.
- isValidLoadedState() does not validate RECOIN wallet/ledger shape before the migration path accepts the state.

### Impact
A structurally accepted state with financial history but missing wallet records can be automatically assigned new Treasury/reserve/user balances during startup. Those balances may not match the historical ledger. This can create unexplained value and break reconciliation.

### Solution
Before startup backfill:
1. validate RECOIN ledger and wallet structures independently;
2. if ledger history exists but wallet records are missing/empty, do not seed defaults;
3. preserve original raw state bytes and mark RECOIN persistence/reconciliation blocked;
4. recover from a verified backup or present a read-only reconciliation report for Owner review;
5. create genesis/opening balances only after explicit Owner approval and verified provenance.

### Alternative
Quarantine only the RECOIN subdocument while keeping unrelated app sectors available in read-only mode, provided the original raw bytes and whole-state checksum remain preserved.

### Dependencies/security/data
RE-117 genesis policy, RE-114 full ledger, backup verification RE-068, startup migration gate and RE-060/073 typed persistence. No live balance repair.

### Verification
Synthetic state with >0 ledger entries and missing/empty wallets must not seed defaults or persist. Verify original file hash unchanged and RECOIN writes blocked. Valid empty-ledger/new-install fixture follows an explicitly approved genesis path.

**Approval:** startup and financial migration changes require Owner approval.  
**Exact next action:** add a fail-closed startup invariant for ledger-history + missing-wallet combinations in an isolated test proposal.

## 3. RE-119 — Startup loader replaces malformed RECOIN ledger with an empty array

### Root cause and evidence
loadFromDisk() accepts a state through isValidLoadedState(), which checks users/Owner/policies/sectors/descendants but does not validate recoin_ledger. If parsed.recoin_ledger is not an array, the backfill assigns an empty array and marks the state dirty. It does not preserve the malformed value in a separate quarantine record or block financial operations.

### Impact
A state file with valid top-level structure but a malformed/mis-typed RECOIN ledger can have its financial history silently replaced by []. The subsequent startup backfill may persist that replacement, making recovery dependent on a pre-operation backup.

### Solution
Treat malformed financial fields as corruption, not an empty default:
- validate ledger schema and every entry before startup migration;
- preserve the original field/raw state and hash in quarantine;
- do not replace with [] if non-empty/malformed data existed;
- block RECOIN mutations and require verified restore or Owner-reviewed repair;
- distinguish new-install absence from malformed historical data.

### Alternative
Store RECOIN as a separately checksummed versioned subdocument so corruption can be isolated without rewriting unrelated state.

### Dependencies/security/data
Strict RECOIN schema, quarantine format, backup recovery, typed persistence and Owner review.

### Verification
Fixtures: missing ledger on genuine new install; absent ledger in legacy state; object/string instead of array; array with malformed entry; truncated JSON; duplicate IDs. Only the approved new-install case may initialize empty; malformed historical data must remain byte-preserved and blocked.

**Approval:** startup data-recovery behavior requires Owner approval.  
**Exact next action:** add malformed-ledger quarantine and fail-closed tests to the isolated persistence proposal.

## 4. RE-120 — Startup migration persists even when pre-migration backup creation fails

### Root cause and evidence
When loadFromDisk() detects dirty startup backfill, it attempts createBackupBundle() and records BACKUP_PRE_OP_CREATED on success. In catch, it records BACKUP_CREATE_FAILED with critical severity, but then unconditionally calls persistToDisk(parsed) after the try/catch. The migration therefore proceeds even if the safety backup failed.

### Impact
The original state may be rewritten by startup migration without a verified pre-migration recovery point. This is especially dangerous when the same backfill resets malformed RECOIN history or reseeds wallets (RE-118/119).

### Solution
Make startup backfill transactional:
- require successful backup creation and read-back/hash verification before any mutation is persisted;
- if backup fails, leave primary and .last-good bytes unchanged, set a durable/readiness-blocked state and do not continue;
- report the exact migration/backup failure to Owner;
- allow non-financial safe UI startup only if it cannot mutate the protected state.

### Alternative
Create a verified byte-for-byte immutable pre-migration copy using an independently protected storage path; if neither backup mechanism succeeds, abort the backfill.

### Dependencies/security/data
RE-067/068/092, typed backup result, RE-060/073 persistence outcome, startup readiness status and failure tests.

### Verification
Inject archive write, manifest write, verification, disk-full and directory-fsync failures during startup backfill. Assert no primary/.last-good bytes change and startup reports degraded/read-only. Successful path verifies backup hash before persist and can restore original bytes.

**Approval:** startup persistence/backup changes require explicit Owner approval.  
**Exact next action:** add a hard pre-migration backup gate and test the failure path in an isolated startup fixture.

## 5. Read-only reconciliation method

Before any future migration, produce a report with:
- wallet ID/type/owner and each balance bucket;
- sum of full verified ledger postings by wallet;
- expected opening/genesis balance;
- unexplained difference;
- duplicate or missing event IDs;
- missing source/destination transfer postings;
- truncated-history warning where older events are not recoverable;
- provenance source (current state, verified backup, audit archive, Owner-approved opening balance).

Do not infer balances from recipient email totals or treat valuation units as money. Do not auto-correct differences.

## 6. Cycle acceptance and preservation

Source-only review of current-main store defaults, startup loader and wallet methods. No live wallet/balance/ledger/backup contents, database rows, secrets or user data read. No startup, restore, backup, SQL or financial mutation executed.

RE-118–RE-120 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. RE-117 genesis provenance remains open.

**Next cycle:** Cycle 97 — inspect all RECOIN transaction/award call sites and authorization routes, map each source to its verification evidence and approval path, and identify unverified issuance paths; no awards or transfers.
