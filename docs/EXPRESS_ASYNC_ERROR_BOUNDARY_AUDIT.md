# Express Error Propagation and Unhandled Async Route Audit

**Cycle:** 152  
**Scope:** Express 4 async route failures, JSON parser errors, final error handling and direct backup error responses.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only route/middleware inspection. No malformed request, provider failure, filesystem failure or production error was triggered.

## Finding RE-239 — Express 4 async rejections and parser errors lack a central safe error boundary

### Evidence

- package.json blob 29de41aeaaea5486b4556ac03e3149f699bc618f uses express 4.21.2.
- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b, lines 250–270, installs express.json parsers before routes. Parser errors are passed to Express error handling.
- No custom four-argument Express error middleware (err, req, res, next) was found in server.ts. The final middleware sequence ends with unmatched API handling and Vite/static serving; it does not install a centralized JSON error handler.
- The main branch contains nine async route handlers. Several have awaited operations outside a local try/catch:
  - POST /api/auth/login (lines 464–508): Supabase signInWithPassword() and syncProfileToSupabase().
  - GET /api/owner/supabase-status (lines 1563–1565): getSupabaseStatus().
  - POST /api/owner/supabase-sync (lines 1568–1583): hydrateAndSyncSupabase().
  - POST /api/owner/supabase-verify (lines 1586–1605): Promise.all() of verification/status calls.
  - GET /api/owner/project-archive (lines 1771–1806): verifySupabaseAccessToken() is awaited before the local try/catch around archive generation.
- There is no asyncHandler wrapper imported or used in main server.ts. In Express 4, rejected promises from async route handlers are not automatically forwarded to Express error middleware unless the handler catches them or explicitly forwards them.
- server.ts line 3081 binds the server to 0.0.0.0. When NODE_ENV is not production, Vite middleware is enabled (lines 3050–3055). Express's default development error handler can include stack traces in responses. No custom handler prevents this.
- Body-parser malformed JSON and payload-too-large errors also have no explicit safe JSON error mapping.

### Root cause

The application uses Express 4 but relies on local try/catch in some async routes and has no shared async wrapper/final error middleware. This leaves unhandled promise rejections outside Express's normal response path and delegates parser/unhandled errors to Express's default handler, whose response shape and detail exposure depend on NODE_ENV.

### Impact

A network/provider/database error in an unwrapped async route can become an unhandled rejection and may terminate the Node process under the runtime's unhandled-rejection policy, reducing availability. Parser or forwarded errors may produce inconsistent HTML responses; in non-production mode, default error responses can include stack traces and internal paths. The 0.0.0.0 bind makes development-mode exposure dependent on the host network environment. No such crash or stack disclosure was triggered in this audit.

## Additional direct error-return paths — RE-238 revalidation

The route scan also found Owner backup endpoints returning store-provided errors directly:
- POST /api/owner/backups/create returns out.error.
- GET /api/owner/backups/:id/verify returns out.error and report.errors.
- POST /api/owner/backups/export returns out.error.
- POST /api/owner/backups/import/preview returns out.error and verification details.
- POST /api/owner/backups/import/:id/confirm returns out.error.

In server/store.ts, backup creation/export/import/restore catch paths derive msg from Error.message and return it as out.error. These Owner-only paths are additional examples of the RE-238 error-egress weakness, not a new finding ID. The remediation is the same safe error envelope and restricted diagnostic channel.

## Preferred remediation

1. Add a central async route wrapper for every async handler (or upgrade to Express 5 only after compatibility and regression review). The wrapper must catch rejected promises and call next(error).
2. Add a final four-argument error middleware after routes/static middleware:
   - map known parser errors to safe 400/413 JSON codes;
   - map known typed application errors to allowlisted public codes/status;
   - map unknown errors to generic INTERNAL_ERROR with correlation ID;
   - never return stack, raw error.message, request body, query values or filesystem path.
