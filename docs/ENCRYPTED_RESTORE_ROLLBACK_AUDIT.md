# Recursive Earth — Encrypted Restore Commit, Rollback and Failure-Audit Review

**Cycle:** 80  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source review. No restore, backup, staged import or live file operation executed.

## 1. Positive preservation controls verified

In `server/store.ts` `confirmEncryptedBackupRestore()` (blob `030aee399229c5a0a5975eac80343fec101173f3`, around lines 8858 onward):
- captures exact original primary and .last-good bytes and SHA-256 before restore writes;
- requires a pre-restore backup and aborts if it cannot be created;
- verifies staged file hash and backup structure before applying;
- writes primary first, verifies exact expected hash, structural counts and key record counts;
- promotes verified primary bytes to .last-good only after primary verification;
- on failure, restores primary and .last-good independently from exact original bytes and verifies each SHA;
- blocks persistence if rollback cannot be verified;
- always cleans staged plaintext import directory after attempt.

These are important safeguards. Preserve them. They do not eliminate the failure-audit gap below.

## 2. RE-093 — Failed restore/rollback attempt is not durably recorded locally after exact-byte rollback

### Root cause and evidence
At the start of confirmEncryptedBackupRestore(), the function records BACKUP_RESTORE_APPROVED using recordAudit(), then snapshots that audit list into previousState while separately preserving the original primary bytes taken before the audit write.

In the catch path, it appends BACKUP_RESTORE_FAILED to previousState via pushAuditNoPersist(), restores original primary and .last-good bytes exactly, and if rollback succeeds resets lastPersistError/lastPersistAt to their prior values. It then calls syncAuditLogToSupabase(failAudit) asynchronously, but does not durably persist the failure event locally. After process restart, the restore attempt may have no local durable audit trail; remote sync is not a guaranteed local record.

### Impact
The Owner receives the immediate API error, and the current process may hold the failure event in memory, but exact-byte rollback restores the pre-attempt files. The failure audit can therefore disappear after restart if remote sync did not complete. Resetting lastPersistError also means the backup status panel may not retain a restore failure indicator after a successful rollback.

### Solution
Use a separate append-only restore-attempt journal outside the primary state and .last-good files. Record:
- restore attempt ID and staged backup ID;
- approval event and timestamp;
- pre-restore primary/last-good hashes;
- pre-restore backup ID and verification result;
- restore phase reached;
- failure classification;
- rollback verification result and resulting file hashes;
- remote audit-sync status.

Write and verify this journal independently, without modifying the exact bytes being rolled back. Keep it Owner-only and preserve it under the same non-destructive retention rule. A failed journal write must produce an explicit degraded warning and must not be represented as a fully audited restore attempt.

### Alternative
Append a signed restore-attempt record to a dedicated immutable audit archive after rollback is verified, with a separate failure-safe staging journal so an archive failure cannot erase the only record.

### Dependencies/security/data implications
RE-067 backup preservation, RE-068 immutable verification, RE-088/089 audit archive consistency, RE-060/073 persistence outcome. Do not include passphrases, decrypted backup payloads, tokens or secrets in the attempt journal. Preserve original primary/last-good bytes exactly.

### Verification
Inject failure at each restore phase: pre-backup, staged read, primary write, primary read-back, count check, last-good promotion, in-memory commit and rollback. For each case, assert exact original primary/last-good hashes after successful rollback and a durable restore-attempt record with correct phase/result. Restart and verify the record remains. If journal persistence fails, UI must show degraded audit status.

**Approval:** source/audit format changes require Owner review. No change made.  
**Exact next action:** design a separate restore-attempt journal schema and append protocol; do not alter restore code yet.

## 3. Restore-specific status observations
- Pre-restore backup is explicitly required in this method, unlike the general pre-operation helper callers identified in RE-082/092.
- On rollback failure, the code sets persistenceBlockedOnCorruption=true and records a lastPersistError, preserving fail-closed behavior.
- On successful rollback, it restores previous persistence flags/timestamps to preserve the pre-restore status; this can hide the failed attempt from the backup status snapshot, reinforcing the need for a separate durable attempt journal.
- The staged plaintext directory is removed in finally. This is a useful sensitive-data cleanup control; retries require the original encrypted bundle to be staged again. Do not retain decrypted staging indefinitely.

## 4. Cycle acceptance and preservation

Read-only code inspection only. No backup file, manifest, encrypted bundle, passphrase, staged import, primary state or last-good file was accessed or changed. No restore or rollback test was run. No code, data, database, permissions, secrets, canonical roots or protected descendants changed.

RE-093 has root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Positive exact-byte rollback controls are recorded and must be preserved.

**Next cycle:** Cycle 81 — inspect the encrypted backup export/import cryptographic envelope, key derivation, authentication and metadata binding; identify any gaps without handling live secrets or backup files.
