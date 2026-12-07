# Recursive Earth — Health Diagnostics, Error Redaction and Audit-Log Disclosure Audit

**Cycle:** 114  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source audit. No live health endpoint, audit archive, server log, secret value or user data was accessed.

## 1. Evidence inspected

- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`:
  - `GET /api/health` has no authentication middleware. It returns environment-configuration booleans, Supabase missing-table names, verification error strings, read/write/RLS status and diagnostic details.
  - `POST /api/owner/supabase-verify` updates the shared `lastStartupStage1Check` object with Owner-run detailed read/write and RLS results. The public health endpoint then serializes those same details.
  - `GET /api/auth/bootstrap-status` has no authentication middleware and returns the full result of `store.isOwnerAuthConfigured()`.
  - `POST /api/sync/reconcile` requires authentication but not Owner role and returns the complete store result directly.
  - Owner backup and audit archive routes are correctly protected by `requireAuth` and `requireOwner`.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`:
  - `isOwnerAuthConfigured()` returns `ownerEmail`, `ownerClaimed`, `envPasscodeActive` and `claimSecretConfigured`.
  - `reconcileOfflineMutations` includes `this.lastPersistError` verbatim in the per-mutation response message after persistence failure.
  - `persistToDisk` stores raw filesystem `err.message` in `lastPersistError`, writes it to a `PERSISTENCE_WRITE_FAILED` audit detail and emits it to `console.error`.
  - `recordAudit` stores the supplied `details` string without a central redaction step, persists it, and asynchronously sends the full entry to Supabase.
  - Existing callers include raw backup/pre-migration error messages and user-supplied fields such as sponsor name, contribution category/title and checkpoint label in audit details.
  - `getBackupStatusSnapshot()` returns raw `last_persist_error`, `last_recovery_event`, backup manifests and quarantine metadata. Its route is Owner-only, but it has no dedicated safe diagnostic DTO.
  - `listAuditLogs(user)` correctly limits non-Owner users to their own entries; Owner receives the full recent log.
- `server/security.ts`, blob `56a6032d9ed2dad5121737139d649e19261c70ae`: `getSafeErrorMessage` only replaces values beginning with `AIza`, `sk-` or `eyJ`; it does not redact database connection strings, generic Bearer tokens, Supabase `sbp_` tokens, filesystem paths or other credential formats.
- `src/lib/supabaseCheck.ts`, blob `b4d10361ddb952fb91d4751bc968cf6501a5c78f`: `sanitizeError` strips `AIza`, `sk-`, `eyJ` and `sbp_` patterns, but not database URLs with embedded credentials, file paths or other provider tokens.
- Prior audit `docs/API_AUTHORIZATION_BOUNDARY_AUDIT.md` already noted that health and bootstrap endpoints are public and require future information minimization. This cycle verifies the actual returned fields and the Owner-verification-to-public-health data flow.

## 2. RE-185 — Public bootstrap status discloses the full Owner email and authentication configuration

### Root cause and evidence

The unauthenticated `GET /api/auth/bootstrap-status` route returns `store.isOwnerAuthConfigured()`. That method returns the full `owner_email`, whether an environment passcode is active and whether the first-run claim secret is configured.

### Impact

Any unauthenticated caller can discover the Original Owner's full email address and infer details of the first-run authentication configuration. This increases targeted phishing, credential-stuffing and Owner-account reconnaissance risk. No live endpoint was queried.

### Solution

Return a minimal public bootstrap DTO only, such as `ownerClaimed` and `setupRequired`. Do not return Owner email, passcode status or claim-secret configuration to unauthenticated clients. If the UI needs an email hint, return a separately reviewed masked representation only after Owner approval. Put detailed configuration behind an authenticated Owner-only diagnostic route.

### Alternative

Remove the public bootstrap endpoint and let the login/claim routes return generic, non-enumerating responses. Keep the UI flow independent of Owner email discovery.

### Dependencies/security/data implications

Requires frontend bootstrap-flow review and a versioned response DTO. Do not alter the stored Owner email or authentication credentials. Avoid exposing whether a secret is configured.

### Verification

Anonymous requests must never return full/masked Owner email, passcode configuration, claim-secret configuration or credential state. Test claimed/unclaimed and environment-managed/passcode-managed cases; confirm the legitimate login/claim UI still functions without account enumeration.

**Approval:** public authentication response changes require Owner review.  
**Exact next action:** propose a minimal bootstrap DTO and update frontend consumers only after review.

