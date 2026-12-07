# Backup No-Delete, Manifest Immutability and Archive-Inclusion Patch Proposal

**Cycle:** 204  
**Scope:** audit the backup-manager no-delete correction path, manifest immutability, path validation/TOCTOU, quarantine copy verification, backup creation claims and audit-archive inclusion. Prepare an Owner-review patch and isolated test plan only.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473; read-only source review.  
**Method:** inspected backupManager.ts, backup API routes, BackupManifest types, OwnerAuthorityView and existing backup/restore reports. Repository tree inspection found no dedicated backupManager test file. No source code was changed; no backup was created, verified, exported, imported, restored, deleted, copied or read from a live directory. No tests were executed.

## Positive controls confirmed

- Backup create, verify, export, import and restore routes require authentication and Original Owner authorization.
- Backup archive and manifest writes use atomicWriteFile with fsync/rename; the verifier checks archive SHA-256, decompression, state SHA-256, JSON parsing, isolated round-trip, structure invariants and manifest counts.
- The verifier checks archive_filename is a basename before its initial archive read.
- Encrypted import is staged for Owner review before explicit restore confirmation.
- The existing code does not expose a backup-delete API for completed backups; the DELETE route inspected applies to temporary staged import previews only.
- These controls do not neutralize automatic retention deletion, mutable manifests, manifest-path traversal in pruning, or the UI's false verified-success wording.

## Revalidated canonical findings

- **RE-164 / RE-203:** createBackupBundle() calls pruneBackups(); pruneBackups() uses fs.unlinkSync() to remove both old archive and manifest files after 50 manual or 80 pre-operation entries. This directly violates the current Owner instruction never to delete, overwrite or discard existing backups.
- **RE-165:** verifyBackupRestorability() rewrites the original manifest with last_verified_at and last_verification. Verification mutates a historical backup sidecar instead of writing a separate receipt.
- **RE-166:** listBackupManifests() accepts arbitrary string id/archive_filename values; pruneBackups() joins these values to backupDir and unlinks without containment or symlink checks. A malformed manifest reaching the backup directory can make the cleanup path target files outside that directory.
- **RE-167:** readVerifiedBackupState() re-reads the manifest after verifyBackupRestorability() has validated it, then uses the second archive_filename without rechecking the exact manifest digest/path. This creates a time-of-check/time-of-use gap.
- **RE-168:** quarantineCorruptFile() fallback copies a corrupt source to quarantine and unlinks the source without reading back and comparing the destination SHA-256 first.
- **RE-329:** malformed backup manifests/quarantine metadata are silently skipped from Owner inventory.
- **RE-320/321:** raw filesystem diagnostics and archive-health visibility gaps remain open.
- **RE-340:** audit archive index/chunks are excluded from normal state-only backup bundles and the project ZIP.
- **RE-341/342:** critical Owner alerting and full archive pagination remain open.

## Finding RE-343 — Owner UI reports a backup as verified when creation did not perform verification

**Root cause:** POST /api/owner/backups/create calls store.createManualBackup(), which calls createBackupBundle(). createBackupBundle() writes the gzip archive and manifest, then calls pruneBackups(); it does not call verifyBackupRestorability(). The newly returned manifest has last_verified_at=null and last_verification=null. Nevertheless, OwnerAuthorityView labels the action “Create Verified Backup” and reports “Created verified local backup archive”.

**Impact/evidence:** the Owner can reasonably interpret a newly created backup as already verified and recoverable, although no decompression, checksum read-back, state-schema or isolated reconstruction verification was run by the creation path. This is a false assurance, especially because the create path also invokes automatic deletion. No backup was created during this audit.

**Preferred solution:** make the state machine explicit:
1. Create the archive and immutable manifest.
2. Read back the archive and manifest bytes and verify their hashes.
3. Run the full restorability verifier against the exact manifest snapshot.
4. Persist a separate append-only verification receipt.
5. Return status “verified” only if all required checks pass and the receipt is durably written; otherwise return “created — verification pending/failed” with a structured safe report.
6. Rename the UI action to “Create Backup” unless full verification is actually completed.

**Alternative:** keep creation and verification as separate Owner actions, but change the button/status wording to “Create Backup — verification pending” and show “Not yet verified” until the explicit verification action succeeds.

**Dependencies/resources:** RE-165 immutable verification receipt; RE-164 no-delete retention behavior; RE-166/167 path-safety and snapshot binding; RE-320 safe diagnostic contract; Owner approval for API/UI wording and verification state model.

**Security/data implications:** never treat creation as proof of recoverability. Preserve original manifest and archive bytes. Do not run verification against a live backup during this review.

**Verification criteria:** create a synthetic backup fixture in an isolated test directory; assert creation alone returns unverified; full verification with a persisted receipt changes status to verified; receipt write failure leaves status unverified; UI never displays “verified” on an unverified manifest; original manifest bytes remain unchanged.

**Approval/status:** Owner approval required for API/UI state-model changes. Inspected; false verified-success wording confirmed statically; preferred and alternative solutions designed; no backup operation or runtime test; not independently verified.

## Owner-review patch proposal — minimal safe change set

The patch is deliberately not applied to main or the docs branch. It is an implementation proposal only.

### Patch A — remove destructive retention behavior

Replace the current pruneBackups() implementation and call site with a non-destructive inventory warning:

