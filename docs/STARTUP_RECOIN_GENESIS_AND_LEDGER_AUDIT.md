# Startup Migration, Pre-Migration Backup Gate and RECOIN Genesis Audit

**Cycle:** 184  
**Scope:** startup schema backfill ordering, pre-migration backup failure behavior, automatic RECOIN wallet seeding and immutable ledger provenance.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `loadFromDisk()`, pre-migration snapshot/backup handling, `createDefaultWallets()`, RECOIN wallet migration and initial ledger defaults. No app restart, state-file read, backup creation, wallet/ledger inspection, transaction, issuance, database/Supabase action or production operation occurred.

## Positive controls confirmed

- Startup migration captures a `preMigrationSnapshot` and attempts a pre-migration backup before persisting schema backfills.
- Migration changes are accumulated in the parsed state and persisted only when the migration marks the state dirty.
- The migration preserves existing wallet IDs and adds only missing default IDs when a non-empty wallet array already exists.
- This audit did not inspect live local state, so it does not claim that the current project has missing wallets or that this migration has run.

## Finding RE-284 — startup backfill can seed RECOIN balances without an explicit Owner-approved genesis action

**Root cause:** during startup backfill, `loadFromDisk()` calls `createDefaultWallets()`. If `recoin_wallets` is absent or empty, it replaces it with the full seeded wallet set. If the array is non-empty but missing default wallet IDs, it appends those default wallets. The helper assigns non-zero balances: treasury 10,000,000; reserve 2,500,000; and a default generosity balance of 100,000 for each user (or the configured generosity allocation). The migration path does this automatically when startup backfill runs; no separate Owner approval or genesis transaction is required by the inspected code.

**Impact/evidence:** a missing, empty or partial wallet collection can cause startup migration to create internal RECOIN balances, including treasury/reserve/user allocations. This is an issuance/seed operation in the platform's internal economic ledger, even though the policy describes RECOIN as an internal non-market unit. It conflicts with the current Owner boundary against unapproved RECOIN seeding/financial commitments. The code inspection does not establish whether the current local state meets the migration condition or whether any such balances were actually created.

**Preferred solution:** remove automatic non-zero wallet seeding from ordinary startup migration. Treat missing/empty wallet data as an integrity/initialization blocker: preserve the original state, keep RECOIN issuance/transfers disabled or read-only, and present an Owner-only genesis review. Create balances only through a separately approved, explicit, immutable genesis operation with defined supply, allocation, reserve and reconciliation rules.

**Alternative:** permit automatic creation of zero-balance wallet shells only, with all balances frozen at zero until the Owner explicitly approves and records genesis issuance. This preserves account structure without creating unverified value.

**Dependencies/resources:** Owner-approved RECOIN genesis policy; exact total-supply and allocation decision; wallet/ledger reconciliation specification; state migration compatibility; pre-operation backup and durable commit gates from RE-283/RE-160.

**Security/data implications:** do not modify existing wallets or balances, transfer/seed units, alter RECOIN policy, or change live state during remediation without explicit Owner approval. Existing records and balances must be preserved exactly. No database or external financial system is involved in this read-only audit.

**Verification criteria:** isolated fixtures with absent, empty, partial and complete wallet arrays; default migration must not create non-zero balances without an approved genesis flag and Owner-authenticated action; zero-balance shells remain frozen; approved genesis creates immutable ledger entries and wallet changes atomically; total supply/reconciliation assertions pass; failed backup/persistence leaves original state and balances unchanged; no automatic transfer or reward is emitted.

**Approval/status:** any genesis issuance or wallet migration behavior change requires explicit Owner approval. Inspected; automatic seed path confirmed statically; preferred/alternative solutions designed; no live state, backup, wallet or ledger operation; no runtime tests; not independently verified.

## Finding RE-285 — seeded RECOIN wallet balances have no corresponding genesis ledger entries

