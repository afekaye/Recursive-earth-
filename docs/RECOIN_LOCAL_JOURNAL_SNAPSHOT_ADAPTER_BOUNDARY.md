# Cycle 212 — RECOIN Migration-Free Local Journal and Snapshot Adapter Boundary

**Status:** Accepted read-only architecture and dependency design; no source, database, backup or production changes.
**Cycle:** 212
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`
**Source blobs:**
- `server/store.ts` — `030aee399229c5a0a5975eac80343fec101173f3`
- `src/types/recursiveEarth.ts` — `63d8080a99b1c85dc54f77008f1e11fa5ac2f216`
- `server/backupManager.ts` — `9d104e748da7a49322f725c874537427a22600b8`
- `server.ts` — `3342b3c8422bfbcc060c236d071ca68e5b3f853b`
- Cycle 208 snapshot contract — `684f398b565a3533f6673ad243bc8c47e050a8ba`
**Mode:** Read-only inspection and design. No code, migration, backup operation, database/Supabase change, wallet mutation or financial operation was performed.

## 1. Executive recommendation

Introduce a **migration-free, local-only RECOIN accounting adapter** in stages. Preserve every legacy wallet, ledger entry, policy, contribution, value-registry record and ULVEES record. Do not auto-seed, round, infer, rewrite or delete legacy data.

For the first approved implementation phase, use an optional versioned `recoin_accounting` envelope inside the existing `RecursiveEarthState` JSON document. This keeps the new snapshot/journal in the same state object that the current backup bundle already serializes, avoids SQL/Supabase migrations, and provides a single candidate-state commit boundary. Keep legacy fields intact as compatibility projections; the new validator classifies them as `unverified_legacy` unless their provenance and accounting invariants are demonstrably complete.

**Critical gate:** do not integrate the envelope into backup creation/import until the active-main automatic backup-pruning conflict is resolved. Current `main` still calls `pruneBackups()`, which deletes old archive/manifest pairs. PR #37, which removes that behaviour, remains an open Draft and has not been merged. No backup was created or pruned during this audit.

## 2. Current-main compatibility facts

### 2.1 Existing state container

`RecursiveEarthState` is an internal interface in `server/store.ts:131–186`. It currently contains optional legacy fields:
- `recoin_policy`
- `recoin_ledger`
- `recoin_wallets`
- `love_contributions`
- `value_registry`
- `ulvees_exchanges`
- `login_award_timestamps`
- `awarded_login_session_ids`

There is no `recoin_accounting` envelope in current main. `RecoinLedgerEntry` and `RecoinWallet` are defined in `src/types/recursiveEarth.ts:859–873` and `1060–1073`; they do not contain the full transaction/event schema required by Cycle 208.

### 2.2 Load and validation behaviour

- `isValidLoadedState()` at `server/store.ts:826–833` validates core fields (users, Owner, policies, sectors, descendants). It does not validate RECOIN wallet entries, ledger entries or an accounting envelope.
- `hasValidBackupStructure()` at `server/backupManager.ts:129–221` checks that `recoin_wallets` and `recoin_ledger` are arrays when present, but does not validate their elements or any transaction/accounting invariants.
- `loadFromDisk()` at `server/store.ts:1941+` hydrates missing `recoin_policy` and legacy wallet structures. At lines 2281–2301 it initializes an absent/empty ledger and seeds default wallets if `recoin_wallets` is missing/empty; it also appends missing seeded wallet IDs to a partial wallet array.
- The seeding path uses `generosity_allocation_per_user || 100000`; an Owner-set zero can be treated as a missing value. These are existing RE-284/285 issues, not safe migration behaviour.
- `persistToDisk()` at `server/store.ts:2570–2604` returns void and writes the primary state and `.last-good` sequentially. It can report an error internally without returning a typed commit result.

**Adapter rule:** reading an old state must not create wallets, issue value, change bucket values, round numbers, fill missing counterparties or silently “repair” financial history. Validation returns classifications and evidence only.

### 2.3 Backup and restore behaviour

- `createBackupBundle()` at `server/backupManager.ts:302–346` serializes the full state object as JSON, compresses it and writes an archive plus manifest. An optional state envelope would therefore be included automatically.
- The same method calls `pruneBackups(backupDir)` after creation. The current function deletes stale archive and manifest files with `fs.unlinkSync` beyond configured retention thresholds. This violates the Owner's preservation rule.
- PR #37 (`safety/preserve-all-backups-no-auto-pruning`, head `30cf28527afc5c7db99e9dba1b5a0ad6fdf8c40e`) removes pruning and adds exclusive no-overwrite creation plus retention tests. It is still Draft/open/unmerged; platform compatibility and storage-capacity follow-up remain outstanding. **Do not merge or deploy it as part of this cycle.**
- `computeStateRecordCounts()` currently counts only `recoin_wallets` and `recoin_ledger`; it does not count journal events, transactions, snapshot version or accounting hash.
- `verifyBackupRestorability()` verifies manifest/archive/state hashes, decompression, JSON, generic structure and record counts; it does not run the RECOIN accounting validator.
- `previewEncryptedBackupImport()` at `server/store.ts:8745–8855` decrypts and validates using `isValidLoadedState`, computes a diff and stages the payload. It does not validate RECOIN accounting.
- `confirmEncryptedBackupRestore()` at `server/store.ts:8858–9065` checks staged payload SHA, generic structure, pre-restore backup and post-write file/hash/counts. It does not re-run a RECOIN accounting validator before restore commit.

## 3. Recommended adapter boundary

### 3.1 Components

| Component | Responsibility | Side effects |
|---|---|---|
| `RecoinLegacyReader` | Read current `recoin_wallets`, `recoin_ledger`, policy, login guards, LOVE, value-registry and ULVEES records; classify each record with provenance/completeness | None |
| `RecoinSnapshotValidator` | Pure deterministic validation of a versioned snapshot; produce `valid`, `valid_with_warnings`, `unverified_legacy`, `invalid` or `incomplete_history` | None; must not repair or mutate |
| `RecoinAccountingEnvelope` | Optional versioned envelope stored within `RecursiveEarthState` | Data only |
| `RecoinJournalService` | Build transaction groups, event hash chain, idempotency index and projected wallet snapshot | Candidate state only until commit |
| `RecoinPersistenceAdapter` | Validate candidate state and commit the complete accounting envelope plus projections through one observable state commit | One durable commit boundary |
| `RecoinBackupAdapter` | Validate envelope during backup verification/import preview and recheck exact staged payload before restore | Read-only validation; no automatic repair |

The adapter must be the only future write path for RECOIN. Routes must not directly mutate `recoin_wallets`, `recoin_ledger` or the new envelope.

### 3.2 Optional state envelope — proposal only

Add a versioned optional property to the internal `RecursiveEarthState` interface only after Owner approval:

- `schema_version`
- `source_state_sha256`
- `policy_sha256`
- `currency` and `unit_precision`
- `history_completeness` with supporting evidence
- `wallet_snapshot`, sorted by stable wallet ID
- `journal_events`, append-only and ordered by sequence/event ID
- `transactions`, grouped debit/credit legs
- `idempotency_index`, durable and independent of display pagination
- `legacy_mapping`, source counts and classifications
- `aggregates`, deterministically derived
- `snapshot_content_hash` over canonical content

The envelope is optional so existing state files remain loadable. Absence means `legacy_uninitialized`, not zero balances and not permission to seed. Malformed envelope means validation failure/Owner review; never silently discard it or replace it with a default.

### 3.3 Commit protocol

1. Authenticate actor and validate server-side permission, Owner policy, wallet status, amount precision, source evidence and approval requirements.
2. Derive a stable idempotency key and request-payload hash; reject key reuse with a different payload.
3. Build a complete candidate state clone: transaction header, debit/credit legs, source/evidence/approval references, event sequence/hash chain, idempotency receipt and new wallet projection.
4. Run the pure accounting validator against the candidate. No live in-memory state is changed yet.
5. Commit the candidate through one state-file atomic write and return a typed result containing transaction ID, event range, state SHA-256 and commit status.
6. Only after primary-state commit is verified should the in-memory state be replaced and the caller receive a durable receipt.
7. If the primary commit succeeds but `.last-good` promotion fails, report `committed_recovery_degraded`; do not pretend the transaction failed or replay it blindly.
8. If the outcome is ambiguous after a crash, query the durable idempotency index and return the existing receipt or a typed unresolved state. Never create a new transaction ID for a retry.
9. Audit event, journal legs, wallet projection and linked LOVE/value/ULVEES records must commit as one logical transaction.

Current `persistToDisk()` cannot yet satisfy this protocol because it returns void, mutates failure status internally and writes primary/`.last-good` sequentially. A typed commit API and candidate-state boundary are prerequisites.

## 4. Storage option assessment

### Option A — envelope embedded in the existing state JSON

**Recommended first implementation phase.**
- No SQL/Supabase migration.
- No new backup sidecar format; existing backup serialization captures the envelope.
- Primary state and journal/snapshot are part of one atomic primary-file candidate.
- Legacy records remain in their existing fields and are not rewritten.
- Main drawback: the append-only journal grows the state file. No truncation is allowed; any later segment/archive design must have a verified manifest and no-delete retention.

### Option B — separate append-only journal sidecar

Potentially better for long-term volume, but not a safe first step:
- Requires a transaction manifest/commit protocol across journal, snapshot and state files.
- Must handle crash after journal append but before projection update by replaying only committed transaction groups.
- Backup creation/import/restore must package and verify every segment plus manifest.
- Current backup retention pruning and incomplete archive inventory make this option blocked.
- Requires additional recovery tests and Owner approval of the multi-file commit semantics.

Do not create either format until the Owner approves the accounting semantics and the backup-preservation dependency is resolved.

## 5. Backup validation insertion points

1. **Backup verification:** after generic state/hash validation, run the pure RECOIN validator and attach its deterministic result to the verification report. Do not mutate the backup.
2. **Import preview:** after decryption and payload hash verification, validate the exact staged state; include RECOIN status, totals, completeness and warnings in the Owner-only preview/diff.
3. **Restore confirmation:** after staged-file SHA verification and before pre-restore/live-state commit, re-run the validator against the exact staged bytes and compare the snapshot hash/result to the preview. If invalid/incomplete, abort before writing live state.
4. **Post-restore verification:** verify the restored accounting envelope, event chain, transaction balances, projection totals and snapshot hash before promoting `.last-good`.
5. **Manifest/counts:** extend counts with snapshot version, event count, transaction count, highest sequence, completeness and snapshot hash. Never count only the bounded legacy display ledger as complete history.

No restore path may auto-fund, auto-repair, synthesize genesis entries or infer missing debit legs.

## 6. Ordered implementation dependency graph

| Order | Stage | Prerequisite / exit gate |
|---:|---|---|
| 0 | Owner approves accounting semantics: smallest unit, bucket equations, issuance funding, mirror accounting, genesis entries and approval thresholds | No code or data mutation |
| 1 | Resolve backup-preservation blocker: review PR #37, platform compatibility and non-destructive capacity pause/forecast plan | No automatic deletion; tests pass in supported environments |
| 2 | Add type-only versioned envelope definitions, without changing legacy fields or SQL | Type checks; no startup seeding |
| 3 | Implement read-only legacy reader and pure deterministic validator | Golden vectors classify all current legacy shapes; no mutation |
| 4 | Add shadow-mode snapshot generation and compare wallet projections/ledger without writing or changing balances | Differences are reported, not repaired |
| 5 | Add candidate-state commit API with typed durable result and failure injection | Atomicity/restart tests pass in temporary state |
| 6 | Add journal writer, transaction/idempotency model and deterministic snapshot projection | Double-entry, frozen, precision, supply and replay tests pass |
| 7 | Integrate RECOIN validator into backup verification/import preview/restore confirmation | Backup retention safeguard merged; no restore bypass |
| 8 | Migrate one RECOIN mutation family at a time behind Owner-controlled activation | Each route passes positive/negative/replay/failure/restart tests |
| 9 | Owner review of legacy classifications and staged rollout | No financial activation without explicit approval |

This is an ordered dependency graph, not permission to implement any stage. SQL/Supabase changes are not required for this local-only proposal.

## 7. Existing findings revalidated

- **RE-067 / RE-164 / RE-203 / RE-261:** active main backup creation still calls destructive `pruneBackups()`; PR #37 remains Draft/open/unmerged.
- **RE-284 / RE-285:** startup `loadFromDisk()` seeds missing/empty wallets and can append missing defaults; `generosity_allocation_per_user || 100000` can treat zero as unset. Startup must not issue funds.
- **RE-114 / RE-286 / RE-045 / RE-287:** bounded legacy ledger and non-double-entry transfer cannot certify complete accounting.
- **RE-160:** persistence returns void and callers cannot verify a durable commit.
- **RE-326 / RE-327 / RE-328 / RE-351:** backup import lineage, diff, failed-restore durability and RECOIN accounting validation need integration.
- **RE-353 / RE-354 / RE-355:** pending approval workflow, pre-operation backup gate and RECOIN transaction test coverage remain open.

No new issue ID was needed; Cycle 212 is an architecture/dependency deliverable and revalidation of existing findings.

## 8. Resolution register and next action

| Finding | Status | Next action |
|---|---|---|
| RE-067/164/203/261 | Open; current-main deletion confirmed | Owner review of PR #37 and platform/capacity controls; do not create backups through the current path |
| RE-284/285 | Open; startup funding path confirmed | Owner approval required before changing startup migration; no auto-seeding in the proposed adapter |
| RE-160 | Open; typed commit result required | Keep all new adapter writes disabled until candidate-state commit is verified |
| RE-353/354/355 | Open; remedies documented | Preserve their separate approval/test gates |
| Snapshot adapter | Design only | Owner approval required before any type, source, backup or data change |

**Cycle acceptance:** the current state types, startup hydration, persistence, backup creation, backup validation, import preview and restore confirmation were mapped to a migration-free local adapter boundary. The recommended envelope preserves legacy data and requires no database migration. Backup retention and startup seeding are recorded as hard blockers; no source or backup operation was run.

**Next task — Cycle 213:** read-only compatibility audit of PR #37's no-overwrite publication approach and non-destructive capacity-management design, including Android/Termux, Windows and network-filesystem limitations. Do not merge, deploy, create or delete backups.
