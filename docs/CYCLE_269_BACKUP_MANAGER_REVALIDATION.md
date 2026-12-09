# Cycle 269 — Backup Manager and Restore-Path Revalidation

**Date:** 2026-12-09  
**Status:** Read-only inspection completed; findings and remedies documented; no backup operation or source change performed.  
**Branch:** `audit/cycle-269-backup-manager-revalidation-2026-12-09`  
**Base:** Cycle 268 verified prototype `7e6f93ffcec17a7b0e39e6e12e9412e9c8101efd`.

## 1. Scope and evidence

Inspected the current production-source versions of:

- `server/backupManager.ts` — blob SHA `9d104e748da7a49322f725c874537427a22600b8`.
- `server/store.ts` — main-branch blob SHA `030aee4dbe7ef0d8d1b9d10a5f8f01c5b9a3b2ef`.
- `ws1_ws2_hardening.test.ts` — current root-level backup/restore regression coverage.

The `server/backupManager.ts` blob is identical on main and the Cycle 268 branch. The encrypted preview/confirm restore methods in `server/store.ts` are also unchanged between main and the Cycle 268 branch. This audit therefore revalidates the current source rather than inferring behavior from older reports.

No backup, restore, import, export, quarantine, cleanup, database, Supabase, or production operation was run. No file was deleted or overwritten. No runtime test was run in this read-only cycle.

## 2. Confirmed findings and remediation register

### RE-261 / RE-067 — automatic backup pruning conflicts with preservation requirements

**Evidence:** `pruneBackups()` deletes older archive and manifest files with `unlinkSync`; `createBackupBundle()` calls pruning automatically after creating a new bundle. Pre-operation backups use this same creation path.

**Impact:** A routine manual or pre-operation backup can delete older backups. A failed restore attempt can still cause pruning when its pre-operation backup is created. This directly conflicts with the Owner requirement not to delete, overwrite, or discard existing backups.

**Resolution:** Disable automatic deletion. Retention should become a capacity warning and a fail-closed stop on new backup creation, not deletion. If storage is full, preserve all existing files and request an Owner-selected additional destination. Any eventual archival/removal must be a separate explicit Owner-approved operation with a verified second copy.

**Approval:** Backup-manager source change requires separate Owner approval.  
**Next action:** Approve a narrowly scoped no-pruning change before using this path for further production backup creation.

### RE-356 / RE-160 — directory durability failures are suppressed

**Evidence:** `atomicWriteFile()` fsyncs the temporary file, renames it, then attempts to fsync the parent directory. The directory-fsync catch suppresses every error, not only documented unsupported-operation errors. The function can therefore report success without distinguishing a durable directory entry from an I/O, permission, or storage failure.

**Impact:** A successful return is not proof that the rename survives power loss on every target filesystem. Backup archive/manifest publication and quarantine fallback inherit this uncertainty.

**Resolution:** Introduce a typed durability result. Treat documented unsupported directory-fsync cases as an explicit degraded capability; propagate EIO, ENOSPC, EACCES and other unexpected errors. Read back and hash the committed file. Qualify the behavior on supported filesystems with crash/power-loss tests. Do not claim full durability where the platform cannot provide it.

**Approval:** Separate Owner approval required for backup/persistence source changes.  
**Next action:** Implement the approved durability adapter and commit receipt in an isolated branch, then run filesystem-specific fault-injection tests.

### RE-099 — verify-then-re-read TOCTOU and symlink risk

**Evidence:** `readVerifiedBackupState()` first calls `verifyBackupRestorability()`, then re-reads the manifest and joins `manifest.archive_filename` to the backup directory and reads/decompresses the archive again. The verification path checks a basename but does not hold the same open file handle through verification and restore. Standard `readFileSync` follows symlinks.

**Impact:** A local writer able to alter the backup directory can replace a manifest/archive or redirect a symlink between verification and the final read. The bytes consumed for restore may not be the bytes that were verified.

**Resolution:** Resolve and validate the backup root with `realpath`; reject symlinks and non-regular files with `lstat`; open files with no-follow semantics where supported; verify and consume the same file handles/bytes; recheck file identity and hashes immediately before parsing. Reject path escapes and unexpected hard links. Record the exact verified digest in a restore receipt.

**Alternative:** If safe no-follow/open-handle semantics are unavailable on a target platform, disable automatic restore there and require a separately verified offline copy.

### RE-069 / RE-023 — local gzip verification has no explicit decompressed-size ceiling

**Evidence:** Local backup verification calls `gunzipSync(gzBuf)` without `maxOutputLength`. `readVerifiedBackupState()` decompresses the archive again, also without a decompressed-size ceiling. The encrypted-import path does apply `MAX_IMPORT_PLAINTEXT_BYTES` and a bounded gzip option, but that protection is not applied to local recovery.

**Impact:** A small corrupted or malicious local gzip archive can expand into a very large allocation during verification or startup recovery, causing memory exhaustion or process failure.

