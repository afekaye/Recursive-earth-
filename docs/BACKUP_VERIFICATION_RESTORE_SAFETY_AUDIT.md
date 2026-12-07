# Recursive Earth — Backup Verification and Restore Safety Audit

**Cycle:** 61  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source audit; remediation proposals only. No backup or restore operation executed.

## 1. Evidence inspected

- `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3` for backup recovery call sites and persistence status.
- Existing local backup verification path: `verifyBackupRestorability()` around lines 370–646.
- Read path: `readVerifiedBackupState()` around lines 648–662.
- Recovery selection: `recoverStateFromBackups()` around lines 663–729.
- Encrypted import path `decryptAndVerifyEncryptedBackupInIsolation()` around lines 943 onward has explicit bounded ciphertext/plaintext limits; the local gzip verification path differs.

## 2. RE-068 — Backup verification rewrites the backup manifest

### Root cause and evidence
At the end of verifyBackupRestorability(), after generating a verification report, the function writes updated last_verified_at and last_verification fields back to the existing manifest using atomicWriteFile(manifestPath, ...). If that metadata write fails, the error is silently ignored and the report is still returned.

### Impact
A read/verify operation mutates the backup's manifest sidecar. Although the compressed archive itself is not changed, the manifest is part of the recovery bundle and its bytes are overwritten. This conflicts with a strict immutable-backup policy and makes verification results coupled to successful mutation of the artifact being verified.

### Solution
Make verification read-only. Return the report without modifying the original manifest or archive. Store verification evidence separately in a versioned, append-only report sidecar (unique report ID, timestamp, backup ID, archive hash, state hash, result hash), or in a separate audit record. Never overwrite a previous report; append a new report.

### Alternative
If manifest metadata must be displayed, keep it in a separate mutable catalog/index that is explicitly not part of the immutable backup artifact. The archive and original manifest remain byte-identical.

### Dependencies and security/data implications
Versioned report format, report integrity hash, retention policy and UI/API distinction between immutable backup manifest and later verification observations. Preserve all existing backup bytes and report files.

### Implementation and verification
1. Add read-only verification mode as the only default.
2. Write verification results to unique sidecars or audit events.
3. Test that archive and manifest SHA-256 values before and after verification are identical.
4. Test repeated verification appends reports and does not overwrite prior reports.
5. Test report-write failure does not change backup validity result or artifact bytes.

**Approval:** source changes require Owner review. No change made.  
**Exact next action:** include read-only verification in the backup retention patch review and add byte-for-byte immutability tests.

## 3. RE-069 — Local backup gzip verification has no explicit decompressed-size ceiling

### Root cause and evidence
verifyBackupRestorability() reads the full compressed archive into memory and calls zlib.gunzipSync(gzBuf) without maxOutputLength or a streaming byte ceiling. The encrypted import path later in the same module has explicit raw/ciphertext/plaintext size limits, but those limits are not applied to local backup archive verification.

### Impact
A malformed or maliciously replaced local gzip archive with a very high expansion ratio could consume excessive memory/CPU during verification or recovery, potentially crashing the application and interfering with backup/recovery availability. This is a defensive resource-exhaustion risk; no such archive or incident was observed.

### Solution
Use bounded streaming decompression with a configured maximum expanded-state size and early abort once the limit is exceeded. Also enforce a compressed archive size ceiling before reading. Derive limits from measured legitimate state sizes plus an Owner-approved growth allowance; do not silently truncate. Fail verification closed with a clear size-limit failure while preserving the original archive for investigation.

### Alternative
Use zlib gunzip with a supported maxOutputLength option where the runtime version is guaranteed, still with compressed-size checks and explicit error reporting. Streaming is preferable for lower peak memory.

### Dependencies and security/data implications
Supported Node version confirmation, maximum legitimate state sizing, storage/memory budget, streaming parser and test fixtures. Do not delete or rewrite the rejected archive. Diagnostics should not expose backup contents or secrets.

### Implementation and verification
1. Measure legitimate state/archive size distribution from non-sensitive fixtures.
2. Define a configurable ceiling and document the growth envelope.
3. Add compressed-size and decompressed-byte checks.
4. Test high-ratio gzip fixture, exact-limit fixture, one-byte-over-limit fixture, truncated/corrupt gzip, normal large backup and restart recovery.
5. Assert rejection does not mutate archive/manifest or production state.

**Approval:** source changes require Owner review. No change made.  
**Exact next action:** add bounded-decompression requirement to the backup patch proposal and define limits from measured fixture sizes before implementation.

## 4. Existing protections observed

- Backup manifests include archive SHA-256, decompressed state SHA-256 and record counts.
- Verification checks manifest fields, archive existence, archive hash, gzip decompression, state hash, JSON parsing, isolated temp-directory atomic reconstruction, structural invariants and record counts.
- Encrypted import applies explicit size bounds and authenticated AES-256-GCM checks.
- Recovery attempts last-good first, then verified backup archives.

These safeguards are useful and should be preserved. The issues above are additive hardening gaps, not a reason to bypass existing verification.

## 5. Cycle acceptance and preservation

This was read-only source inspection. No backup archive or manifest was read from the user's live filesystem, rewritten, deleted, moved or restored. No tests were run. No code, SQL/Supabase/database, financial state, permissions, secrets, canonical roots or protected descendants changed.

RE-068 and RE-069 each have root cause, evidence, solution, alternative, dependencies, security/data implications, implementation, verification criteria, approval status and exact next action. Neither is marked fixed.

**Next cycle:** Cycle 62 — inspect recovery ordering, last-good integrity and rollback behavior, then consolidate all backup-preservation changes into one approval-ready proposal; keep production untouched.
