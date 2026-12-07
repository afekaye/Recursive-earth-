# Audit Event Secret-Leakage and Safe-Detail Schema Audit

**Cycle:** 150  
**Scope:** audit event detail creation, local/archive persistence, Owner/API rendering and Supabase append projection.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only inspection of representative security, backup, persistence and error-event call sites. No real audit contents were queried or exported; no audit event or Supabase record was created.

## Finding RE-237 — free-form audit details are not centrally redacted before local, archived and Supabase persistence

### Evidence

- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3: recordAudit() accepts a free-form details string and stores the AuditLogEntry without a centralized secret/path redactor. No audit-specific sanitize/redact helper was found in the inspected store/server/backup files.
- Representative error-event call sites pass raw error messages or error-derived text into audit details, including backup create/import/restore failures and PERSISTENCE_WRITE_FAILED. Filesystem/crypto/provider errors can include paths, request metadata or other implementation details.
- server.ts Owner-access denial records include req.originalUrl in details. originalUrl can include query-string values; the current call site does not strip the query string before logging.
- server/supabaseSync.ts blob 5f69a4d45e490a9fe3b1f8289e4c3bf438cee363, lines 313–325: syncAuditLogToSupabase() forwards entry.details into the details JSON field of appendSyncEvent(). recordAudit() starts this projection without awaiting it. There is no redaction at the Supabase projection boundary.
- The archive reader and Owner archive endpoint return AuditLogEntry.details as stored; the active NotificationsCenterApp also renders details directly. The archive API is Owner-only, but the data is replicated to multiple storage/display surfaces.
- No test was found in the inspected suite that inserts sentinel secrets into audit details and asserts absence from local state, archive chunks, Supabase append payload, API responses, notifications and logs.

### Root cause

Audit details are unstructured free-form strings and the logging API assumes each caller is safe. Error messages, URLs and security-incident details are passed through to local state, archive chunks, Supabase sync and UI without a shared ingestion-time redaction or schema policy. Output-only redaction would be too late because sensitive data may already be persisted and synchronized.

### Impact

A future or existing caller can accidentally place bearer tokens, API keys, passwords, URL query values, absolute internal paths, provider request fragments or personal data in an audit detail. Such data may then be copied to the application-state file, audit archive, Supabase sync event, Owner UI or export. This audit found no proof that a real credential has already been logged; the risk is an unguarded data-ingress boundary.

### Preferred remediation

1. Replace free-form details for security-critical events with versioned structured event schemas and allowlisted fields.
2. At ingestion, convert arbitrary Error objects to a safe representation containing only stable error code, error class, provider identifier, bounded HTTP status and correlation ID. Never store raw stack/message by default.
3. Use a central redaction function as defense in depth before any audit persistence:
   - redact Authorization/Bearer values, cookies, JWTs, Supabase keys, Gemini/OpenAI keys, AWS credentials and password/passphrase/secret assignments;
   - strip URL userinfo, query values and fragments; record route template/path only;
   - redact absolute filesystem paths and environment variable values;
   - enforce maximum detail length and safe character/encoding bounds.
4. Do not log request bodies, prompts, backup passphrases, session tokens, raw credentials, complete provider responses or full URLs.
5. Replace req.originalUrl with req.path or a route template in security-denial events; retain query parameter names only if strictly needed.
6. Apply the same sanitized event object to local active logs, archive chunks, Supabase append events, UI and exports. Do not create separate unsanitized copies.
7. Keep actor identity separate from details. Store immutable actor ID; include actor email only for explicitly justified audit categories and subject to privacy policy.
8. Make the redactor/schema version explicit and record a non-sensitive redaction count/status for review. Do not include the matched secret value in error reports.
9. Add a migration/display strategy for historical events without rewriting existing archives; mark historical data as legacy/unredacted and restrict raw access.

### Alternative

If a complete schema migration cannot be approved immediately, introduce a conservative ingestion redactor for all free-form detail strings, replace known raw error-message call sites with stable error codes, remove query strings from req.originalUrl, and block audit events containing high-confidence secret patterns. Treat this as temporary defense in depth; regex redaction is not a substitute for structured allowlists.

## Verification

- Inject sentinel Bearer tokens, JWTs, sb_secret/sb_publishable values, AI provider keys, AWS-style keys, password/passphrase fields, URL query tokens, URL credentials, cookies and absolute paths into synthetic event inputs.
- Assert no sentinel appears in the persisted application state, archive chunk, Supabase append payload, Owner archive API response, active notifications, export artifact or console/error logs.
- Verify safe error code/provider/status/correlation fields remain available for incident diagnosis.
- Test encoded/URL-escaped values, mixed case, multiline input, nested JSON, Unicode, long strings and malformed errors.
- Ensure actor-scoped active log behavior and Owner-only archive access remain unchanged.
- Confirm redaction is deterministic and does not mutate unrelated user/application data.
- Legacy archives remain preserved and explicitly labelled legacy; no automatic rewrite.

## Approval and status

**Owner approval required:** event schema migration, redaction policy, historical log access, actor email retention, Supabase event projection changes, export behavior and any legacy archive migration.

**Status:** representative call sites inspected; no centralized redaction found; potential leakage path identified; no actual secret leakage demonstrated; preferred/alternative remediation designed; no code or audit content changed; no runtime tests executed; not independently verified.

**Exact next action:** Owner review of safe audit event schema and redaction policy. After approval, implement a central ingestion boundary and sentinel-secret tests before changing historical archives or export behavior.