**Resolution:** Apply a strict configured decompressed-byte ceiling to local verification and recovery; validate actual compressed and raw sizes against manifest limits; prefer streaming decompression into a private temporary file with a hard byte quota; abort and quarantine only after preserving the original bytes and a verified quarantine copy.

**Acceptance:** Compressed-bomb, truncated-stream, oversized-output and boundary-size fixtures must fail closed without unbounded allocation.

### RE-068 — verification rewrites the existing manifest

**Evidence:** Successful `verifyBackupRestorability()` updates `last_verified_at` and `last_verification` by rewriting the manifest sidecar.

**Impact:** A verification operation is not read-only. It changes the existing backup metadata and can overwrite the original manifest, contrary to immutable-backup expectations.

**Resolution:** Keep the archive and original manifest immutable. Write a separate append-only verification receipt containing manifest digest, archive digest, verifier version, timestamp, checks performed and result. Never rewrite the original manifest during verification.

### RE-329 / RE-331 — incomplete backup inventory and archive/manifest pair recovery

**Evidence:** Manifest listing skips malformed sidecars rather than returning a complete inventory with explicit invalid entries. Archive and manifest files are published as separate writes; interruption between them can leave an orphan archive or a manifest pointing to a missing archive. Inventory does not provide a durable, non-destructive reconciliation report for all orphaned, malformed, symlinked and quarantined objects.

**Impact:** The Owner may see fewer backups than actually exist, and an interrupted publication may be mistaken for absence rather than a recoverable orphan. Silent skipping makes preservation audits incomplete.

**Resolution:** Inventory every directory entry without following symlinks; classify valid pair, orphan archive, orphan manifest, malformed manifest, symlink, non-regular file and quarantine item. Never delete during inventory. Publish archive first and manifest last using unique no-overwrite creation; add a small publication journal so interrupted pairs can be reconciled without deleting either side.

### RE-100 — backup directory permissions are not explicitly enforced

**Evidence:** The backup directory is created recursively without an explicit restrictive directory mode or post-creation ACL verification. Individual temporary files are created with restrictive file mode, but directory confidentiality depends on process umask and platform defaults.

**Impact:** On systems with permissive defaults, directory contents and metadata may be discoverable by other local users even if individual files are restrictive.

**Resolution:** Create/verify a private directory (POSIX 0700; platform-specific ACL equivalent elsewhere), verify file mode/owner after creation, reject unsafe existing directories and report unsupported ACL guarantees. Do not silently continue with weaker permissions.

### RE-326 / RE-327 / RE-272 / RE-273 — incomplete state validation and security-domain replacement

**Evidence:** `buildBackupImportDiff()` compares only a limited set of record counts and, for descendants, version, updated timestamp and version-history count. It omits owner, parent, generation, lineage, access policy, individual permissions, export lock, protected resources and other security-sensitive fields. The encrypted restore candidate is derived from the backup state and explicitly merges the current audit log, but does not equivalently preserve/merge current security incidents, actor isolations, security exceptions and current policy state.

**Impact:** A restore preview can omit security-sensitive changes, and a backup can roll current security/policy state backward. A warning is not an adequate substitute for a complete Owner review of those domains.

**Resolution:** Build a deterministic field-level diff for every state domain. Preserve append-only security events and active isolation/exception state unless a separately authorized, explicit reconciliation decision is made. Require stable Owner identity binding (immutable Owner ID and authority epoch), not email-only warning. Validate graph invariants, unique IDs, parent cycles, lineage, permissions, and cross-domain references before any live mutation.

**Alternative:** Until the full diff and merge policy exist, block restore whenever security, policy, Owner identity, wallet or lineage domains differ or cannot be compared.

### RE-328 — failed restore terminal receipt is not durable

**Evidence:** On restore failure, the code restores the exact original primary/last-good bytes and resets in-memory state, then appends `BACKUP_RESTORE_FAILED` with a non-persisting audit helper. It does not commit a durable terminal failure receipt to the restored primary state. A Supabase sync attempt is not a substitute when Supabase is unavailable.

**Impact:** The running process may show a failed restore, but a restart can lose the terminal failure record. The earlier approval and pre-operation backup events can also be absent from the restored active disk state.

**Resolution:** Use an append-only restore-operation journal independent of the state being replaced. Durably record attempt-start, approval identity, backup receipt, candidate digest, rollback result and terminal outcome. The terminal failure receipt must survive exact state rollback and restart. Provide an Owner-only reconciliation view.

### RE-349 — encrypted-import metadata binding can be downgraded

**Evidence:** The importer applies GCM additional authenticated data only when `crypto.aad_bound` is truthy; false or missing is accepted under the current format/schema. The exporter emits true. Declared `encrypted_bytes` is range-checked but not compared with actual ciphertext length; `compressed_bytes` is not equivalently checked; `raw_bytes` has an upper bound but no exact equality check.

**Resolution:** Require `aad_bound === true` for the current schema. If legacy no-AAD imports must be supported, place them behind a distinct legacy format/version and stricter Owner-only approval. Bind and exactly compare all declared lengths and metadata against actual decoded bytes. Reject missing, non-integer, negative, oversized or mismatched values.

