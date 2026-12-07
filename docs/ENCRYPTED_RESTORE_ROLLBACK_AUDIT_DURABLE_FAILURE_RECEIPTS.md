# Encrypted Restore Rollback, Audit and Seal Consistency Audit

**Cycle:** 200  
**Scope:** encrypted backup restore failure handling, exact disk rollback, in-memory state, restore-attempt audit durability, descendant seal behavior, and post-restore consistency.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source/test inspection.  
**Method:** inspected `server/store.ts`, `server/backupManager.ts`, and `ws1_ws2_hardening.test.ts`. No restore was executed, no failure was injected, and no live state, backup, database or production file was opened or changed.

## Positive controls confirmed

- Restore snapshots exact primary and `.last-good` bytes and SHA-256 values before the restore attempt.
- The candidate is written to primary first, then independently read back, hash-checked, structurally validated and count-checked before `.last-good` promotion.
- A caught failure restores primary and `.last-good` independently and verifies their exact original SHA-256 values.
- If rollback cannot be verified, persistence is blocked; if verified, the prior persistence-blocked flag, error and timestamp are restored.
- The existing injected last-good-promotion test confirms failure is reported and exact original primary/last-good bytes and pre-restore in-memory descendant state are restored.

## Finding RE-318 — failed restore outcome is not durably recorded in the active state after exact rollback

**Root cause/evidence:** `confirmEncryptedBackupRestore()` snapshots original primary/last-good bytes before it records `BACKUP_RESTORE_APPROVED`. If a later phase throws, the catch block restores `this.state = previousState`, appends `BACKUP_RESTORE_FAILED` to that in-memory object with `pushAuditNoPersist()`, then restores the original disk bytes directly. It deliberately does not call `persistToDisk()` after rollback. Therefore the failure event is not committed to primary or `.last-good`. The approval event is also absent from the restored active files because they are reset to pre-approval bytes; the pre-operation backup was created after approval and may contain that approval event, but it does not contain the eventual failure outcome. The existing rollback test asserts exact bytes and restored descendant state but does not assert a durable restore-attempt/failure receipt.

**Impact:** after a failed restore, the running process has an in-memory failure audit entry, but a restart reloads the exact pre-restore files and loses the failure outcome. The Owner may not have a durable, immediately discoverable record explaining that a restore was approved and failed. This is especially important when rollback itself fails and persistence is blocked. The behavior is a consequence of exact rollback, not evidence that the rollback bytes are wrong.

**Preferred solution:** add a separate append-only restore-operation journal outside the primary/last-good state files. Before candidate commit, durably record a minimal attempt-start/Owner-approval receipt with backup ID, stage ID, timestamp, actor ID, pre-restore file digests and a unique operation ID. After success or rollback, append a terminal outcome receipt with candidate digest, rollback verification state, exact failed phase and final primary/last-good digests. The journal must have its own atomic-write/read-back/hash contract and be included in Owner recovery diagnostics; it must not modify the protected original state bytes during rollback. If the journal cannot commit, do not begin restore.

**Alternative:** write a separate immutable sidecar receipt under a dedicated recovery-journal directory, then link it from the Owner audit view. Do not append to the state file after rollback, because that would violate the exact-byte rollback contract and could re-open writes to a corruption-blocked store.

**Dependencies/resources:** Owner approval for a durable recovery-journal format and location; atomic-write durability contract; recovery-journal integrity and retention policy; Owner-only read access; failure-injection tests for journal-start, restore-commit, rollback and terminal receipt.

**Security/data implications:** preserve exact original primary and `.last-good` bytes on rollback. The journal must not contain passwords, tokens, raw backup passphrases or sensitive descendant payloads. Do not delete backups or historical state. If journal persistence fails, fail closed before any restore mutation.

**Verification criteria:** inject failure after approval, pre-restore backup, primary candidate write, primary verification, last-good promotion and rollback; after process restart, Owner diagnostics must show one attempt-start receipt and exactly one terminal success/failure receipt with matching operation ID and file hashes. Verify failed attempts do not alter original state bytes, successful attempts still pass post-restore verification, and rollback failure remains blocked with clear evidence.

**Status:** inspected; non-durable failure outcome confirmed statically; preferred/alternative remedies designed; no restore/failure injection or runtime test; not independently verified; Owner approval required.

## Revalidation — existing seal and last-good verification gaps

- **RE-306/307:** rollback and successful restore clear the in-memory descendant seal map and re-sign every descendant from the current state. The exact previous seal map is not snapshotted/restored. This remains within the previously recorded in-memory seal lifecycle and digest-coverage findings; not duplicated.
- **Existing Stage 1A-2 restore finding:** after writing `.last-good` on successful restore, the inspected path does not independently read back and hash-verify that promoted file. `atomicWriteFile()` fsyncs the temporary file but treats directory fsync as best-effort. This revalidates the prior post-restore fallback verification and directory-durability findings; not duplicated.
- **Positive test scope:** the injected failure test covers a throw after primary write and before last-good promotion, exact file-byte rollback and in-memory descendant restoration. It does not prove durable failure-audit recording, original seal-map restoration, or post-promotion `.last-good` read-back.

## Test coverage and limitations

- Inspected `ws1_ws2_hardening.test.ts` test “Stage 1A-2: encrypted restore rollback restores exact original files and verifies both hashes” and the injected last-good-promotion failure test.
- The injected test is real test code but was not executed in this read-only GitHub session.
- No local runtime, filesystem failure injection, restore, or restart was performed.

## Remediation register and acceptance

- **RE-318:** failed restore outcome is only appended to in-memory audit after exact disk rollback and is lost on restart; separate append-only recovery-operation journal and sidecar alternative designed; Owner approval required.
- RE-306/307 and prior last-good read-back/directory-fsync findings remain open and are revalidated, not duplicated.
- No state, backup, seal, source, database, Supabase or production data was changed.
- **Next task:** Cycle 201 — read-only audit of Owner backup verification/reporting visibility and whether archive, state, index, manifest, quarantine and recovery-journal errors are exposed completely without leaking sensitive paths or payload data. Do not create, verify, export, import or restore backups.

**Meaningful-cycle result:** one distinct recovery-audit durability finding with root cause, evidence, preferred/alternative remedies, dependencies, security/data implications, Owner approval status and measurable verification criteria.

**Cycle acceptance:** accepted as a read-only audit deliverable. No issue is represented as fixed; no runtime test or independent verification is claimed.
