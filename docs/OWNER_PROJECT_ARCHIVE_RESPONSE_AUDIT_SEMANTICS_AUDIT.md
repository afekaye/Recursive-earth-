# Owner Project Archive Response and Audit Semantics Audit

**Cycle:** 158  
**Scope:** Owner project ZIP route authorization, global response security/cache headers, Content-Disposition, response completion and audit-event ordering.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473; PR #33 Draft head 10257a9be088905968bbc89062aea0d87f4677ce.  
**Method:** read-only route/middleware inspection. No archive request or download was made.

## Executive result

Positive controls confirmed:
- global security middleware sets X-Content-Type-Options: nosniff;
- all /api/ responses receive Cache-Control: no-store, no-cache, must-revalidate, private;
- project ZIP is returned with application/zip, attachment disposition, generated timestamp filename, Content-Length and SHA-256 header;
- project ZIP route checks Owner role.

No missing no-store or nosniff header defect was found.

Two route-specific concerns remain: the custom archive route manually verifies signed tokens and legacy store revocation instead of the dedicated SessionPersistence repository introduced by PR #33; and it records PROJECT_ARCHIVE_DOWNLOADED before attempting to send the response.

## Revalidation — competing session authority / custom archive authorization

- main server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b, lines 1791–1805 and PR #33 server.ts blob 2a1301ed6ade819c557fed90043b894518b0b861, lines 1937–1952 manually call verifySessionToken(), check store.isSessionRevoked(payload.sid), then resolve the user.
- The PR #33 route is wrapped in asyncHandler but does not call sessionPersistence.authorize() for the local HMAC token or the verified Supabase session.
- This is a concrete special-route instance of the already documented competing-authority issue (Cycle 138 / R-005). If a session is revoked in SessionRepository but the legacy store revocation write is absent/failed, this custom route may still accept the signed token and allow an Owner ZIP download. The Supabase fallback similarly does not consult the dedicated session repository.
- This is not assigned a new finding ID or counted as a new issue. The route must be included in R-005 acceptance tests. Do not add another independent authentication implementation; use the same authoritative session validator as all other routes, including the cookie-download flow.

## Finding RE-245 — project archive audit event is recorded before response completion

### Evidence

- main server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b, lines 1858–1875: after building the ZIP, the route calls store.recordAudit() with event_type PROJECT_ARCHIVE_DOWNLOADED and outcome allowed, then sets headers and calls res.status(200).send(archive.buffer).
- PR #33 server.ts blob 2a1301ed6ade819c557fed90043b894518b0b861, lines 2005–2022 retains the same ordering.
- No res.finish/res.close completion or abort tracking is registered in this route.
- If the client disconnects, socket fails or response send does not complete after the audit event is written, the log still says PROJECT_ARCHIVE_DOWNLOADED. The event actually proves only that the ZIP was generated and a response attempt was about to begin.
- The route also ignores recordAudit()'s durable persistence outcome; this is a revalidation of RE-160, not a new persistence finding.

### Root cause

The audit event is emitted at archive-generation time rather than after the HTTP response lifecycle has reached its completion event. The event name/outcome overstate what the server has confirmed.

### Impact

Owner audit history can report a completed download when only archive generation or response initiation occurred. This reduces forensic accuracy when investigating whether a sensitive project export was successfully transmitted. A response finish event still cannot prove the user saved/opened the file; it only confirms the server completed writing the response.

### Preferred remediation

1. Record PROJECT_ARCHIVE_GENERATED after the ZIP is built and hash verified.
2. Register response lifecycle handlers before sending:
   - on finish, record PROJECT_ARCHIVE_RESPONSE_FINISHED with bytesWritten, archive hash, request/correlation ID and outcome completed;
   - on close before finish, record PROJECT_ARCHIVE_RESPONSE_ABORTED with bytesWritten and outcome interrupted;
   - guard with a single terminal-state flag so finish/close cannot create duplicate terminal events.
3. Use accurate event names. Never label the response as “downloaded” or “received” unless the client provides a separate acknowledgement, which itself must not be treated as proof of file storage.
4. Preserve the global no-store/private cache policy and nosniff header.
5. Ensure audit persistence status is surfaced per RE-160; do not claim a durable event if persistence failed.
6. Avoid logging bearer/cookie values or raw query strings; use a correlation ID and sanitized path.

### Alternative

If response lifecycle events cannot be durably persisted, record only PROJECT_ARCHIVE_GENERATED and explicitly state that transfer completion is unknown. Do not create a false downloaded event.

## Verification

- Unit/route tests simulate successful response finish, client disconnect before finish, socket error, send failure and duplicate close/finish events.
- Assert exactly one terminal event, correct bytesWritten and correct outcome.
- Assert generated event exists even if response aborts; no completed event is written on abort.
- Verify the event never claims the user saved or opened the archive.
- Confirm global Cache-Control no-store/private and X-Content-Type-Options nosniff remain present.
- Test the route with a SessionRepository-revoked local token and revoked Supabase session; the custom download route must reject both after it is switched to the authoritative session validator.
- Verify Owner gating and cookie/bearer behavior remain consistent with normal auth middleware.

## Approval and status

**Owner approval required:** archive audit event semantics, route auth refactor to the authoritative session repository, and any event schema/API changes.

**Status:** positive cache/security headers confirmed; custom session validator revalidated under R-005; RE-245 audit ordering issue identified; no archive requested/generated; no source changes; no runtime tests; not independently verified.

**Exact next action:** Owner review of response lifecycle event semantics and authoritative auth integration. After approval, add route tests for finish/abort and session-revocation cases before enabling archive downloads.