**Correction to earlier audit wording:** Current code already enforces exact hexadecimal lengths for salt, IV and authentication tag, and the existing hardening tests exercise malformed KDF/nonce fields. The earlier note claiming these exact-length checks were absent is inaccurate and is withdrawn. The remaining RE-349 issue is AAD downgrade and declared-length binding, not salt/IV/tag length.

### RE-350 / RE-354 — pre-operation backup is not independently verified before protected mutation

**Evidence:** `confirmEncryptedBackupRestore()` checks that `createPreOperationBackup()` returned a non-null manifest, but does not independently verify the created archive/manifest pair and persist a verification receipt before replacing live primary state. It also does not check a durable pre-operation backup receipt. Other protected mutation callers ignore the nullable return from `createPreOperationBackup()`.

**Impact:** A restore or protected mutation can proceed without proof that its safety backup is complete, restorable and durably committed.

**Resolution:** Replace nullable manifests with a typed `VerifiedBackupReceipt` that includes archive/manifest hashes, size limits, schema validation, read-back, directory-durability result, Owner identity, timestamp and verification version. Require this receipt before any protected mutation. Null, malformed, missing, hash mismatch, ENOSPC, EACCES or uncertain durability must abort before in-memory mutation.

### RE-340 / last-good promotion read-back gap

**Evidence:** The encrypted restore path verifies the primary file after writing it, then writes the last-good file but does not perform the same explicit read-back/hash comparison on the promoted last-good bytes before declaring the operation successful.

**Resolution:** Read back both primary and last-good files, compare exact hashes to the intended candidate, and issue success only after both match. On any mismatch, restore both original byte sequences and write a durable failure receipt.

### RE-358 — backup count validator omits two fields it computes

**New finding; no prior matching ID found.**

**Evidence:** `computeStateRecordCounts()` records `quantum_experiments` and `afekaye_sessions`, but both the local `countsMatchManifest` comparison and encrypted-import `countsMatchManifest` comparison omit those fields. The manifest can therefore contain counts for these domains that are not actually checked against reconstructed state.

**Impact:** The backup validator can report `counts_match_manifest=true` even when the declared quantum-experiment or AFEKAYE-session count disagrees with the reconstructed payload. This weakens integrity evidence and leaves two counted domains outside the equality check.

**Resolution:** Use one typed, versioned count-comparison helper that compares every declared `BackupRecordCounts` field. Add required-domain validation for all critical state domains, rather than relying on a hand-maintained partial equality expression.

**Acceptance test:** Create a valid local and encrypted fixture; independently alter only `counts.quantum_experiments` or `counts.afekaye_sessions` while leaving the reconstructed payload unchanged. Both validators must reject the mismatch and identify the exact field. Also test missing/extra count keys by schema version.

## 3. Current test coverage revalidated

The root-level `ws1_ws2_hardening.test.ts` includes tests for encrypted backup export/preview/confirmation, malformed KDF/nonce fields, successful restore, and rollback when last-good promotion is injected to fail.

The inspected tests do **not** establish coverage for:
- automatic pruning and preservation of all existing backups;
- no-overwrite archive/manifest publication and interrupted pair reconciliation;
- directory-fsync unsupported versus real I/O errors;
- symlink, hard-link, path-escape and verify/re-read TOCTOU attacks;
- local gzip decompression bombs and output ceilings;
- manifest immutability during verification;
- complete state-domain/count validation;
- security-event/isolation/policy preservation through restore;
- independently verified pre-operation backup receipts;
- durable failed-restore terminal receipts after restart;
- exact last-good read-back verification.

No test was executed in this read-only cycle. The acceptance tests above are proposed, not passed.

## 4. Approval and execution boundary

The prior Owner checkpoint explicitly requires separate Owner approval for backup-manager and restore-path source changes. No such approval was supplied in this cycle. Therefore:

- no backup-manager or restore source file was changed;
- no existing backup was opened, created, pruned, moved, renamed, overwritten or deleted;
- no production restore/import/export was run;
- no SQL/Supabase, live wallet, canonical root, protected descendant, permission, deployment or release was changed.

**Safe interim alternative:** Treat current automated backup creation/restore as not yet meeting the no-delete/no-overwrite and independently-verified-pre-restore requirements. Do not use it for a production restore or as the sole safety copy. Preserve the existing backup directory untouched and use a separately verified, Owner-controlled copy until the approved hardening is implemented.

## 5. Next action

Owner review/approval is required for the scoped backup-manager hardening work, beginning with:
1. disable automatic pruning and all implicit deletion;
2. introduce no-overwrite archive/manifest pair creation;
3. make durability errors explicit and verify read-back;
4. add bounded local decompression and no-follow/TOCTOU-safe reads;
5. implement immutable verification receipts and a complete state-domain diff/merge;
6. require a verified pre-operation backup receipt and durable restore journal.

If approval is not yet granted, continue with independent non-destructive audits and keep this register open. Do not mark any of these findings resolved by documentation alone.
