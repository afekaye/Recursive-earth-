# Owner Backup Verification and Error-Reporting Visibility Audit

**Cycle:** 201  
**Scope:** backup status, manifest inventory, quarantine metadata, audit-archive index/chunks, state persistence errors, recovery-journal details, verification reports, Owner-only API exposure and UI rendering.  
**Baseline:** existing repository source on `docs/recursive-earth-500-cycle-ledger-2026-12-06`; read-only review.  
**Method:** inspected `server/backupManager.ts`, `server/store.ts`, `server.ts`, `src/components/OwnerAuthorityView.tsx`, backup/audit archive types and `ws1_ws2_hardening.test.ts`. No backup was created, verified, exported, imported, restored, deleted, or read from disk. No live state, manifest, quarantine artifact or audit archive was accessed. No runtime tests were run.

## Positive controls confirmed

- Backup status, manual backup creation, verification, export and import/restore routes shown in the inspected server block require both authentication and Original Owner authorization.
- The archive-list route is also Owner-only and caps requested results at 1,000.
- The atomic writer creates unique temporary files with restrictive mode, fsyncs the file, renames atomically and attempts a directory fsync where supported.
- Quarantine metadata is written separately; the list response exposes the quarantine filename, timestamp, reason, size and truncated digest, but not the stored `original_path`.
- Backup verification reports structured checksum, decompression, parse, isolated reconstruction, structure and count checks when the verification function completes.
- The existing hardening test checks that audit archival failure is reflected in `getAuditArchiveStatus().last_archive_error` and that active audit entries are retained rather than silently truncated. This is source inspection of a test, not an executed test result.

## Finding RE-319 — malformed backup manifests and quarantine metadata are silently omitted from Owner inventory

**Root cause:** `listBackupManifests()` catches unreadable or malformed manifest sidecars and continues without recording a diagnostic. `listQuarantinedFiles()` does the same for unreadable quarantine metadata. `getBackupStatusSnapshot()` returns only the successfully parsed arrays and has no skipped/invalid manifest or metadata count.

**Impact/evidence:** the Owner UI may show fewer backups or quarantined artifacts than actually exist, with no explicit warning that one or more metadata records could not be read. A corrupted sidecar can therefore disappear from the visible inventory without the Owner knowing that inventory is incomplete. The archive/state files themselves are not deleted by these listing functions; this is an observability and recovery-readiness defect, not evidence of data deletion.

**Preferred solution:** return a bounded, structured inventory diagnostic alongside the valid records: scan time, total candidate sidecars, valid count, unreadable count, invalid-schema count, and per-item safe filename + stable error code. Never include raw file contents or absolute paths. Preserve all malformed sidecars and archives unchanged for Owner inspection; do not auto-delete or rewrite them.

**Alternative:** if full diagnostics are not ready, at minimum expose `inventory_complete=false` and the number of skipped entries, with a generic warning and a separate Owner-only diagnostic ID.

**Dependencies/resources:** Owner approval for the diagnostic schema/UI; runtime schema validation for manifests and quarantine metadata; stable safe error codes; test fixtures for malformed JSON, unreadable files and partially valid sidecars.

**Security/data implications:** preserve all existing backup and quarantine artifacts. Do not expose payloads or absolute paths. Do not treat an omitted manifest as proof that its archive is absent or safe to prune.

**Verification criteria:** create isolated test fixtures with valid, malformed and unreadable sidecars; verify valid entries remain visible, skipped counts match exactly, safe identifiers are shown, raw payload/path data is absent, and no file is modified or removed by inventory listing. Verify UI warns that inventory is incomplete.

**Approval/status:** Owner approval required before changing backup inventory/error-reporting behavior. Inspected; silent omission confirmed statically; preferred and alternative remedies documented; no backup operation, file mutation or runtime test; not independently verified.

## Finding RE-320 — raw filesystem error messages and absolute archive paths cross the Owner API boundary

**Root cause/evidence:** `atomicWriteFile()` rethrows underlying Node filesystem errors. `persistToDisk()` copies `err.message` directly into `lastPersistError`; `getBackupStatusSnapshot()` returns it; and `OwnerAuthorityView` renders it verbatim. Verification and audit-archive functions also propagate raw `err.message` values. `readAuditArchiveSummary()` includes the resolved absolute `archive_dir` in the `AuditArchiveStatus` returned by the Owner-only backup status endpoint. The Owner-only boundary is a positive control, but it does not make unnecessary filesystem paths or OS-specific internals safe to expose to the client.

**Impact/evidence:** a permission, missing-file or I/O error can reveal deployment filesystem paths and OS details to the authenticated Owner client/API consumer. The audit archive status object also contains an absolute path even though the Owner UI does not need it. No non-Owner exposure was found in the inspected routes; this is an unnecessary Owner-client information disclosure, not evidence of unauthenticated access.

**Preferred solution:** define a structured safe diagnostic contract: stable error code, operation, artifact ID/basename, timestamp, retryability and opaque diagnostic correlation ID. Keep raw exception/path details in a protected server-side diagnostic sink with access controls and retention; never return raw file paths, file contents, passphrases, ciphertext or full payloads to the browser. Remove `archive_dir` from client-facing `AuditArchiveStatus`. Ensure audit details use the same redaction function.