```ts
function reportBackupRetentionStatus(backupDir: string): void {
  const manifests = listBackupManifests(backupDir);
  const manualCount = manifests.filter((m) => m.trigger === 'manual_owner').length;
  const preOperationCount = manifests.length - manualCount;

  if (
    manualCount > MAX_MANUAL_BACKUPS ||
    preOperationCount > MAX_PREOP_BACKUPS
  ) {
    console.warn(
      '[backup-retention] Historical thresholds exceeded; automatic deletion is disabled by Owner preservation policy.',
      { manualCount, preOperationCount }
    );
  }
}
```

At the end of createBackupBundle(), replace pruneBackups(backupDir) with reportBackupRetentionStatus(backupDir). Remove the archive/manifest unlink helper entirely. The 50/80 values become warning thresholds only, never deletion limits. A storage warning must not delete, overwrite, rotate away or discard any existing backup.

### Patch B — validate identity and path before any file access

- Require manifest id to match SAFE_BACKUP_ID_REGEX and match the manifest sidecar filename exactly.
- Require archive_filename to equal the expected `${id}.json.gz` format; reject path separators, dot segments, absolute paths and symlinks.
- Resolve backupDir and candidate path; require path.relative(root, candidate) to remain inside root.
- Return structured invalid-manifest inventory diagnostics rather than silently skipping malformed sidecars.
- No cleanup/deletion function may consume a manifest until the manifest schema and every referenced path are validated. Under the current no-delete rule, no cleanup function is permitted to unlink backup archives or manifests at all.

### Patch C — immutable verification receipts and single-snapshot restore

- Remove the write-back of last_verified_at/last_verification from verifyBackupRestorability().
- Preserve the original manifest byte-for-byte.
- Write a uniquely named append-only verification receipt containing backup_id, manifest SHA-256, archive SHA-256, state SHA-256, verification time, structured checks, and report digest.
- Make readVerifiedBackupState() consume the same verified manifest snapshot/bytes and the exact archive path used by verification; if a fresh read is unavoidable, re-hash the manifest and fail closed if it differs.
- Keep verification receipt persistence status separate from archive validity; do not report durable verification if the receipt write failed.

### Patch D — quarantine fallback read-back before source removal

In quarantineCorruptFile(), after atomicWriteFile(destPath, rawBuf), read destPath back and compare sha256Hex(readBack) with the original digest. Only then may the corrupt source be removed in the fallback path. If the copy cannot be independently verified, preserve the source and return a failure; do not claim quarantine completed.

### Patch E — archive inclusion without bundling the entire backups directory

Keep projectArchive.ts exclusion of the backups directory. Add a separately versioned, encrypted audit-archive artifact to the backup format containing the archive index and every referenced chunk. Verify index/chunk integrity before packaging and after isolated restore. Preserve the existing archive directory and all historical chunks. Restore must stage and verify the artifact; no automatic import into active audit_logs.

## Isolated test plan — prepared, not executed

The repository tree inspection found no dedicated backupManager test suite. Add tests under the existing project test convention after Owner approval. All fixtures must use a disposable test-only filesystem or mocked filesystem; never point tests at the live backup directory.

1. **No-delete threshold test:** create synthetic manifests beyond 50 manual and 80 pre-operation thresholds in a disposable fixture; call retention reporting; assert every archive/manifest still exists with identical SHA-256 and no unlink/rm was called.
2. **Traversal test:** include malformed sidecars with id and archive_filename values containing ../, absolute paths, Windows drive prefixes, mixed separators and symlink targets; assert they are rejected and no outside fixture file changes.
3. **Manifest immutability test:** hash manifest bytes before verification; after verification, assert exact byte equality and a separate verification receipt exists.
4. **TOCTOU test:** alter/replace the manifest between verification and restore-read; assert the second-stage hash/snapshot check fails closed and no outside path is read.
5. **Quarantine copy test:** simulate rename failure; verify the copied destination SHA before source unlink; simulate mismatch and assert source remains.
6. **False verified label test:** create-only response must be “unverified”; only a full successful verification plus durable receipt may return “verified”.
7. **Audit archive inclusion test:** package a synthetic index and multiple chunks; restore in isolation; assert every referenced chunk and hash is present and original archive files are unchanged.
8. **Inventory diagnostic test:** malformed/unreadable manifests are reported as incomplete inventory with safe error codes; no raw paths or contents are returned.

**Execution status:** tests are specified only. No synthetic backup files were created and no test was run.

## Approval and exact next action

- The no-delete requirement is already an explicit Owner directive. The proposed change removes automatic deletion; it does not authorize any deletion or backup rotation.
- Owner review is still required before changing backup-manager code, verification receipt schema, quarantine behavior, archive bundle format or UI/API claims.
- Do not create, verify, export, import, restore, prune, overwrite or delete any existing backup while approval and isolated tests are pending.
- **Exact next action:** Cycle 205 — prepare a staged implementation checklist and inspect the current backup tests/tooling available in CI; do not modify main, trigger deployment, or touch any live backup directory.

**Meaningful cycles completed:** 150 (raw ledger tally; provisional pending Cycle 202 reconciliation approval)  
**Target:** 500  
**Last verified documentation checkpoint:** pending ledger update after this report commit.

**Cycle acceptance:** distinct backup preservation/manifest/verification review produced a minimal non-destructive patch proposal and an isolated test plan with exact acceptance criteria. No fix is claimed implemented or verified.
