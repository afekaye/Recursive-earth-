# Encrypted Backup Import, Restore Confirmation and Rollback Boundary Audit

**Cycle:** 206  
**Scope:** inspect encrypted export/import staging, manifest binding, archive completeness, replay/idempotency, state-diff visibility, pre-restore backup guarantees and restore rollback. Read-only; do not export/import/restore any backup.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473; source review only.  
**Method:** inspected encrypted bundle creation/decryption, isolated staging, Owner routes/UI, buildBackupImportDiff(), confirmEncryptedBackupRestore(), and prior restore rollback tests/reports. No passphrase was entered, no bundle was exported/imported, no stage was created, no restore was attempted and no live state/backup/database/Supabase/production file was touched.

## Positive controls confirmed

- Encrypted export is Original-Owner-only and uses scrypt-derived AES-256-GCM with 32-byte salt, 12-byte IV, 16-byte authentication tag and AAD on bundles produced by the current exporter.
- The exporter strips forbidden export keys, checks runtime environment-secret values are absent from the serialized payload, zeroes the derived key buffer and records an export audit event.
- Import preview enforces 64 MB raw envelope, 48 MB ciphertext and 128 MB plaintext ceilings; validates scrypt parameter ranges and salt/IV/tag encodings; verifies ciphertext, compressed and plaintext SHA-256; authenticates GCM; bounds decompression; validates state structure/counts; writes decrypted data to isolated staging and verifies its hash.
- Preview does not mutate live state. It creates a random stage ID with a 15-minute expiry and shows a diff before confirmation.
- Restore requires Owner role and exact phrase “CONFIRM RESTORE LIVE STATE”; the UI also sends expected_backup_id.
- The staged payload is re-hashed and structurally validated immediately before restore.
- The restore snapshots exact primary and .last-good bytes, writes primary first, reads it back, verifies exact SHA-256/schema/counts, then promotes to .last-good and commits in-memory state.
- On caught failure, it restores original primary and .last-good bytes independently and verifies both SHA-256 values; if rollback cannot be verified, persistence is blocked.
- The stage is removed in finally after success or failure, so a completed/failed stage cannot be replayed; a new preview is required. A server restart also loses the in-memory stage and fails closed.
- These are substantial controls; the findings below concern metadata authentication, pre-restore durability and restore visibility/state preservation.

## Revalidation — existing canonical findings remain open

- **RE-326:** import/restore lineage and identity validation remains incomplete; the state structure validator checks required arrays but does not provide a complete Owner-visible lineage/security-state comparison.
- **RE-327:** buildBackupImportDiff() exposes only nine count rows (users, sectors, descendants, version history, UCRE, RECOIN wallets/ledger, checkpoints and audit logs) plus descendant identity/version changes. It does not show security_incidents, actor_isolations, security_exceptions, platform policies, reverse-engineering cases, quantum experiments or value-level wallet/treasury differences.
- **RE-328:** failed restore outcome is added to in-memory audit after exact disk rollback but is not durably recorded in active state; restart can lose the failure receipt.
- **RE-164/203:** mandatory pre-restore backup creation still invokes automatic pruneBackups(), which can delete existing backup archives/manifests.
- **RE-165–168:** manifest mutability, untrusted path use, TOCTOU and quarantine copy verification issues remain open.
- **RE-340:** encrypted off-host export serializes the state object only; it does not include the separate audit-archive index/chunks.
- **Existing last-good verification finding:** successful restore reads and verifies primary state, then calls atomicWriteFile(.last-good, diskRaw) but does not independently read back and hash-verify the promoted .last-good file before returning verified_post_restore=true.

## Finding RE-349 — encrypted backup schema accepts bundles without authenticated AAD binding

**Root cause:** createEncryptedBackupBundle() always emits crypto.aad_bound=true and calls cipher.setAAD() with format, schema_version, backup_id, created_at, plaintext/compressed hashes and counts. However, decryptAndVerifyEncryptedBackupInIsolation() does not require aad_bound to be exactly true for schema 1.0.0. It calls decipher.setAAD() only when the field is truthy; false or missing skips metadata AAD binding while the same format/schema is still accepted.

**Impact/evidence:** for a bundle created without AAD binding, the ciphertext/GCM tag still authenticates the ciphertext, and post-decrypt hashes/structure checks still protect payload bytes. But backup_id and created_at are not cryptographically bound to that ciphertext, and the current schema does not distinguish a legacy no-AAD format. This weakens backup provenance and can misattribute an imported bundle in Owner audit/UI records. Current exporter-generated bundles set true; no bundle was created or modified during this audit.

**Preferred solution:** require crypto.aad_bound === true for the current schema version and fail closed if false or absent. If historical no-AAD bundles must remain importable, introduce an explicit legacy schema/version and display a high-severity Owner warning; do not silently treat it as current schema. Bind declared raw_bytes, compressed_bytes and encrypted_bytes into AAD and verify each declared length equals the actual decrypted/decompressed/ciphertext length.

**Alternative:** maintain a separately gated legacy import path that requires explicit Owner acknowledgement and preserves the original envelope digest and provenance warning in the restore journal.

**Dependencies/resources:** Owner-approved schema migration; legacy bundle inventory; updated AAD builder; import tests for missing/false AAD and size-metadata mismatch; durable restore receipts (RE-328).

