# Cycle 214 — Non-Destructive Backup Capacity Monitor and Integrity Reconciler Design

**Status:** Accepted read-only design; no backup, source, data or production operation.
**Cycle:** 214
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`
**Relevant source:** `server/backupManager.ts` blob `9d104e748da7a49322f725c874537427a22600b8`
**No-pruning proposal:** PR #37, head `30cf28527afc5c7db99e9dba1b5a0ad6fdf8c40e`, Draft/open/unmerged
**Prior audits:** `docs/BACKUP_NO_OVERWRITE_PLATFORM_COMPATIBILITY_AUDIT.md`; `docs/RECOIN_LOCAL_JOURNAL_SNAPSHOT_ADAPTER_BOUNDARY.md`
**Mode:** Design only. No backups were created, read for restore, moved, deleted, pruned or modified.

## 1. Non-negotiable preservation rules

1. Never automatically delete, prune, overwrite, truncate, replace, compress-over or discard any historical backup archive or manifest.
2. Capacity management must warn, pause new backup creation, or request Owner-approved storage expansion—not reclaim space by deleting history.
3. A required pre-operation or pre-restore backup that cannot be safely created must block the protected operation. Do not silently proceed without the safety copy.
4. Inventory and reconciliation are read-only by default. Any future recovery action must preserve the original bytes and require explicit Owner approval.
5. A backup is not verified merely because a manifest exists or because it appears in the normal backup list. The archive, manifest, hashes, state structure and any RECOIN accounting envelope must all validate.

## 2. Capacity monitor design

### 2.1 Measurements

Collect the following without modifying any backup:
- filesystem total, used and available bytes for the exact backup destination;
- bytes and file counts for verified archive/manifest pairs;
- bytes and counts for orphan archives, orphan manifests, malformed manifests, temporary files and quarantine artifacts;
- largest verified compressed archive and recent archive-size distribution;
- primary state file size and estimated next pre-operation backup size;
- rolling 7-day and 30-day net growth rates;
- projected time until the configured reserve is reached;
- filesystem identity/type and whether capacity and durability capabilities are known.

Do not calculate usage only from manifests: orphan archives and abandoned temporary files consume real storage. Use filesystem metadata plus a no-follow directory inventory. Do not follow symlinks outside the approved backup root.

### 2.2 Proposed default thresholds — Owner approval required

| State | Proposed threshold | Behaviour |
|---|---|---|
| Normal | Below 70% used and free bytes above reserve | New backups may proceed if publication/durability checks pass |
| Warning | At or above 70% used, or projected reserve breach within 30 days | Owner-visible warning; show growth trend and storage forecast |
| High | At or above 80% used, or projected reserve breach within 14 days | Prominent warning; recommend expansion and show backup destination |
| Critical | At or above 90% used, or projected reserve breach within 7 days | Prepare to pause; no automatic cleanup; require a fresh capacity check before each backup |
| Paused | At or above 95% used **or** available bytes below the required reserve | Pause new backup creation; never delete existing backups |

**Required reserve formula:** use the maximum of:
- the Owner-configured absolute reserve floor;
- two times the largest verified compressed backup observed in the rolling 30-day window (or the largest available sample if fewer than 20 backups exist);
- two times the current primary state-file size plus the largest observed manifest/metadata overhead.

The reserve is intended to cover one new backup and operational headroom. Threshold percentages and the reserve floor are proposed defaults only; the Owner must approve them before implementation. A platform adapter must report whether the available-byte measurement is trustworthy for the actual filesystem.

### 2.3 Unknown or unreliable capacity

If the filesystem capacity API is unavailable, unsupported or unreliable (for example, some emulated, container or network mounts), status is `unknown`:
- do not claim the destination has sufficient space;
- pause non-critical/manual backup creation until a reliable destination is selected;
- fail closed for a mandatory pre-operation or pre-restore backup;
- allow only a separately verified, Owner-approved alternate destination;
- never fall back to pruning.

### 2.4 Required-backup behaviour

| Operation type | Capacity state | Required behaviour |
|---|---|---|
| Manual Owner backup | Normal/warning/high | Proceed only after a fresh capacity and durability check; show warning as appropriate |
| Manual Owner backup | Critical/paused/unknown | Return a typed `BACKUP_CAPACITY_PAUSED` or `BACKUP_CAPACITY_UNKNOWN` result; preserve all existing files |
| Pre-operation backup | Sufficient capacity and verified publication | Create and verify the backup before the protected mutation |
| Pre-operation backup | Paused/unknown/insufficient reserve | Return `BACKUP_REQUIRED_UNAVAILABLE`; abort the protected mutation before changing state |
| Pre-restore backup | Paused/unknown/insufficient reserve | Abort restore before live-state replacement; require an approved verified alternate destination |
| Storage expansion | Any | Owner-authorized copy to a new destination; verify hashes and preserve original source files |

This design closes the existing RE-354 weakness: callers must check the backup result and must not proceed when a required backup returns null or fails verification.

## 3. Archive/manifest/temp integrity reconciler

### 3.1 Inventory classifications

| Classification | Detection | Owner-visible state |
|---|---|---|
| Verified pair | Manifest parses; archive exists; filename/ID match; archive SHA, gzip, JSON, state SHA and structure validate | Verified |
| Orphan archive | Archive exists with no corresponding manifest | Incomplete / possible recovery |
| Orphan manifest | Manifest exists but referenced archive is absent | Incomplete / not restorable |
| Malformed manifest | Manifest cannot be parsed or required fields fail schema validation | Damaged metadata |
| Hash mismatch | Archive bytes differ from manifest SHA | Integrity failure |
| Invalid archive | Gzip/JSON/state structure fails | Damaged archive |
| Abandoned temporary file | Name matches the exact temporary publication pattern; no valid final pair or it is a leftover hard-link alias | Temporary artifact; inspect |
| Duplicate ID/path collision | Multiple files or unexpected target already exists for one ID | Collision; preserve all |
| Symlink/out-of-root path | Entry is a symlink or resolves outside the approved root | Unsafe path; do not follow |
| Quarantined artifact | Existing quarantine record/file | Quarantined; preserve and display |

The current `listBackupManifests()` path lists parseable manifests, so it can hide orphan archives and malformed metadata. The reconciler must scan the actual directory entries and produce a separate inventory; it must not treat the normal manifest list as the complete backup set.

### 3.2 Read-only reconciliation protocol

1. Resolve and verify the backup root; reject symlink traversal and out-of-root paths.
2. Enumerate every file with `lstat`; record path, file type, size, inode/device where available, timestamps and SHA-256 for regular files.
3. Classify archive, manifest, temporary, quarantine and unknown artifacts.
4. For each manifest-backed pair, validate schema, ID/filename relationship, archive SHA, gzip, JSON, state SHA and generic structure.
5. Run the pure RECOIN snapshot validator when the versioned envelope exists; absence means legacy/uninitialized, not a zero balance.
6. Detect orphan archive/manifest and temporary-link relationships; preserve exact bytes.
7. Produce an immutable reconciliation report with a scan ID, timestamp, file inventory hash, classification counts and per-item evidence.
8. Show the report to the Owner. Do not create, move, rename, rewrite or delete any file.

### 3.3 Recovery proposals — copy-only and Owner-approved

- **Orphan archive:** validate gzip/JSON/state; if metadata can be proven from the archive and trusted evidence, propose a new manifest as a separate copy. Do not auto-publish it as verified.
- **Orphan manifest:** preserve the manifest and report the missing archive; no reconstruction of archive bytes.
- **Malformed manifest:** preserve original bytes; propose a parsed repair only as a separate Owner-reviewed artifact.
- **Temporary artifact:** compare inode/hash to any final target. If it is an alias, report it; do not unlink automatically.
- **Hash mismatch or invalid archive:** mark damaged and preserve bytes. Never silently accept or replace.
- **Duplicate ID/path:** retain all candidates and require Owner adjudication; never choose by timestamp alone.

Any future repair must record the source hash, proposed output hash, reason, operator, approval, validation results and relationship to the original. Originals remain unchanged.

## 4. Atomic archive/manifest publication contract

PR #37 publishes archive first and manifest second. Treat the manifest as the commit marker:
- an archive without a valid manifest is an orphan/incomplete artifact, not a verified backup;
- a valid manifest must never be published before its archive has been fully written, fsynced, linked and verified;
- if manifest publication fails, preserve the archive and report the incomplete pair;
- a reconciler must detect the orphan and surface it to the Owner;
- no rollback path may delete the archive to make the pair appear atomic.

The separate RE-356 directory-fsync error classification must be fixed before the publication helper can report full durability. Platform-specific hard-link and directory-sync support must be verified on the exact target filesystem.

## 5. Owner-visible status

The existing Owner backup area should eventually show:
- capacity state (normal/warning/high/critical/paused/unknown);
- total/used/free bytes and backup-root bytes;
- verified pair count and bytes;
- orphan/malformed/damaged/temp/quarantined counts;
- last successful integrity scan and inventory hash;
- 7-day/30-day growth and estimated time to reserve;
- current pause reason and which operations are blocked;
- exact next action: wait, choose approved alternate destination, or request storage expansion.

Only Owner-authorized users may see raw paths, filesystem details or inventory diagnostics. Public status endpoints must not expose local paths, device details or backup metadata.

## 6. Dependencies and implementation order

1. Owner approves threshold defaults, reserve floor and unknown-capacity policy.
2. Resolve PR #37 and RE-356; prove no-prune, no-overwrite and directory durability.
3. Verify hard-link and capacity adapters on each supported OS/filesystem.
4. Implement read-only inventory/reconciliation first; verify it cannot mutate or delete.
5. Implement capacity monitor and Owner-visible status.
6. Gate manual/pre-operation/pre-restore backup creation with typed capacity results.
7. Gate protected mutations and restores on verified required backups.
8. Add isolated tests for ENOSPC, unknown capacity, partial archive/manifest publication, orphan/temp inventory, malformed manifests, hash mismatch and no-delete invariants.
9. Only after all acceptance tests and Owner approval, enable the monitor and pause behaviour.

No stage authorizes backup pruning or deletion. No SQL/Supabase migration is needed for this design.

## 7. Existing findings revalidated

- **RE-261:** no-pruning change and non-destructive capacity monitor remain open; current main still prunes.
- **RE-329/331:** orphan archive/manifest inventory and Owner visibility gaps remain.
- **RE-356:** directory-fsync failures are swallowed by the proposed hard-link publisher.
- **RE-354:** required backup result is ignored by the Owner policy mutation caller.
- **RE-160:** persistence/backup durability must return an explicit status; void success is insufficient.

No new primary issue ID was required; Cycle 214 is a distinct design deliverable.

## 8. Resolution register and next action

| Item | Status | Next action |
|---|---|---|
| Capacity thresholds | Proposed only | Owner approval of 70/80/90/95% thresholds and reserve formula |
| Unknown capacity | Proposed fail-closed policy | Owner approval of alternate-destination workflow |
| Archive/manifest/temp reconciler | Design complete | Implement read-only scanner only after source-change approval |
| RE-261 / PR #37 | Open; current main still prunes | Owner review, RE-356 and platform gates; no merge as-is |
| RE-329/331 | Revalidated | Include all artifacts, not only parseable manifests |
| RE-354/356 | Open | Fail closed on missing backup or uncertain durability |

**Cycle acceptance:** the non-destructive capacity monitor, exact proposed thresholds, reserve formula, unknown-capacity policy, required-backup behaviour, inventory classifications, read-only reconciliation protocol and copy-only recovery proposal are documented. No backup or project file was created, deleted, moved or modified.

**Next task — Cycle 215:** read-only audit of the existing Owner backup status route and UI to map where capacity, inventory and degraded-durability states can be presented without exposing paths or secrets. Do not change UI, routes or backup data.
