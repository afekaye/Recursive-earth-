# Authentication Failure Logging, Error Disclosure and Sensitive-Field Redaction Audit

**Cycle:** 176  
**Scope:** local/Supabase login and Owner-claim error messages, failure audit events, untrusted identifier retention, password/claim-secret redaction and generic provider-error handling.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected local authentication logic, login/claim HTTP routes, audit persistence and Supabase audit-sync call, and the shared safe-error helper. No credentials were submitted; no logs containing personal data were queried; no production or Supabase request was made.

## Positive controls confirmed

- Inspected authentication audit detail strings do not include the supplied password or Owner claim secret.
- Claim-failure route incident text explicitly omits the claim secret and account identifier.
- Supabase token verification catches errors and returns a generic null result; Supabase login errors are not directly serialized to the client.
- Failed local authentication records use bounded fixed event names/details, except the unknown-account branch's `actor_email` field described below.
- Audit-log listing is Owner-only for the complete log; non-Owners see only entries attributed to their own actor ID.

## Finding RE-270 — login responses disclose account state and role-specific credential setup

**Root cause:** `authenticateUser()` returns different client-facing errors for unknown accounts, suspended accounts, Owner accounts with no password hash, invalid Owner credentials, and Love/Steward accounts without a provisioned password. The login route returns `result.error` when local and configured Supabase login both fail.

**Impact/evidence:** an unauthenticated caller can distinguish at least some known/suspended accounts and infer whether Owner credentials have been claimed/configured. The public bootstrap endpoint separately returns Owner email/configuration metadata (existing RE-258). These signals assist account enumeration and targeted attacks. No login attempt was made; the differences are confirmed statically.

**Preferred solution:** return one generic external authentication failure for unknown, suspended, wrong-password and not-yet-provisioned account cases. Keep actionable reason codes in Owner-only audit records. Apply the same generic policy to Owner login and Supabase fallback without weakening the actual denial behavior. The UI can show recovery guidance only after an authenticated or otherwise safely verified flow.

**Alternative:** return a generic error plus a non-enumerating support/correlation ID; provide Owner-only diagnostics for the specific failure category.

**Dependencies/resources:** Owner-approved authentication UX contract; AuthGate consumer review; tests for unknown, active, suspended, Owner-unclaimed and Supabase fallback cases.

**Security/data implications:** preserve suspended-account denial and Owner bootstrap protection. Do not hide security incidents from the Owner; only reduce unauthenticated detail. No account or credential state changed.

**Verification criteria:** external response body/status/timing do not distinguish unknown vs suspended vs wrong-password vs unprovisioned accounts beyond unavoidable policy; Owner-only audit retains a bounded reason code; Supabase fallback failures remain generic; first-run claim and valid login UX still work; no secret values appear in response or logs.

**Approval/status:** auth response contract change requires Owner approval after UI review. Inspected; enumeration signals confirmed statically; solution and alternative designed; no source changes or runtime tests; not independently verified.

## Finding RE-271 — unbounded untrusted login identifier is persisted into durable audit state

**Root cause:** when `authenticateUser()` receives an email that does not match a local user, it normalizes the entire supplied string and writes it directly to `actor_email` in an audit event. `recordAudit()` stores the entry, invokes audit retention/archival, calls `persistToDisk()`, and asynchronously calls `syncAuditLogToSupabase(full)`. No byte-length bound or pseudonymization is applied at this call site. The global JSON parser permits a request body up to 10 MB before route authentication.

**Impact/evidence:** an unauthenticated caller can cause arbitrary, potentially multi-megabyte input to be persisted as an audit actor email and potentially synchronized to Supabase. Repeated requests can inflate the local state file and audit archive, consume disk/backup capacity, and retain arbitrary unverified personal information. The route also records a separate security incident. This is a confirmed static untrusted-data-to-durable-storage path; no large payload was sent and no state was changed.

**Preferred solution:** validate and bound email input before lookup and audit persistence (strictly small UTF-8 byte ceiling consistent with the supported email contract). For unknown or malformed identifiers, never persist the raw string; store a fixed actor label and, only if correlation is required, a keyed HMAC digest with a separately governed key. Add per-route pre-parser admission limits and audit-write quotas. Preserve useful Owner security telemetry without retaining attacker-controlled raw input.

**Alternative:** store a short masked identifier only after validation and apply strict event-size limits at the central `recordAudit()` boundary. This is less privacy-preserving than keyed pseudonymization and must not retain arbitrary unverified strings.

**Dependencies/resources:** Owner-approved audit privacy policy; bounded email validator; audit schema compatibility; HMAC key lifecycle if pseudonymous correlation is selected; pre-parser limiter from RE-254/RE-171; storage quota/alerting.

**Security/data implications:** prevent attacker-controlled data from growing persistent state or being forwarded to Supabase. Do not delete existing audit records or backups as remediation. Any future compaction must preserve evidence and require Owner approval. No existing audit log, database or backup was read or changed.

**Verification criteria:** synthetic unknown identifiers above the byte ceiling are rejected before audit write; invalid/unknown identifiers never appear raw in `actor_email`, details or Supabase sync payload; audit entries remain bounded; rate/quota tests limit durable writes; legitimate valid account lookup and Owner-visible security telemetry remain available; restart and audit-archive tests confirm integrity; no old records are deleted.

**Approval/status:** audit schema/privacy and request-admission changes require Owner approval. Inspected; unbounded persistence path confirmed statically; preferred/alternative solutions designed; no payload, source, state or database changes; no runtime tests; not independently verified.

## Revalidation — existing findings, not new IDs

- **RE-258:** claim error responses can include the configured Owner email and public bootstrap status exposes Owner email/configuration booleans. This remains open; no duplicate ID.
- **Existing error-redaction finding / Cycle 131:** `getSafeErrorMessage()` redacts only a small set of token-like prefixes and otherwise returns the original `Error.message`. The prior remedy remains a generic bounded client response with correlation ID and access-controlled redacted diagnostics. Not recounted.
- **RE-253:** no password maximum and synchronous scrypt remain open; no credential was submitted.
- **Positive control:** auth event details inspected here omit password and claim-secret values; this does not establish that every provider exception or unrelated route is secret-safe.

## Remediation register and cycle acceptance

- RE-270: inspected; unauthenticated account-state disclosure confirmed statically; generic outward error solution designed; Owner approval required.
- RE-271: inspected; unbounded attacker-controlled identifier persistence confirmed statically; bounded validation and pseudonymization solution designed; Owner approval required.
- RE-258 and the existing error-redaction finding revalidated without duplicate counting.
- No credentials/log PII were read, no auth request or large payload was sent, and no source, state, backup, Supabase or production change occurred.
- **Exact next action:** Cycle 177 — audit security-incident and audit-log retention/archival behavior under repeated unauthenticated failures, including overflow failure handling and bounded storage guarantees. Read-only; do not generate incidents or alter audit archives.
- **Meaningful cycles completed:** 117
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** two distinct authentication privacy/resource findings have root causes, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Existing redaction/bootstrap findings are revalidated, not recounted.
