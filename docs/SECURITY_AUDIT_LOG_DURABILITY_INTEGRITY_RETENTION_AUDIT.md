# Security Audit Log Durability, Integrity and Retention Audit

**Cycle:** 146  
**Scope:** current-main application audit log, archive chunks/index, persistence failure behavior and suitability for the proposed session-recovery journal.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only inspection of server/store.ts, server/backupManager.ts, package test script and audit archive types. No audit entries, archive files, backups or live state were changed.

## Executive decision

The existing audit subsystem provides useful operational logging and accidental-corruption checks: active logs are capped at 500 when archival succeeds, archive chunks are read back and hashed, and the index records each chunk hash. It is not a tamper-evident security ledger and must not be reused as the session recovery journal.

Two new gaps and one revalidation of a previously recorded persistence finding were identified:
- RE-160 revalidation: recordAudit returns an entry even when durable application-state persistence failed; this is not a new finding ID or a new count.
- RE-232: audit archive integrity is hash-only and the index/chunks are not externally signed; an actor able to rewrite both can forge a consistent archive.
- RE-233: archived audit chunks have no enforced retention/pruning policy in the inspected path, so the archive and personal/operational details can grow indefinitely.

## Revalidation of RE-160 — audit event API shares the existing persistence false-success defect

### Evidence

- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3, lines 4831–4841: recordAudit() adds an entry, calls enforceAuditRetentionWithArchival(), calls persistToDisk(), starts syncAuditLogToSupabase(full) without awaiting it, and returns the entry.
- The same file, lines 2570–2604: persistToDisk() returns void. On failure it sets lastPersistError, pushes a PERSISTENCE_WRITE_FAILED entry only in memory through pushAuditNoPersist(), and writes a console error. recordAudit() cannot determine whether the event reached durable storage.
- Lines 1856–1897: archival failure records lastAuditArchiveError and leaves overflow entries in active audit_logs to avoid silent loss. recordAudit() ignores the archival result and returns the entry regardless.
- The function's returned AuditLogEntry therefore means “created in memory,” not “durably recorded.” No durable-success receipt is returned to callers.

### Root cause and impact

This is not a new root cause or a new finding ID. It is a concrete audit-log call-site manifestation of RE-160, already recorded in the historical ledger: the shared void persistToDisk() API suppresses write failure outcomes and mutation callers can report success without a durable commit. Audit creation inherits that same defect. A filesystem error can leave the new audit event only in memory while the caller receives a normal AuditLogEntry. After restart, that event may be absent. The failure event itself is also only pushed in memory after the failed persistence attempt. This can create gaps in security/audit history without the caller knowing.

### Remediation

1. Introduce an explicit AuditWriteResult that distinguishes persisted, persisted_with_archive_pending, memory_only, and failed.
2. Make persistence return an actual success result (or a separate durable write interface) and propagate it through recordAudit.
3. For critical security events, do not report success or proceed with the protected operation until a durable audit receipt is obtained; where operation atomicity is impossible, write an independent durable security-event journal first.
4. Keep noncritical telemetry best-effort, but label it as such and never describe it as a durable audit event.
5. Expose bounded, Owner-only persistence/archive health status without leaking event contents.
6. Do not rely on the same failing application-state file to record that the application-state write failed; use an independent, restricted error channel.

Alternative: until the durable API exists, classify recordAudit as best-effort and require critical routes to check persistence health explicitly before claiming that a security event was durably recorded.

### Verification

Inject ENOSPC, EIO, permission denial, atomic rename failure, last-good failure and archive-index failure. Assert each caller receives the correct non-durable status; critical operations do not claim durable audit success; no event is silently removed; and restart reveals only events whose durable receipt was issued.

## Finding RE-232 — audit archive SHA-256 checks do not provide tamper evidence

### Evidence

- server/backupManager.ts blob 9d104e748da7a49322f725c874537427a22600b8, lines 1495–1623: archiveOverflowAuditEntries writes a JSON chunk, computes SHA-256, reads it back, then writes audit-index.json containing the chunk hash and verifies the index hash.
- Lines 1476–1493: readAuditArchiveIndex validates format and basic structure but has no signature or external trust anchor.
- Lines 1668–1707: readArchivedAuditEntries compares each chunk hash to the hash stored in the same mutable index.
- The chunk payload contains the full audit entries; the index and chunk are both ordinary files under the same auditArchiveDir.

### Root cause and impact

The checks detect accidental corruption when the index remains trustworthy. They do not detect an attacker who can rewrite a chunk and recompute its hash in audit-index.json, or replace the index and all chunks consistently. The archive is therefore not an immutable or tamper-evident audit ledger.

### Remediation