## 3. RE-186 — Public health endpoint exposes detailed Supabase diagnostics and Owner-run verification results

### Root cause and evidence

Unauthenticated `GET /api/health` returns:
- environment secret-presence booleans, including service-role-key configured status;
- exact missing table names and verification errors;
- read/write/read-back/cleanup and RLS test booleans;
- `details` and `rlsDetails` strings.

The Owner-only `POST /api/owner/supabase-verify` writes detailed probe results into the shared `lastStartupStage1Check` variable. The public health endpoint serializes that same object, so a private Owner diagnostic operation can make detailed verification output publicly visible afterward.

### Impact

Unauthenticated callers can infer internal schema/table names, database readiness, RLS behavior, privileged integration configuration and diagnostic error content. Depending on the underlying error, details may include internal object names, paths or connection information. No actual secret value was observed in this audit.

### Solution

Split public and Owner diagnostic models:
1. Public `/api/health` returns only minimal readiness booleans and a generic status code.
2. Move table names, error strings, RLS details, integration configuration and read/write probe outcomes to an Owner-only route.
3. Do not store Owner verification results in a global object serialized by a public endpoint.
4. Redact all error details before returning the Owner DTO; use stable error codes and safe summaries.
5. Remove secret-presence booleans from the public response unless there is a specific, reviewed operational need.

### Alternative

Keep the public health route disabled by default and expose it only behind an Owner-controlled monitoring integration with explicit access restrictions.

### Dependencies/security/data implications

Requires separate public/Owner health DTOs, frontend changes and health-monitor compatibility tests. Do not change Supabase configuration, tables, RLS or data. Do not expose actual service-role/anon key values.

### Verification

Call public health before and after Owner verification; assert the response remains identical in schema and contains no table names, raw error strings, RLS details, environment secret-presence flags or Owner diagnostic values. Confirm Owner-only route still exposes useful redacted diagnostics.

**Approval:** health response and route changes require Owner review.  
**Exact next action:** design public-minimal and Owner-detailed health DTOs with explicit field allowlists.

## 4. RE-187 — Authenticated non-Owner offline-sync response can disclose raw filesystem persistence errors

### Root cause and evidence

`POST /api/sync/reconcile` requires authentication but not Owner role. When `persistToDisk` fails, `reconcileOfflineMutations` includes the raw `lastPersistError` in a per-mutation message and returns it. Node filesystem errors can contain absolute file paths, operation names and OS-level details.

### Impact

Any authenticated user allowed to submit offline mutations can potentially trigger a persistence error and receive internal filesystem path/configuration information. This is an information disclosure beyond the user's operational authorization.

### Solution

Return a stable public error code and safe message, e.g. `PERSISTENCE_UNAVAILABLE`, without the underlying OS error. Keep the detailed diagnostic in a protected Owner-only channel after applying secret/path redaction. Preserve the original failure classification and correlation ID for debugging.

### Alternative

Return a generic reconciliation failure to non-Owners and expose a correlation ID that the Owner can use to retrieve a redacted diagnostic report.

### Dependencies/security/data implications

Requires a safe error DTO and separation between internal diagnostic cause and client-facing message. Do not hide the fact that persistence failed; communicate that the mutation remains queued and was not committed.

### Verification

Inject ENOENT, EACCES, disk-full and rename/fsync failures using synthetic temporary paths. As a non-Owner, assert the response includes the safe code and queue-retention status but no path, raw OS message or secret. As Owner, verify the protected diagnostic includes a redacted cause and correlation ID.

**Approval:** sync API error contract change requires Owner review.  
**Exact next action:** design a typed reconciliation error result with safe client message and Owner diagnostic reference.

## 5. RE-188 — Persistent audit and console logs accept unredacted errors and user-provided text

### Root cause and evidence

`recordAudit` accepts arbitrary `details` and persists/syncs them without a central redaction layer. Confirmed callers include:
- `persistToDisk` with raw filesystem error text;
- pre-migration/pre-operation backup failure with raw `err.message`;
- backup verification failure with joined report errors;
- user-provided sponsor name, contribution category/title and checkpoint label interpolated into details.

`persistToDisk` also writes raw filesystem error text to `console.error`. `getSafeErrorMessage` is used only in selected route catches and is not a universal audit/log sanitizer.

### Impact

