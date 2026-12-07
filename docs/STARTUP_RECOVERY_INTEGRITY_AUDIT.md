# Recursive Earth — Startup Recovery, Last-Good Integrity and Migration Backup Gate Audit

**Cycle:** 62  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source audit; remediation designs only. No startup, restore or migration was executed.

## 1. Files and evidence
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`:
  - `isValidLoadedState()` around line 826.
  - `loadFromDisk()` around line 1941.
  - startup migration backup and persistence path around lines 2415–2448.
  - `persistToDisk()` around line 2570.
- `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`:
  - `recoverStateFromBackups()` around lines 663–729.
  - `hasValidBackupStructure()` around lines 129–206.

## 2. RE-070 — Startup migration continues after pre-migration backup creation fails

### Root cause and evidence
When loadFromDisk detects a valid primary state needing schema backfill, it tries createBackupBundle() inside a try/catch. If backup creation fails, the catch records BACKUP_CREATE_FAILED, but execution continues to this.persistToDisk(parsed). Thus the migration write can proceed even though the pre-migration safety backup was not created.

### Impact
If a startup backfill introduces a defect or the state write fails partway through, the original pre-migration state may not have a verified backup. The primary state may be transformed without the expected rollback point. This is a data-preservation risk.

### Solution
Make pre-migration backup creation a hard gate for any startup migration that mutates persisted state. If backup creation or verification fails, do not persist the migrated candidate. Keep the original primary bytes unchanged, load a read-only/degraded in-memory view only if safe, and surface a clear Owner-required recovery status. Verify the new backup before allowing the migration write.

### Alternative
Use a durable versioned migration journal that can reconstruct the exact pre-migration bytes, but this still requires a verified recovery artifact before committing the migration.

### Dependencies and security/data implications
Backup creation must be non-destructive (RE-067), manifests must remain immutable (RE-068), and persistence failures must propagate (RE-060). Never replace the original state or backup with a default seed when backup creation fails.

### Verification
In isolated temp directories, inject backup archive write failure, manifest write failure, verification failure and primary state write failure. Assert original primary bytes/hash remain unchanged and no migration commit occurs. On success, verify backup hash/readability before migration commit and confirm rollback restores exact original bytes.

**Approval:** production source changes require Owner review. No change made.  
**Exact next action:** include a fail-closed backup gate in the proposed startup migration patch and add fault-injection tests.

## 3. RE-071 — Last-good recovery source has structural checks but no independent content-integrity proof

### Root cause and evidence
recoverStateFromBackups() reads the .last-good file, parses JSON, checks hasValidBackupStructure() and validateState(), and accepts it as the recovery source. Unlike compressed backup archives, the .last-good path has no separate expected SHA-256 or authenticated envelope verified before recovery. Structural validity does not prove the content is the last known-good byte sequence.

### Impact
A syntactically valid but modified/stale .last-good file can pass the current structural checks and be preferred over verified archive backups. No tampered file was observed; this is a missing integrity control in the recovery trust chain.

### Solution
Store last-good as a single atomic integrity envelope containing schema/version, payload and SHA-256 (or keyed MAC/signature if the threat model requires authenticity). On recovery, validate envelope format, hash/MAC and state structure before accepting. Keep old .last-good files untouched; introduce a versioned sidecar/envelope migration with fallback to verified archives and an Owner-visible status when legacy integrity cannot be proven.

### Alternative
Write a separate hash sidecar with a crash-safe commit protocol, but two-file atomicity adds complexity; a single envelope is preferable.

### Dependencies and security/data implications
Versioned envelope, hash/key management decision, compatibility with existing last-good files, atomic write tests and recovery provenance. A plain hash detects accidental corruption but not an attacker able to rewrite both payload and hash; choose MAC/signature only with protected key storage and documented threat model.

### Verification
Tamper payload bytes while keeping valid JSON; verify recovery rejects it and tries a verified archive. Test wrong hash, missing hash, old legacy format, stale envelope, crash during write and restore. Confirm original files/backups remain unchanged.

**Approval:** source and recovery format changes require Owner review. No change made.  
**Exact next action:** specify the last-good envelope and compatibility behavior; do not rewrite existing files.

## 4. RE-072 — Primary state acceptance predicate is weaker than backup structural validation

### Root cause and evidence
store.ts isValidLoadedState() checks only a non-empty users array with an Owner, policies object, non-empty sectors and descendants array. loadFromDisk() accepts a primary candidate immediately when this predicate passes. The more comprehensive hasValidBackupStructure() check is only called when isValidLoadedState() fails; it additionally checks audit_logs and descendant identity/version/history/lineage invariants.

### Impact
A parseable but incomplete primary object can pass the minimal predicate and be treated as valid, after which startup backfills some optional arrays/defaults and may persist the candidate. Missing authoritative collections may be silently initialized instead of triggering quarantine/recovery. This can conceal data loss or incomplete state.

### Solution
Use a version-aware state validator that distinguishes required durable collections from legitimately optional fields for each schema version. Require all preservation-critical arrays and lineage/audit invariants before accepting a state. Run migrations against a candidate copy only after a verified backup; never silently replace a missing non-empty historical collection with an empty/default collection when evidence indicates prior records existed.

### Alternative
Require hasValidBackupStructure() plus explicit migration validators for older schema versions; reject unknown/incomplete shapes into quarantine/recovery rather than guessing.

### Dependencies and security/data implications
Documented schema versions, fixture corpus from historical state versions, migration manifest and verified backup gate. Preserve historical records and avoid automatic reinitialization.

### Verification
Create valid current state, known historical schema fixtures, syntactically valid but truncated/incomplete JSON, missing audit logs, missing descendant history and mismatched record counts. Assert supported legacy versions migrate only with a verified backup; incomplete/unknown states are quarantined and never overwritten; exact original bytes remain recoverable.

**Approval:** production source/schema changes require Owner review. No change made.  
**Exact next action:** inventory historical schema versions and define required-vs-optional fields before proposing validator changes.

## 5. Existing safeguards observed
- Corrupt primary files are quarantined instead of blindly overwritten.
- Recovery attempts last-good and then verified backup archives.
- Backup archives are checked using manifest, archive/state hashes, decompression, JSON parsing, structural invariants and counts.
- When a corrupt primary has no recoverable backup, persistence is blocked and an emergency in-memory fallback is returned rather than overwriting disk.
- Startup migration attempts a pre-migration backup, but the failure is currently non-blocking (RE-070).

Preserve these safeguards and strengthen the failure paths.

## 6. Cycle acceptance and preservation

Read-only source inspection only. No application startup, migration, restore, backup creation, backup verification or live file operation was executed. No tests run. No code, data, database, SQL/Supabase, permissions, secrets, backup files, canonical roots or protected descendants changed.

RE-070–RE-072 each have root cause, evidence, solution, alternative, dependencies, security/data implications, implementation and verification criteria, approval status and exact next action. None is marked fixed.

**Next cycle:** Cycle 63 — consolidate RE-067–RE-072 into one ordered backup/persistence remediation proposal with dependencies, approvals and a staged test sequence; keep main and all data untouched.
