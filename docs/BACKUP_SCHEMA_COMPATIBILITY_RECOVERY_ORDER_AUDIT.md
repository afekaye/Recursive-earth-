# Recursive Earth — Backup Schema Compatibility and Recovery Candidate Ordering Audit

**Cycle:** 111  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source review. No live backup, manifest, state file or migration was accessed or modified.

## 1. Evidence inspected

- `src/types/recursiveEarth.ts`, blob `63d8080a99b1c85dc54f77008f1e11fa5ac2f216`:
  - local `BackupManifest` has no `schema_version`, archive `format` or compression version;
  - `BackupRecordCounts` defines users, sectors, descendants, version history, UCRE, RECOIN wallets/ledger, checkpoints, audit logs, quantum experiments and AFEKAYE sessions;
  - encrypted export bundle has explicit format `recursive-earth-encrypted-backup-v1` and schema version `1.0.0`.
- `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`:
  - local archive is raw JSON compressed with gzip;
  - `listBackupManifests` sorts manifest strings by `created_at` descending without parsing or validating timestamp format;
  - `verifyBackupRestorability` compares only nine of the eleven fields in `BackupRecordCounts`;
  - `recoverStateFromBackups` tries `.last-good`, then the first verified archive from the sorted manifest list.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`:
  - `isValidLoadedState` accepts a minimal subset (owner user, policies, sectors and descendants);
  - the normal valid-primary startup path applies a substantial migration/defaulting block to optional fields;
  - corrupt-primary and missing-primary recovery paths accept `recoverStateFromBackups` output and persist/return it without running that same migration/defaulting block.
- Existing test directory contains no dedicated local-backup manifest schema/version or old-backup migration test.

## 2. RE-172 — Local backup manifest and archive format are unversioned

### Root cause and evidence

The local `BackupManifest` does not contain a schema version or archive-format version. The archive is implicitly gzip-compressed JSON. The separate encrypted bundle type is explicitly versioned, but the local backup format is not.

### Impact

Future code cannot reliably distinguish legacy manifest/state formats, compression changes or migration requirements. An older archive may be rejected by current validators or accepted without the correct migration path. Compatibility behavior is implicit rather than a stable, testable contract.

### Solution

Add a versioned local manifest with explicit `manifest_schema_version`, `archive_format`, `compression`, `state_schema_version`, `created_by_release`, and required checksum/count fields. Preserve existing unversioned manifests as immutable legacy-v1 artifacts; do not rewrite them. Route each version through an explicit read-only parser and pure migration chain that produces a new in-memory current-schema candidate while retaining the original archive and manifest bytes.

### Alternative

Maintain a versioned sidecar index for old manifests without changing original files, but this still needs a stable mapping from legacy archive format to migration code.

### Dependencies/security/data implications

Requires a schema registry, migration version policy and fixtures for every historical format. No migration may delete or rewrite source backups. Unsupported formats must be reported and preserved for Owner review, not skipped silently.

### Verification

Load synthetic fixtures for every supported legacy/current manifest and state schema. Assert original bytes remain unchanged, checksums still match, migrations are deterministic/idempotent, and unsupported versions fail closed with clear diagnostics.

**Approval:** backup schema and migration changes require Owner approval.  
**Exact next action:** define the local backup v1 compatibility contract and versioned v2 manifest proposal.

## 3. RE-173 — Recovery accepts legacy state but bypasses normal startup migrations/defaults

### Root cause and evidence

`isValidLoadedState` requires only an owner user, policies, sectors and descendants. It does not require many optional state collections/fields. The normal primary-file startup path fills missing fields (for example connection channels, desktop preferences, anti-RE policy and other defaults) and persists the migrated state. By contrast, when primary is corrupt or missing, `recoverStateFromBackups` returns a state passing the minimal validator; the recovery branch adds audit metadata and calls `persistToDisk(recState)` without executing the same migration/defaulting pipeline.

### Impact

A structurally acceptable older backup may be selected but returned with missing current-version fields. Runtime behavior can differ depending on whether the same state was loaded from primary or from backup; modules may see undefined collections/configuration or skip required defaults. The state may be persisted in this partially migrated form.

### Solution

Create one pure `normalizeAndMigrateLoadedState` pipeline and invoke it for primary, last-good and archive-recovered candidates before publishing or persisting. The pipeline must be version-aware, deterministic, idempotent, non-destructive and validated after each migration. Preserve the original backup bytes and produce a separate migrated in-memory candidate; commit only after the candidate passes current structural and semantic invariants.

### Alternative

Keep each legacy state schema immutable and add version-specific adapters that map to a current canonical in-memory representation. Do not mutate the archive.

### Dependencies/security/data implications

Requires explicit state schema versions, migration functions, regression fixtures and a rollback-safe candidate commit. Canonical roots, descendant lineage, Owner identity, wallets, ledgers and audit history must remain unchanged unless a separately approved migration explicitly preserves them.

### Verification

For each historical fixture, load it through primary, last-good and archive recovery paths and compare normalized state hashes/counts. Assert all paths produce the same canonical state, migration is repeatable, and original backup/archive/manifest bytes remain identical. Inject migration failure and assert no primary/last-good overwrite.

**Approval:** state migration and recovery changes require Owner approval.  
**Exact next action:** design one shared migration pipeline and create synthetic legacy-state fixtures.

## 4. RE-174 — Backup candidate ordering trusts unvalidated lexicographic timestamps

### Root cause and evidence

`listBackupManifests` sorts `created_at` strings lexicographically and accepts a manifest when only `id` and `archive_filename` are strings. It does not validate canonical UTC ISO format, parseability, timezone normalization, timestamp bounds or consistency with the timestamp embedded in the backup ID. `recoverStateFromBackups` uses that ordering and returns the first valid candidate.

### Impact

A malformed, differently offset or tampered timestamp can place an older valid archive ahead of a newer one. When primary and last-good are unavailable, recovery may select a stale state even though a newer verified backup exists. This is a selection-integrity risk; archive checksum verification alone does not establish chronological correctness.

### Solution

Validate timestamps as canonical UTC ISO-8601 with strict parse/round-trip checks and plausible bounds. Add a monotonic backup sequence/generation number bound to the manifest and backup ID. Sort by verified numeric timestamp/sequence; preserve invalid manifests in an untrusted inventory and exclude them from automatic recovery until Owner review. Never mutate or delete the invalid artifact.

### Alternative

Use a signed/hashed append-only backup creation index with monotonically increasing sequence numbers; manifest timestamps remain descriptive metadata only.

### Dependencies/security/data implications

Requires versioned manifest schema, stable sequence source and a recovery ordering policy. Do not infer the latest backup from filesystem mtime alone and do not delete older backups.

### Verification

Test UTC and offset timestamps, invalid dates, future dates, duplicate timestamps, sequence gaps, sequence rollback and mismatched ID timestamps. Assert recovery chooses the highest verified generation and preserves all candidates.

**Approval:** backup ordering changes require Owner review.  
**Exact next action:** specify strict timestamp/sequence validation and an Owner-visible invalid-manifest inventory.

## 5. RE-175 — Backup record-count verification omits quantum experiments and AFEKAYE sessions

### Root cause and evidence

`BackupRecordCounts` includes `quantum_experiments` and `afekaye_sessions`, and `computeStateRecordCounts` calculates both. However, `verifyBackupRestorability` compares users, sectors, descendants, version history, UCRE, RECOIN wallets/ledger, checkpoints and audit logs only; it does not compare the quantum experiment or AFEKAYE session counts.

### Impact

The report can mark `counts_match_manifest` true even if those two manifest counts are wrong. State SHA-256 still protects the actual archive bytes against an unmodified manifest, but the advertised record-count reconciliation is incomplete and can mislead recovery review.

### Solution

Compare every defined `BackupRecordCounts` field in one shared exhaustive helper, and reject missing, negative, non-integer or unknown count fields for versioned manifests. Keep legacy compatibility explicit and report unsupported count dimensions rather than silently omitting them.

### Alternative

Generate the count comparison dynamically from a canonical count-field registry shared by creation, verification and reporting.

### Dependencies/security/data implications

Requires a single source of truth for record-count fields and regression fixtures. No backup or state data should be changed.

### Verification

Create synthetic backups with each count field independently mismatched, including quantum experiments and AFEKAYE sessions. Assert verification fails the count check for every mismatch and reports the exact field. Test newly added count fields to ensure the comparison cannot silently omit them.

**Approval:** verification logic change requires review; no backup data changes.  
**Exact next action:** add an exhaustive count-field comparator and test all count dimensions in an isolated fixture.

## 6. Cycle acceptance and preservation

Read-only type/source/test-inventory review. No backup access, manifest verification, archive read, recovery, migration, database, permission, canonical-root or protected-descendant operation occurred. No tests run.

RE-172–RE-175 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. RE-164–171 remain open and are not replaced by these findings.

**Next cycle:** Cycle 112 — inspect encrypted backup import/restore format validation, KDF/AEAD parameter bounds, staged import lifecycle and cleanup safeguards; verify no unapproved live restore can occur. No import, restore or cleanup operation.
