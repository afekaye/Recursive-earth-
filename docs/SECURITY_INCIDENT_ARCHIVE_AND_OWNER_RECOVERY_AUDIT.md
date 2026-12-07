# Security Incident Retention, Archive Recovery and Isolation Revalidation

**Cycle:** 203  
**Scope:** revalidate security-incident persistence/retention, append-only audit archive integrity, Owner retrieval/recovery, actor-isolation expiry, rate-limit restart behavior, alerting and backup preservation.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473; read-only source review.  
**Method:** inspected recordSecurityIncident(), getIpProtectionSnapshot(), getActiveActorIsolation(), clearActorIsolation(), SecurityAnomalyMonitor, audit archive read/write/summary paths, Owner routes, backup creation/pruning and project archive exclusions. No incident was generated, no isolation was cleared, no archive was read from the live filesystem, and no backup was created/deleted/restored.

## Positive controls confirmed

- Security incidents are persisted in the main state and summarized into audit logs; critical severity is retained in the incident object.
- Owner-only IP-protection status and archived-audit routes require authentication and Owner authorization.
- Owner can explicitly clear an actor isolation; that path creates an audit event.
- Expired isolation is checked against isolated_until and is marked inactive when getActiveActorIsolation() is called.
- Audit archive chunks are written atomically and read-back SHA-256 checked before active audit logs are truncated; active logs are retained if archival fails.
- Archived-audit reads verify each chunk SHA-256 against the archive index and return per-chunk errors.
- These controls do not provide full forensic retention, independent archive trust, off-volume recovery or durable alert delivery.

## Revalidation — existing canonical findings remain open

- **RE-272:** recordSecurityIncident() retains only the newest 300 full SecurityIncidentRecord objects. Older records, including source_ip and endpoint fields, are discarded from the state array without a complete incident archive. The AuditLogEntry created for each incident is only a summary and does not preserve the complete incident object.
- **RE-273:** actor_isolations remains a persistent map. Expiry marks a record inactive but does not archive/remove it; Owner-cleared records also remain. The Owner snapshot returns only currently active, unexpired entries, so historical isolation decisions are not visible in that view.
- **RE-274:** recordSecurityIncident() calls recordAudit(), which persists, and then calls persistToDisk() again, causing two synchronous full-state writes per incident.
- **RE-086 / RE-087:** API/suspicious-probe rate windows are process-local Maps and reset on restart; incident/isolation persistence uses void persistence outcomes, so callers may report success without a durable commit receipt.
- **RE-088 / RE-089:** audit archive writes chunk before index; index failure can leave an orphan chunk while active entries remain; the index has no independent HMAC/signature/hash-chain anchor, and recent-only dedupe does not prove global uniqueness.
- **RE-090 / RE-236:** backend archive status and Owner-only archive access exist, but the primary Owner UI has no integrated archive health/history workflow.
- **RE-233:** archived audit chunks have no retention/expiry policy in the inspected path, creating indefinite storage of personal/operational metadata.
- **RE-164 / RE-203:** automatic backup pruning remains active: createBackupBundle() calls pruneBackups(), which unlinks older manual/pre-operation archive and manifest files beyond 50/80. This directly conflicts with the Owner's current no-delete/no-discard directive. No backup was created or pruned.

## Finding RE-340 — archived audit history is outside the normal backup/export recovery boundary

**Root cause:** RecursiveEarthStore places the audit archive at backupRoot/audit-archive. createBackupBundle() serializes the supplied state object into a gzip bundle; it does not include the audit-archive directory or its index/chunk files. projectArchive.ts excludes the entire backups directory. Therefore neither normal local state backups nor the project ZIP archive includes the archived audit chunks/index.

**Impact/evidence:** active audit_logs and the newest security_incidents may be present in a state backup, but once audit entries have overflowed into audit-archive, those older archived records are not included in that backup bundle or project archive. Loss/corruption of the backupRoot volume can therefore remove the only archived copies. This is a recoverability gap; no archive or backup was changed.

**Preferred solution:** add a separately versioned, encrypted, checksum-verified audit-archive backup artifact. It must include the index and every referenced chunk, verify each chunk and the index before and after packaging, record an immutable manifest and preserve the original archive files. Restore must stage and verify the archive separately before any Owner-approved import; never merge untrusted archive entries directly into active audit_logs.

**Alternative:** replicate the audit-archive directory to a separate Owner-approved immutable storage target using append-only object lock and independently stored signed manifests. Keep local archive as the working copy and do not delete it after replication.

**Dependencies/resources:** Owner-approved archive backup format/storage; RE-088/089 integrity remediation; RE-233 retention/privacy policy; RE-164 no-delete backup policy; encryption/key-management; restore and independent verification workflow.

**Security/data implications:** preserve all existing archive files, backup files and manifests. Do not move, delete, overwrite or prune them. The new artifact must not expose audit records to non-Owner users and must not include credentials or raw secrets.

**Verification criteria:** create a synthetic archive fixture in an isolated test directory; backup contains every indexed chunk and index; corruption/missing chunk causes fail-closed verification; restore to an isolated directory reproduces exact hashes; original archive remains unchanged; project backup manifest explicitly lists archive artifact and integrity report; independent restore test passes.

**Approval/status:** archive backup format, destination and restore/import workflow require explicit Owner approval. Inspected; exclusion from state-only backups and project ZIP confirmed statically; preferred/replication alternatives designed; no archive/backup operation or runtime test; not independently verified.

## Finding RE-341 — critical security incidents have no proactive Owner alert-delivery path

