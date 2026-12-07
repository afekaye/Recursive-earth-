# Owner-Facing Error Response Redaction and Safe Error Envelope Audit

**Cycle:** 151  
**Scope:** server-side error sanitizer and user-facing provider/filesystem error responses.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only inspection of server/security.ts, server.ts and existing test inventory. No provider call, filesystem failure, credential or production error was triggered.

## Finding RE-238 — getSafeErrorMessage uses a narrow token regex and returns other raw error messages

### Evidence

- server/security.ts blob 56a6032d9ed2dad5121737139d649e19261c70ae, lines 136–142: getSafeErrorMessage() returns err.message after replacing only patterns beginning with AIza, sk- or eyJ. It does not apply a structured allowlist, length bound, path/query redaction or generic error code mapping.
- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b:
  - line 1237: quantum problem-advisor provider errors are returned as HTTP 502 using getSafeErrorMessage(err).
  - line 1414: reverse-engineering analysis errors are returned as HTTP 502 using the same helper.
  - line 1878: project-archive errors are returned using the helper.
  - line 1946: AFEKAYE investigation errors are returned using the helper.
  - line 2364: WILL guidance errors are returned using the helper.
- The sanitizer does not explicitly redact opaque Bearer tokens, Supabase sb_secret_/sb_publishable_ keys, AWS-style credentials, password/passphrase assignments, cookies, URL query values, absolute filesystem paths, internal hostnames or arbitrary provider response fragments.
- The helper returns the full unbounded err.message. No test was found in the inspected main test files that asserts these patterns are removed from API responses.

### Root cause

The error sanitizer is a small regex-based filter intended for a limited set of known key prefixes. Routes use it as if it were a complete safe-client-error boundary, even though SDK and filesystem error messages are uncontrolled strings and may include different credential formats, URLs, paths or provider diagnostics.

### Impact

An external provider, filesystem or application error could include an unrecognized secret format, sensitive URL parameter, internal path or operational detail. The route may return that string to any authenticated user allowed to call the endpoint. No actual credential disclosure was demonstrated. The risk is conditional on an error message containing sensitive material.

### Preferred remediation

1. Replace raw exception messages in client responses with a stable error envelope:
   - safe public code (e.g. PROVIDER_UNAVAILABLE, BACKUP_OPERATION_FAILED);
   - correlation/request ID;
   - short generic user-facing message;
   - retryable boolean;
   - optional bounded safe metadata (provider name/status code).
2. Keep detailed diagnostics in a separate restricted server log with centralized redaction and access controls; do not return them to clients.
3. Convert known errors to typed error classes and allowlisted fields. Never serialize arbitrary provider response bodies, stack traces, request headers, cookies, URLs with query values, or filesystem absolute paths.
4. Apply a central redaction layer before any diagnostic log, audit event, Supabase projection or Owner UI. Do not rely on output-only filtering after secrets have already been persisted.
5. Use pattern detection only as defense in depth: Bearer/JWT, Supabase legacy/new key formats, AI provider keys, AWS/GitHub/Slack tokens, password/passphrase assignments, cookie/session fields and URL query parameters. Bound message length and reject control characters.
6. Update all five identified routes to return the same safe error envelope. Ensure Owner-only routes receive no broader raw error disclosure by default; Owner authority does not make secret values safe to echo.
7. Add a separate restricted diagnostic retrieval workflow only if explicitly approved; it must not be a generic endpoint that returns raw errors to the browser.

### Alternative

If typed errors cannot be introduced immediately, return a generic constant error string and correlation ID from all catch blocks. Preserve diagnostic details only in restricted server logs after sanitization. This is safer than expanding the regex indefinitely.

## Verification

- Unit-test the sanitizer/envelope with synthetic errors containing AIza, sk-, eyJ, opaque Bearer values, sb_secret_, sb_publishable_, AWS-style keys, GitHub/Slack tokens, password/passphrase, cookies, query-string tokens, URL credentials, absolute paths, multiline/Unicode and very long messages.
- Route-level tests for quantum advisor, reverse engineering, project archive, AFEKAYE and WILL prove responses contain only safe codes/messages/correlation IDs.
- Assert sentinel values never appear in HTTP responses, console output, audit details, Supabase sync payloads, archive chunks or exported artifacts.
- Ensure normal errors still provide enough safe information to guide retry/support.
- Confirm authentication/Owner gating and HTTP status codes remain unchanged.
- Test unknown thrown values, non-Error objects, nested provider errors and errors with getters that throw; sanitizer must not itself throw or leak raw values.

## Cross-reference

- RE-237 covers unredacted free-form audit details before persistence and sync.
- RE-238 covers raw exception messages returned directly to clients. Both require the same central safe-diagnostic policy but have different egress/ingress boundaries.
- RE-160 covers persistence false-success and is not recounted.

## Approval and status

**Owner approval required:** diagnostic logging policy, error envelope/API contract changes, restricted diagnostic access and provider error retention.

**Status:** inspected; weak redaction confirmed in code; potential disclosure path documented; no actual credential leak demonstrated; preferred and alternative remediation designed; no code changes or provider calls; no runtime tests executed; not independently verified.

**Exact next action:** Owner review of safe error envelope and central redaction contract. After approval, add sanitizer unit tests and route-level sentinel tests before replacing the five catch responses.