3. Log detailed diagnostics only through the approved restricted redaction pipeline (RE-237/RE-238); ensure logging failure does not crash the handler or falsely claim a durable audit event.
4. Convert unwrapped async routes to the shared wrapper and remove any reliance on Node process-level unhandledRejection handlers as request recovery.
5. Keep the existing API status semantics where safe; do not leak whether protected resources exist through parser/error detail.
6. Add direct backup error routes to the same envelope; keep verification details bounded and sanitized for Owner.
7. Preserve current authentication and Owner gates; error handling must not call next() after a response is sent or accidentally bypass authorization.
8. In development, stack traces may be written to local developer console only after redaction; never send them to remote clients. Consider a separately approved localhost-only default for dev binding, but do not change current network binding without Owner approval.

### Alternative

If a common wrapper cannot be applied in one change, wrap the five unprotected async routes individually and install a final generic error middleware immediately. For parser errors, return a fixed generic JSON response. This is a temporary containment; the complete route inventory still needs automated enforcement.

## Verification

- Unit-test wrapper with resolved, rejected, synchronous throw and non-Error rejection.
- Route tests inject rejected promises into each currently unwrapped route and assert the server remains alive, returns one safe JSON envelope and logs no raw details.
- Send malformed JSON, oversized JSON, unsupported content type and aborted body; assert safe 400/413 responses with no stack/body disclosure.
- Run tests under NODE_ENV=development and production; assert no stack/path in HTTP responses.
- Test response-already-sent and streaming cases.
- Confirm no unhandledRejection or uncaughtException event occurs in the test process.
- Test all five Owner backup direct-error paths with sentinel path/secret errors and assert sanitized output.
- Ensure server starts and existing auth/Owner access tests remain unchanged.

## Approval and status

**Owner approval required:** Express error contract, async wrapper or framework upgrade, development binding changes, diagnostic logging policy and API response changes.

**Status:** missing error boundary and unwrapped async route paths confirmed by static inspection; no runtime crash/disclosure demonstrated; solution and alternative designed; no source changes; no malformed requests or provider errors triggered; not runtime-tested; not independently verified.

**Exact next action:** Owner review of the shared error boundary. After approval, implement the async wrapper and final error middleware in an isolated branch, then run the parser/async rejection matrix and all route authorization tests.

## Cycle 153 revalidation — existing PR #33 async wrapper is a partial solution

A review of the open PR #33 implementation found an existing candidate that should be reused rather than duplicated:

- PR #33 head 10257a9be088905968bbc89062aea0d87f4677ce adds server/asyncHandler.ts (blob 7e509d3f0fba0daff3849b44d9673fedd9ff1675). It forwards synchronous throws and rejected promises to Express next(error).
- PR #33 server.ts blob 2a1301ed6ade819c557fed90043b894518b0b861 imports the wrapper and applies it to requireAuth plus all nine async route handlers identified in Cycle 152.
- tests/expressAsyncHandler.test.ts blob 5d4d8474865248997c592a4366780342e6c951db contains two unit tests: rejected promise forwarding and synchronous throw forwarding.
- PR #33 package.json blob bbc15374d6e14306a6e20c951d8dea5f95c95f9b includes that test in npm test.
- GitHub Actions on the source/test head 0004c4b71c6f7902df9d005b6d423b2e5a8dbf14 passed the main verification workflow (run 549), hardening regression (run 982), disposable PostgreSQL identity/session integration (run 81) and GoTrue Auth integration (run 55).
- PR #33 server.ts still has no final four-argument error middleware. Its async wrapper forwards errors to next(), but without a custom final handler Express's default error handler remains responsible for client responses. Parser errors also remain unhandled by a safe JSON error envelope.

**Conclusion:** the async wrapper portion of RE-239 already has an implementation candidate in the unmerged PR #33 and should not be reimplemented independently. The remaining gap is a final safe error middleware, parser error mapping, safe correlation/error envelope, and route-level tests proving no stack/path/secret is returned. This is a revalidation/refinement of RE-239, not a new finding or meaningful cycle. The PR remains Draft/unmerged; main still lacks the wrapper.