**Security/data implications:** do not modify existing encrypted backup files. Do not accept unauthenticated provenance metadata as verified. Keep the existing GCM, SHA and size-bound checks.

**Verification criteria:** current schema rejects missing/false aad_bound; exporter bundles decrypt successfully; tampered backup_id/created_at/size metadata is rejected; a legacy schema is only accepted through its explicit path and Owner warning; independent tests verify the AAD contract.

**Approval/status:** schema/legacy migration requires Owner approval. Inspected; optional AAD branch confirmed statically; preferred/legacy alternatives designed; no bundle or runtime test; not independently verified.

## Finding RE-350 — live restore proceeds after pre-restore backup creation without verifying recoverability

**Root cause:** confirmEncryptedBackupRestore() calls createPreOperationBackup() and checks only whether a manifest object was returned. It does not call verifyBackupRestorability() on the newly created pre-restore archive, read the archive back, verify its SHA/decompression/state structure, or persist a verification receipt before writing restoredCandidate to the live primary file.

**Impact/evidence:** a backup can be reported as created even if its archive is unreadable or corrupted. The restore then proceeds to replace live state without independently establishing that the durable pre-restore recovery artifact is actually recoverable. The in-process catch path has exact byte rollback, but that cannot protect against process/power loss after the primary write; the pre-restore backup is the durable fallback for such interruption. No restore or backup operation was executed.

**Preferred solution:** require a full independent verification of the pre-restore archive and manifest before any live-state write. Verify archive bytes, manifest binding, gzip/decryption as applicable, state schema, counts, and isolated reconstruction; persist an immutable verification receipt. Abort before live mutation if any check or receipt write fails. The pre-restore backup must be retained under the no-delete policy.

**Alternative:** create a separate immutable recovery snapshot using a verified write/readback transaction, then perform restore only after the snapshot's receipt and all hashes are durably confirmed.

**Dependencies/resources:** RE-164 no-delete behavior; RE-165 immutable verification receipt; RE-166/167 path and manifest snapshot validation; RE-328 durable restore journal; independent backup verification tests.

**Security/data implications:** never prune or overwrite existing backups. Do not rely solely on in-memory previousPrimaryRaw/previousLastGoodRaw for crash recovery. No live state or backup was changed.

**Verification criteria:** isolated failure-injection tests simulate corrupt/truncated pre-restore archive, missing manifest, receipt-write failure and process interruption after primary write; every case must abort before live mutation or recover from a verified pre-restore snapshot. Confirm no existing backup is removed and original primary/.last-good hashes remain intact on abort.

**Approval/status:** Owner approval required for restore transaction changes. Inspected; pre-restore backup is only checked for truthiness, not restorability; preferred/alternative solutions designed; no backup/restore/test operation; not independently verified.

## Restore diff and security-state preservation

The current restore candidate replaces the live state with the backup snapshot, merging audit_logs by entry ID but not merging current security_incidents, actor_isolations or security_exceptions. The preview diff does not include those domains. This revalidates RE-327: a restore can replace newer incident history or current isolation/exception state without a visible warning. The remedy is a complete domain-level preview and an explicit Owner-approved security-state policy: preserve/merge append-only incident history and current active security restrictions by default, or require a separate explicit Owner decision to restore older security state. Do not silently clear active isolation or discard post-backup forensic records.

## Replay/idempotency and restore rollback review

- Stage ID is random UUID, expires after 15 minutes, is held server-side and is consumed in finally after any confirm attempt. Repeated confirmation with the same stage is rejected; a fresh preview is required.
- Owner phrase is exact and UI sends expected_backup_id; expectedBackupId is optional at the store method boundary, but the stage ID itself binds to one backup ID. Requiring expectedBackupId server-side would strengthen defense-in-depth.
- stagedEncryptedImports is process-local; restart invalidates stages and temporary staging cleanup removes abandoned directories. This is fail-closed, though it means a preview cannot survive restart.
- Rollback snapshots and restores exact primary/.last-good bytes and verifies both hashes on caught failures. The durable failure receipt remains open under RE-328.
- Successful restore verifies primary state before promotion but does not read back .last-good after promotion; the UI's “Live state restored and verified” currently relies on the primary verification result.

## Remediation register and cycle acceptance

- RE-326/327/328: revalidated; no duplicate IDs assigned.
- RE-164–168, RE-340: revalidated; no source change.
- **RE-349:** AAD binding is optional in current schema; require true or use explicit legacy schema; Owner approval required.
- **RE-350:** pre-restore backup is not verified before live replacement; require independent verification receipt; Owner approval required.
- No export/import/restore, passphrase, stage, live backup, source, state, database/Supabase or production operation occurred; no tests were run.
- **Meaningful cycles completed:** 152 (raw ledger tally; provisional pending Cycle 202 reconciliation approval)
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this report commit.
- **Exact next action:** Cycle 207 — audit restore state-domain reconciliation and financial/security invariants, including RECOIN wallet/ledger consistency, Owner policy state, security incidents/isolations, descendant roots/lineage and the full import diff. Read-only; do not import or restore.

**Cycle acceptance:** two distinct restore-integrity findings have root causes, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. No fix or restore success is claimed.