**Root cause:** recordSecurityIncident() records the incident, writes an audit entry and persists state, but does not enqueue an Owner notification or call any notification provider. The inspected server exposes an Owner-only GET status endpoint; no push, email, SMS, webhook or durable notification outbox is invoked by the incident path. The external connector catalog is not an operational alert adapter.

**Impact/evidence:** critical incidents are visible only when the Owner opens or polls the IP-protection status view/API. A critical signature-tamper or extraction incident can therefore remain unnoticed while the Owner is away. No alert was sent or test incident generated.

**Preferred solution:** add a durable Owner alert outbox written atomically with the incident record. Alert severity/category/actor/endpoint must be minimized and privacy-filtered. The Owner UI should show an unread critical alert even offline after local sync. External delivery remains disabled until the Owner explicitly enables a verified provider; retries must be idempotent and report delivery state without deleting the underlying incident.

**Alternative:** implement in-app Owner-only alert inbox and dashboard badge first, with no external notification. This is the safest initial path while connector credential lifecycle remains incomplete.

**Dependencies/resources:** RE-272 full incident archive; RE-274 single-commit incident transaction; RE-318/RE-322 connector credential broker if external delivery is later approved; Owner notification preferences and severity policy.

**Security/data implications:** do not disclose source IP, private endpoints or sensitive incident details to non-Owners or external providers by default. Preserve incidents even if alert delivery fails. No notification was sent.

**Verification criteria:** synthetic critical incident in isolated test creates exactly one durable outbox item; Owner sees it after reconnect; duplicate retries do not duplicate alerts; delivery failure leaves alert pending and incident intact; non-Owner cannot read alert details; external provider remains disabled until explicit Owner authorization.

**Approval/status:** Owner alert policy and any external delivery require Owner approval. Inspected; no proactive alert call found in the incident path; in-app/outbox alternatives designed; no runtime or notification test; not independently verified.

## Finding RE-342 — Owner archive retrieval is capped at the newest 1,000 entries with no cursor/offset

**Root cause:** GET /api/owner/audit-archive caps the requested limit at 1,000. readArchivedAuditEntries() iterates chunks newest-first and stops once the limit is reached; it exposes no chunk cursor, offset, continuation token or oldest-first retrieval parameter.

**Impact/evidence:** when archived history exceeds 1,000 entries, the Owner API returns only the newest 1,000. There is no supported way through this endpoint to page back to older chunks. This compounds RE-236's missing integrated archive UI/export and limits forensic recovery even when old chunks still exist on disk. No archive entries were read.

**Preferred solution:** implement Owner-only cursor pagination using stable chunk ID + entry offset (or chunk sequence), with deterministic ordering, per-chunk integrity verification and explicit continuation metadata. Support both newest-first and oldest-first audit review without allowing caller-supplied filesystem paths.

**Alternative:** provide a verified, Owner-only full archive export with a signed manifest and bounded streaming download; preserve the paginated API for normal UI use.

**Dependencies/resources:** RE-088/089 archive index/chunk integrity; RE-233 retention policy; Owner-only UI; archive export redaction and bounded streaming.

**Security/data implications:** no archive file is altered or exposed. Keep the endpoint Owner-only; do not remove the 1,000 response ceiling without a bounded streaming design.

**Verification criteria:** synthetic archive with more than 2,500 entries can be traversed end-to-end without gaps/duplicates; each page verifies chunk hashes; tampered cursor is rejected; non-Owner denied; memory remains bounded; independent test reconciles page IDs to the full index.

**Approval/status:** Owner archive retrieval/export design requires Owner approval. Inspected; 1,000-entry cap and missing cursor confirmed statically; preferred/alternative solutions designed; no archive read/export/runtime test; not independently verified.

## Actor-isolation expiry and recovery details

- getActiveActorIsolation() correctly checks isolated_until and marks expired records inactive, but the write uses void persistToDisk() and there is no expiry audit event.
- clearActorIsolation() is Owner-only and records ACTOR_ISOLATION_RELEASED, but returns true after void persistence without checking a durable result; this revalidates RE-087.
- getIpProtectionSnapshot() shows only active/unexpired isolations and the latest 80 incidents; expired/cleared history is not presented there.
- The per-IP/per-actor timestamp Maps reset on process restart and have no global TTL/key bound; revalidate RE-086 and RE-275.
- No isolation was cleared, expired or created during this review.

## Remediation register and cycle acceptance

- RE-272/273/274: revalidated; no new IDs assigned for the same root causes.
- RE-086/087/088/089/090/233/236/252/275: revalidated; existing remediation paths remain open.
- RE-164/203: automatic backup deletion remains present and conflicts with the explicit no-delete directive; do not create a backup until a no-delete code correction is verified.
- RE-340: archive files/index are excluded from normal state backup and project ZIP; archive backup/replication solution designed; Owner approval required.
- RE-341: no proactive Owner alert delivery; durable in-app outbox and external-alert alternative designed; Owner approval required.
- RE-342: Owner archive retrieval cannot page beyond newest 1,000 entries; cursor/full-export alternatives designed; Owner approval required.
- No incident, isolation, archive, backup, source, database/Supabase, permission or production state was modified; no runtime tests were run.
- **Meaningful cycles completed:** 149 (raw ledger tally; provisional pending Cycle 202 reconciliation approval)
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this report commit.
- **Exact next action:** Cycle 204 — audit the backup-manager no-delete correction path, immutable backup-manifest verification and archive-inclusion design; prepare a minimal Owner-review patch and isolated tests, but do not change production/main or create/delete backups.