Secrets pasted into user metadata, tokens included in error details, database URLs and local filesystem paths can become durable audit data and host logs. Owner-only access reduces exposure but does not make persistent secret retention safe. Supabase audit sync can replicate the same unsanitized detail.

### Solution

Introduce one central `redactSensitiveText` function used before any audit persistence, console logging, Supabase audit sync or client response. It should:
- redact bearer tokens, JWTs, provider/API keys, connection strings with credentials, private-key/PEM blocks and known runtime secret values;
- redact absolute filesystem paths to safe path identifiers/basenames where full paths are not essential;
- normalize/scan user-provided details and error messages;
- never include raw secret values in the redaction report;
- preserve a correlation ID and stable error code;
- distinguish sanitized display detail from the original domain record, which must remain unchanged.

Keep detailed raw diagnostics only in a restricted local incident channel with explicit access/retention controls, and do not mirror raw diagnostics to Supabase.

### Alternative

Replace free-form audit details with structured event fields and safe reason codes. Store user-provided content only in its domain record and reference that record from the audit event, rather than copying the full text into the log.

### Dependencies/security/data implications

Requires a central redaction library, structured audit schema, tests for all sinks and a controlled migration/reader strategy. Do not delete or rewrite existing audit history; new events must be safe. Preserve actor IDs and audit provenance.

### Verification

Inject synthetic secrets, bearer tokens, database URLs, absolute paths and secret-like user text into every audit/error sink. Assert persisted audit, console output, client responses and Supabase payloads contain only redacted values. Confirm normal non-sensitive audit content and correlation IDs remain intact.

**Approval:** audit schema/logging and error DTO changes require Owner review.  
**Exact next action:** prepare a shared redaction policy and sink inventory; do not rewrite historical audit logs.

## 6. RE-189 — Owner diagnostics expose raw persistence/recovery error fields without a dedicated redacted DTO

### Root cause and evidence

The Owner-only `getBackupStatusSnapshot` returns `last_persist_error`, `last_recovery_event`, backup manifests and quarantine metadata directly. Owner-only access is correctly enforced, but the returned values are not normalized through a safe diagnostic serializer. `last_persist_error` originates from raw filesystem error messages.

### Impact

Even an authorized Owner diagnostic response can expose absolute paths, environment-specific details or accidental credential text. This is less severe than public disclosure but conflicts with the requirement that diagnostic responses be redacted and controlled.

### Solution

Create a typed Owner diagnostic DTO with stable error codes, sanitized message, basename/relative recovery identifier, event timestamp, hash and correlation ID. Keep raw filesystem exceptions out of API payloads. Provide a separate explicit, local-only forensic inspection workflow if the Owner needs raw OS details.

### Alternative

Return only the persistence-blocked flag, safe status code and correlation ID in the normal Owner UI, with a separately protected forensic report generated on demand.

### Dependencies/security/data implications

Requires Owner UI/API types and redaction tests. Do not remove forensic evidence or modify quarantine/backup contents.

### Verification

Inject synthetic path and token-bearing filesystem errors. Assert the Owner API returns useful sanitized diagnostics and correlation IDs, while raw messages are not returned or copied to persistent audit/remote logs.

**Approval:** Owner diagnostics DTO changes require review.  
**Exact next action:** define the safe Owner diagnostic schema and map all backup/recovery error sources to it.

## 7. Existing access controls and positive controls

- Owner governance and archived-audit routes require authentication and Owner role.
- Non-Owner `listAuditLogs` is limited to entries where `actor_id` matches the caller; Owner can inspect the full recent audit log.
- Owner backup, import/export, verification and Supabase diagnostic routes require Owner role.
- Failed Owner claim telemetry explicitly states that claim secret and account identifier are not logged.
- Selected provider/error routes use `getSafeErrorMessage`, and Supabase status uses a separate sanitizer; both are incomplete, not absent.
- No actual secrets, live logs, user data or health responses were retrieved.

## 8. Cycle acceptance and preservation

Read-only source and prior-document review. No live endpoint, health probe, audit archive, environment secret, server log, database, Supabase write, backup, permission, canonical root or protected descendant was accessed or changed. No tests run.

RE-185–189 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. The existing API authorization audit's public-health/bootstrap note is extended with exact exposed fields and data flow.

**Next cycle:** Cycle 115 — inspect session-token issuance, cookie/header precedence, token logging, revocation and authentication failure messages; verify secrets never enter URLs, persistent logs or cross-user responses. No live sessions or tokens accessed.
