# Request Body Parsing, Size Limits and Pre-Authentication Resource Boundary Audit

**Cycle:** 171  
**Scope:** global JSON parser placement, standard request size ceiling, special encrypted-backup import parser, authorization ordering, rate-limit placement and parser-error behavior.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected Express middleware and backup-import route ordering. No requests were sent, no payload was generated, and no source, auth state, backup, database or production configuration was changed.

## Evidence inspected

- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`, lines 252–375: global `express.json({ limit: '10mb' })` is registered before API security/rate middleware and before route-level authentication.
- Same file, lines 1640–1725: backup import preview is explicitly skipped by the global parser; its route orders `requireAuth`, `requireOwner`, then a route-specific `express.json({ limit: '64mb' })` parser.
- Same file, lines 366–375: global API rate counting occurs after the global parser for ordinary routes.
- Same file, lines 1662–1690: import parser errors are mapped to bounded JSON 400/413 messages after the API security middleware has set no-store headers.
- No centralized Express error middleware was found in the inspected server source for the global standard parser error path.
- The project test script includes authorization/persistence suites but no dedicated request-parser ordering, malformed JSON, 10 MB ceiling, or 64 MB import parser tests were identified in the tracked tree.

## Positive control — large backup import is authenticated before its 64 MB parser

The import preview route skips the global 10 MB parser. Express then reaches the route middleware chain, which executes `requireAuth` and `requireOwner` before invoking the 64 MB JSON parser. This materially reduces unauthenticated exposure to the large import parser. The route-specific parser also returns generic 400/413 JSON errors, and the global API middleware has already set no-store before this route-level parsing occurs. This ordering is a positive control and should be preserved.

## Revalidation of existing findings — not new finding IDs

- **RE-254 / RE-253 overlap:** ordinary requests still pass through the 10 MB JSON parser before API rate counting and before route-level `requireAuth`. This broadens the earlier Owner-claim observation: unauthenticated callers can impose bounded JSON parsing work before being rejected by protected routes. The root cause remains middleware order, so this is a revalidation/scope expansion, not a duplicate issue.
- **RE-262:** standard-parser malformed/oversized JSON errors can occur before the security-header/no-store middleware. The special 64 MB import parser is different: it executes after that middleware and has its own generic error mapping. This distinction is confirmed statically; no runtime response headers were tested.

## Remediation for the revalidated request-admission weakness

**Preferred solution:** split request admission from body parsing. Install early security/cache headers and a lightweight pre-auth request limiter before any body parser. For public authentication routes, use much smaller endpoint-specific body limits and reject unexpected content types. For authenticated routes, authenticate/authorize before parsing large bodies wherever the route contract allows. Keep the 64 MB import parser behind Owner authorization. Retain a separate bounded parser for ordinary JSON APIs, with per-route size ceilings instead of a blanket 10 MB allowance.

**Alternative:** preserve the existing parser but reduce the global body ceiling substantially and add a pre-parser streaming byte limiter at the reverse proxy/server boundary. This is less precise and may still parse unnecessary bodies before route authorization.

**Dependencies/resources:** Owner-approved rate/body-size policy; route inventory and legitimate payload-size measurements; reverse-proxy configuration review; isolated Express tests; no production tuning until approved.

**Security/data implications:** admission controls must not reject legitimate encrypted backup import (which remains Owner-only and separately bounded), corrupt request streams, or change stored data. Do not move secrets or auth tokens into request bodies beyond the current contract. Do not weaken Owner authorization.

**Verification criteria:**
1. Unauthenticated requests to protected routes are rejected before JSON parsing wherever body content is not required for authentication.
2. Pre-parser limiter rejects excessive request rates/bytes before allocation/parsing.
3. Public login/claim requests have tight documented payload ceilings and preserve valid first-run behavior.
4. Import preview continues to authenticate Owner before parsing, accepts only within the approved 64 MB envelope, and returns generic 400/413 errors with no-store/security headers.
5. Malformed and oversized ordinary API JSON returns generic JSON errors with no-store/security headers and no stack traces.
6. Test compressed payload handling and ensure decompressed size remains bounded.
7. Existing auth, persistence, import preview/confirm and backup integrity regression suites pass.
8. Independent review verifies parser middleware ordering and absence of unbounded body reads.

## Cycle acceptance and status

- **Inspected:** global parser, rate limiter, auth middleware, import route and test inventory.
- **Confirmed positive control:** Owner auth/authorization precedes the 64 MB encrypted-import parser.
- **Revalidated:** RE-254/RE-253 pre-auth parsing and rate-limit ordering; RE-262 standard parser error header ordering. No duplicate finding IDs created.
- **Solution designed:** staged pre-parser admission, per-route size limits, preserve Owner-gated large import parser, centralized error response.
- **Approval:** request-admission and body-size behavior changes require Owner approval before implementation.
- **Implementation/tests:** no source changes and no runtime tests; not independently verified.
- **Exact next action:** Cycle 172 — inspect the Owner project-archive cookie lifecycle and direct-download authorization boundaries, including cookie issuance, expiry, logout/revocation, SameSite/Secure behavior and proxy trust. Read-only; do not generate or download an archive.
- **Meaningful cycles completed:** 112
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** this is a distinct request-parsing security audit with a confirmed Owner-before-large-parser control, evidence-based revalidation of two existing issues, and a concrete remediation/verification path. No repeated issue is counted as a new finding.