1. Keep current SHA checks as accidental-corruption detection.
2. Add a separate signed append-only audit stream for high-assurance security events, using a dedicated signing key outside the application host or an independent append-only audit sink.
3. Chain events with sequence and previous-event hash; sign each chunk/index root or signed manifest; pin the public key outside the archive directory.
4. Verify signatures and the complete chain before using archived entries as incident evidence.
5. If signing infrastructure is unavailable, explicitly classify the archive as operational history only, not tamper-proof evidence.
6. Keep the session-recovery journal separate from this archive; do not let application-state restore or archive retention alter recovery state.

Alternative: external append-only log service with independent administrative control and signed receipts. If unavailable, use two-person manual incident evidence for high-risk operations.

### Verification

Rewrite a chunk and update the index hash; the unsigned archive should demonstrate the current limitation, while the new signed audit stream must reject the forged chain. Test missing/reordered/duplicated chunks, wrong signer key, retired key, truncated journal and full archive replacement. Ensure the archive cannot change session authorization or Owner permissions.

## Finding RE-233 — audit archive retention is unbounded in the inspected implementation

### Evidence

- server/store.ts lines 1861–1880 caps active audit_logs at 500 and archives overflow entries.
- server/backupManager.ts lines 1594–1605 appends each chunk to audit-index.json and increments total_archived_entries.
- readArchivedAuditEntries() reads the newest chunks subject to a query limit; this is a read limit, not an archive-retention policy.
- No archive pruning/expiry/retention routine was found in the inspected audit archive path. The audit archive directory is separate from the manual/pre-operation backup retention pruning.
- Archived entries include actor_email, resource identifiers and free-form details, so indefinite accumulation can retain personal and operational information.

### Root cause and impact

Retention is enforced only for the active in-memory/state audit list. Overflow chunks and the index accumulate without a defined retention, legal hold, redaction or secure disposal policy. This can cause unbounded disk growth and retain personal/security details longer than necessary. Deleting chunks automatically would risk losing incident evidence, so no cleanup should be added without a governed policy.

### Remediation

1. Define Owner-approved retention classes for security incidents, Owner decisions, financial/RECOIN events, ordinary operational events and diagnostics.
2. Separate legally/security-required evidence from low-value telemetry; never apply a single short TTL to all classes.
3. Add explicit legal/incident hold metadata and a no-prune default for open incidents.
4. Implement an Owner-approved archival tier (encrypted, signed, access-controlled) and a verified retention scheduler that records every disposal decision.
5. Redact/minimize actor_email and free-form details where not needed; never archive credentials, tokens or key values.
6. Add capacity monitoring and warn before disk pressure; do not silently prune.
7. Preserve existing chunks and index until a retention policy and migration are approved.

Alternative: keep all current archives untouched and introduce only disk-usage monitoring plus an Owner warning until the retention policy is approved.

### Verification

Generate multiple archive chunks in a disposable directory; verify no deletion occurs without an explicit policy/hold decision; test held and expired entries, audit evidence export, archive hash/signature verification, retention scheduler crash/restart, and disk quota alerts. Assert no open incident evidence is removed and no sensitive secret enters archive content.

## Cross-reference and non-duplication

The audit-write false-success behavior described above is already covered by RE-160 in the historical ledger (void persistence writer and mutation APIs returning success without a durable commit). It is retained here as route-level evidence for the audit subsystem, not assigned a new finding ID and not counted as a separate defect.

## Recovery-journal separation decision

The existing audit archive must **not** be used as the session recovery journal:
- it lives under general application backupRoot;
- it stores broad application event payloads and actor emails;
- its index/chunk hashes are not signed;
- recordAudit does not provide a durable success receipt;
- retention is not bounded for archived chunks;
- application-state restore and general store lifecycle are separate from the recovery utility.

The recovery journal must use the dedicated integrity/privacy design from Cycle 145, a separate restricted location, independent signer/trust anchor, explicit retention and a durable state machine. The application audit log may receive a non-secret reference to the incident ID after the recovery completes, but it must not be the workflow authority.

## Approval and status

**Owner approval required:** audit result API changes, critical-operation gating, signed archive format, external audit sink, retention classes, redaction, archive migration and deletion policy.

**Status:** two new findings (RE-232 and RE-233) inspected and investigated, plus RE-160 revalidated; solutions and alternatives designed; no code changes; no tests executed in this session; not independently verified. Existing active-log retention and hash read-back controls are preserved. No audit entries, archives, backup, database, session, secret, RECOIN balance or deployment changed.

**Exact next action:** Owner review of durable audit result semantics, signed security-event stream and retention classes. After approval, implement the result contract and fault-injection tests first; do not prune or rewrite existing archives.
