# Recursive Earth — Audit Archive Health Visibility and Owner Monitoring Audit

**Cycle:** 78  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only API/UI review. No archive or backup operations executed.

## 1. Evidence
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`:
  - `getAuditArchiveStatus()` around line 4737 returns `readAuditArchiveSummary(..., lastAuditArchiveError)`.
  - `listArchivedAuditLogs(owner, limit)` around line 4740 returns entries, status and errors from `readArchivedAuditEntries()`.
  - `getBackupStatusSnapshot()` around line 8540 includes `audit_archive_status`.
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`:
  - GET `/api/owner/backups` is Owner-only and returns the backup snapshot.
  - GET `/api/owner/audit-archive` is Owner-only and returns archived entries/errors/status.
- `src/components/OwnerAuthorityView.tsx`, blob `88d6491a4dd8f226865158bf1ccafe2f67a1511c`:
  - Loads `BackupSystemStatus` from `/api/owner/backups`.
  - Renders persistence error, last recovery event, archive counts for local backup files and quarantined files.
  - No references to `audit_archive_status`, `last_archive_error`, `archived_entries_total`, `archived_chunks_count` or `/api/owner/audit-archive` were found in the inspected component.

## 2. RE-090 — Audit archive failure/integrity status is returned by the API but not surfaced in Owner UI

### Root cause
The backend exposes audit archive status and errors through the backup snapshot and archived-audit endpoint, but the OwnerAuthorityView does not render those fields or call the archived-audit endpoint.

### Impact
An Owner viewing the current backup panel may see normal local backup/persistence status without seeing that audit archival is failing, archive chunks are missing, hashes mismatch, or archive reads returned errors. The backend status exists but is not made operationally visible in the primary Owner interface.

### Solution
Add an Owner-only Audit Archive Health panel showing:
- active audit-log count and retention ceiling;
- archived chunk count and total archived entries;
- last successful archive timestamp;
- last archive error/degraded state;
- errors from archive read/verification;
- recent archived entries with pagination;
- warning when active audit logs exceed retention ceiling because archival is failing.

Treat any non-empty archive read error or last_archive_error as degraded, not green/success. The UI should distinguish a successful API response carrying errors from a clean archive verification.

### Alternative
Provide a separate Owner-only audit archive page linked from the backup panel, with the same health state and clear warnings.

### Dependencies/security/data
Owner UI/API types, pagination, error display, accessibility and localization. Archived audit records remain Owner-only. Do not expose paths, raw state, secrets or other users' private data.

### Verification
- Inject archive write/index failure; Owner UI displays degraded state and active audit-log count.
- Tamper/miss a chunk; UI displays verification error and affected chunk ID without hiding other valid chunks.
- Clean archive displays healthy state.
- Non-Owner cannot access archive status/details.
- Pagination does not omit errors or claim full archive validity when some chunks failed.

**Approval:** Owner UI/API changes require explicit Owner approval. No change made.  
**Exact next action:** prepare a UI mock/contract and test fixtures for clean, degraded, missing-chunk and hash-mismatch states.

## 3. RE-088/089 monitoring implications

- Archive writer deliberately keeps active audit_logs intact when archival fails; preserve this behavior.
- Orphan chunk and index integrity issues (RE-088/089) must surface as degraded state.
- `listArchivedAuditLogs()` returns `ok: true` with an `errors` array; callers must inspect the errors array and not equate HTTP success with archive integrity.
- Owner UI should never present a green “healthy” state when any archive integrity error exists.

## 4. Cycle acceptance and preservation

Read-only source/UI inspection. No API calls to live app, archive reads, backup operations, tests, code, data, database, permissions, secrets, canonical roots or protected descendants changed.

RE-090 has root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. RE-088/089 remain open with their remediation paths.

**Next cycle:** Cycle 79 — audit backup status/Owner UI for automatic pruning visibility, pre-operation backup failures, and whether backup verification mutates manifest metadata; consolidate all Owner-facing recovery health indicators.