**Root cause:** `createDefaultWallets()` directly assigns non-zero `balance`, `earned_balance` and `generosity_balance` values. The inspected initial-state default sets `recoin_ledger: []`; startup migration also initializes a missing `recoin_ledger` to an empty array before it seeds wallet balances. No matching immutable genesis ledger entries are created by the wallet helper.

**Impact/evidence:** if this seed path runs, wallet balances can exist without a corresponding immutable transaction/issuance history. The ledger cannot prove provenance, authority, timestamp, supply effect or allocation basis for those balances. This makes balance reconciliation and auditability incomplete and risks treating unverified seeded units as confirmed financial value. This is a separate accounting-integrity issue from whether issuance was authorized. No live wallet/ledger data was inspected.

**Preferred solution:** require every non-zero wallet balance to be derivable from an immutable, validated ledger history. If genesis is approved, create explicit genesis ledger entries (issuer, source, destination, amount, currency/unit, policy version, Owner authorization, timestamp, idempotency key and provenance) in the same atomic transaction as wallet balances. Add an invariant that recomputes each wallet balance from the ledger and blocks spending/transfers when reconciliation fails.

**Alternative:** keep all automatically created wallet shells at zero and require a separate Owner-reviewed genesis import with a signed manifest and independent reconciliation before balances become spendable.

**Dependencies/resources:** RECOIN ledger schema and transaction model; Owner authorization contract; atomic commit/idempotency design; independent balance reconciliation; compatibility treatment for any legacy balances.

**Security/data implications:** do not infer or fabricate historical ledger entries for existing balances. Preserve the current records and mark unverified balances as unconfirmed/frozen only through an approved migration. Do not initiate any transaction or external financial commitment.

**Verification criteria:** every non-zero balance maps to a complete immutable ledger chain; ledger replay equals wallet snapshot exactly; duplicate genesis idempotency key cannot issue twice; partial wallet/ledger write rolls back as one transaction; unverified/missing provenance blocks spending and reward use; audit report distinguishes verified, unverified and simulated values; independent reconciliation passes.

**Approval/status:** RECOIN accounting schema and any balance freeze/genesis migration require explicit Owner approval. Inspected; wallet/ledger provenance gap confirmed statically; preferred/alternative solutions designed; no live data/ledger access or runtime tests; not independently verified.

## Revalidation — existing backup and persistence findings

- **RE-283:** startup migration catches pre-migration backup failure, records a failure event, then still calls `persistToDisk(parsed)` and returns the migrated state. Thus startup itself is another caller that does not enforce the backup as a hard precondition.
- **RE-160:** if `persistToDisk(parsed)` fails, the void method records `lastPersistError` but startup still returns parsed state; startup does not fail closed on the inspected path.
- **RE-261:** pre-migration backup uses `createBackupBundle()`, which invokes the current automatic backup-pruning behavior; this remains in conflict with the no-deletion instruction. No backup operation occurred.
- These are revalidations of existing findings, not new IDs.

## Remediation register and cycle acceptance

- RE-284: inspected; automatic startup RECOIN seed behavior confirmed statically; Owner-approved genesis or zero-balance shell alternatives designed.
- RE-285: inspected; non-zero wallet balances can be created without genesis ledger entries; atomic immutable issuance/reconciliation solution designed.
- RE-283/RE-160/RE-261 revalidated; no duplicate IDs.
- No restart, state-file inspection, backup, wallet/ledger read, issuance, transfer, database/Supabase change or production operation occurred.
- **Exact next action:** Cycle 185 — audit RECOIN wallet balance calculation, ledger replay/reconciliation, transaction write ordering and idempotency across all issuance/debit/transfer/reward paths. Read-only source review; do not execute or simulate a live transaction.
- **Meaningful cycles completed:** 125
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** two distinct RECOIN authorization/accounting defects have root causes, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Existing startup backup/persistence issues are revalidated without double-counting.