**Alternative:** return generic operation-specific messages and an opaque diagnostic ID until structured redaction is implemented. Keep detailed raw diagnostics server-side only.

**Dependencies/resources:** Owner approval for API contract and diagnostic retention; centralized filesystem error redactor; regression tests for POSIX and Windows-style error strings; log-access policy.

**Security/data implications:** do not suppress the existence or severity of a failure; preserve complete internal diagnostics securely while redacting sensitive paths and payloads at the client boundary. Keep the Owner-only route protections unchanged.

**Verification criteria:** inject representative ENOENT/EACCES/ENOSPC/rename/fsync errors in isolated tests; verify UI/API shows stable safe code and diagnostic ID, while no absolute path, temp filename, passphrase, ciphertext or payload appears in response; confirm protected server diagnostics retain enough context for Owner-authorized investigation.

**Approval/status:** Owner approval required before API/UI error-contract changes. Inspected; raw message/path propagation confirmed statically; preferred and alternative remedies documented; no backup operation or source change; no runtime test; not independently verified.

## Finding RE-321 — audit-archive health and some verification I/O failures are not reliably visible in the Owner UI

**Root cause/evidence:** `getBackupStatusSnapshot()` includes `audit_archive_status`, and `readAuditArchiveSummary()` can report `last_archive_error`; the Owner-only `GET /api/owner/audit-archive` route returns archive entries and read errors. However, no reference to `audit_archive_status` or `/api/owner/audit-archive` was found in the inspected `OwnerAuthorityView.tsx`; the view displays state persistence errors, recovery details, quarantine items and backup verification reports but does not render the audit archive status/error field. In `verifyBackupRestorability()`, the manifest read is caught, but the subsequent archive `fs.readFileSync(archivePath)` is outside a local try/catch. An I/O error there can escape before a structured `BackupVerificationReport` is returned.

**Impact/evidence:** the backend may know that audit-archive index/chunk reads failed while the inspected Owner backup panel does not surface that status. An archive-read failure during backup verification can also produce an unstructured route failure instead of a complete report with a failed check. The backend test checks status data, but does not establish that the UI presents it or that all I/O errors are structured. No archive was read or verification invoked.

**Preferred solution:** add an Owner-only archive health panel showing active/archived counts, last archive attempt, index/chunk integrity state, skipped/unreadable items and safe error codes; add a dedicated UI action for archived-log review using the existing Owner-only route. Wrap each filesystem read/write/parse step in a typed result so every failure becomes a structured failed check without throwing past the report boundary. Keep partial reports and independent checks available when one file fails.

**Alternative:** at minimum surface `audit_archive_status.last_archive_error`, archive counts and an “incomplete verification report” state in the existing Owner panel; convert uncaught archive reads into a safe generic failed check plus diagnostic ID.

**Dependencies/resources:** Owner approval for new status display and API contract; safe diagnostic codes from RE-320; tests for index/chunk missing, checksum mismatch, permission failure, malformed manifest and partial verification.

**Security/data implications:** keep all routes Owner-only. Do not show absolute paths or payload data. Do not delete or repair an archive automatically during inspection; preserve partial evidence and report each failed check.

**Verification criteria:** isolated fixtures for missing/corrupt index, missing/corrupt chunk, unreadable manifest and archive I/O failure; verify every case yields a structured Owner-visible status/report, no raw path/payload, no silent omission, no mutation of source artifacts, and independent checks continue where possible.

**Approval/status:** Owner approval required before UI/API changes. Inspected; status not rendered in the inspected Owner view and unguarded archive read confirmed statically; remedies documented; no backup/restore/verification operation; no runtime test; not independently verified.

## Revalidation — existing controls/findings, not new IDs

- Owner-only route protections for backup status, creation, verification, export/import and audit archive remain present.
- The archive failure test asserts backend status and preservation of active audit logs; it does not verify UI visibility or redaction.
- The prior restore failure receipt finding **RE-318** remains open and is not duplicated here.
- The previous backup inventory/manifest integrity, last-good read-back and directory-fsync findings remain open; this cycle focuses on diagnostic completeness and safe presentation.

## Remediation register and cycle acceptance

- RE-319: inspected; manifest/quarantine metadata scan errors are silently skipped; structured incomplete-inventory diagnostics designed; Owner approval required.
- RE-320: inspected; raw filesystem messages and absolute archive path can cross Owner API boundary; structured redacted diagnostics designed; Owner approval required.
- RE-321: inspected; audit archive status not surfaced in inspected Owner UI and archive read I/O can escape structured verification; Owner-visible health panel and typed error reporting designed; Owner approval required.
- No backup, export, import, restore, verification, archive read, state, source, database/Supabase or production operation occurred; no runtime tests were run.
- **Exact next action:** Cycle 202 — read-only reconciliation of duplicate cycle numbers, issue IDs and non-monotonic accepted tallies in the progress ledger. Preserve every historical report and do not count duplicates.

**Cycle acceptance:** three distinct backup/error-observability defects have root causes, source evidence, alternatives, dependencies, security/data implications, Owner approval status and measurable verification criteria. No operational backup success or failure is claimed.
