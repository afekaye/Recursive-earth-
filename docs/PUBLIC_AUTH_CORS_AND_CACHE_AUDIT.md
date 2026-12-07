# Public Authentication Endpoint CORS and Cache-Control Audit

**Cycle:** 170  
**Scope:** cross-origin browser access to public bootstrap/auth endpoints, cache controls, request origin handling and malformed JSON responses.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected Express middleware ordering, public health/bootstrap routes, auth route body handling, frontend API client and AuthGate bootstrap consumer. No live cross-origin request, authentication attempt, claim attempt, production request, or configuration change was performed.

## Evidence inspected

- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`, lines 252–375: Express JSON parser is registered before the security-header/API cache middleware. The API middleware sets `Cache-Control: no-store, no-cache, must-revalidate, private` for `/api/*`.
- Same file, lines 381–425: public `/api/health` and `/api/auth/bootstrap-status` routes are registered after the API middleware.
- Full tracked `server.ts` contains no CORS middleware, `Access-Control-Allow-Origin`, `Access-Control-Allow-Credentials`, request-Origin validation or explicit OPTIONS handler.
- Same file, lines 425–470: Owner claim and login accept JSON request fields; the configured body parser is `express.json`, not a URL-encoded or multipart parser.
- `api.ts`, blob `9af1c2914ab0182128e90ed08d8208b9acaed2b2`: first-party client sends `Content-Type: application/json` and `X-Requested-With: RecursiveEarthClient`; auth token is attached only as a Bearer Authorization header held in memory.
- `AuthGate.tsx`, blob `aae87bebc8ba23ede82d76da95c95099b4e43229`, lines 7–42 and 69–80: first-run UI reads bootstrap status and submits login/claim through the same-origin API client.
- Owner project archive uses a scoped HttpOnly, SameSite=Lax cookie for a GET-only download route; no cookie-authenticated state-changing API route was identified in the inspected route path.

## Positive controls and conclusion

1. No permissive CORS policy is configured. There is no `Access-Control-Allow-Origin` or credential-sharing header. A browser cross-origin script therefore cannot read API responses under the standard same-origin policy. A JSON `fetch` preflight is not granted by an OPTIONS/CORS handler.
2. The first-party API client uses Bearer authorization, not ambient cookies, for ordinary authenticated API operations. The token is held in memory and is not automatically attached to an unrelated origin.
3. The API middleware applies `Cache-Control: no-store, no-cache, must-revalidate, private` to normal API requests, including health/bootstrap/auth responses that reach that middleware.
4. The claim/login endpoints use JSON request bodies. The inspected parser does not parse form-encoded or multipart bodies, reducing the usefulness of a cross-site HTML form submission.
5. These are source-level controls only. No browser/network runtime test was run, so browser behavior and all proxy/CDN cache layers are not independently verified.
6. The public bootstrap metadata disclosure identified as RE-258 remains a separate issue: lack of CORS does not make a public endpoint private, because non-browser clients can still request it directly.

## Finding RE-262 — malformed JSON can fail before API no-store and common security headers are installed

**Root cause:** `express.json()` is registered before the middleware that sets security headers and API `Cache-Control`. When the JSON parser rejects malformed JSON or an oversized body, it calls the error path before the later middleware runs; the inspected code does not provide a preceding error-normalization middleware that sets no-store headers for these parser failures.

**Impact/evidence:** ordinary API responses receive no-store, but parser-generated error responses may not. This weakens consistent cache and security-header policy on malformed/oversized requests. No sensitive response body or actual cache persistence was observed; this is a middleware-ordering defect confirmed statically, not evidence that a cache stored private data.

**Preferred solution:** install a minimal first middleware before body parsing that sets the baseline security headers and, for `/api/*`, the no-store cache policy. Retain the existing path-confinement/rate-limit checks after parsing only where they need a parsed request body. Add a centralized JSON-parser error handler that emits bounded generic JSON errors and preserves the already-set headers.

**Alternative:** keep middleware order but add a dedicated parser-error handler that explicitly sets the same security/cache headers on every parser error. This is easier to scope but risks inconsistent future error paths.

**Dependencies/resources:** isolated Express middleware test harness; explicit handling for 400 malformed JSON and 413 body-too-large; preserve special backup import size policy.

**Security/data implications:** header-only ordering change should not mutate application data, auth state, backups or Owner permissions. Avoid exposing parser internals/stack traces in client responses.

**Verification criteria:** malformed JSON and oversized JSON requests to public and authenticated API routes return generic errors with `Cache-Control: no-store` and baseline security headers; valid API responses retain current behavior; import preview still respects its separate 64 MB envelope; no parser error leaks stack traces; full auth and persistence regression suite passes.

**Approval/status:** middleware behavior change requires Owner review before source implementation. Inspected; root cause confirmed statically; solution and alternative designed; no runtime request/test or source change; not independently verified.

## Finding RE-263 — no explicit server-side Origin policy for state-changing public authentication routes

**Root cause:** no request-Origin validation or explicit CORS/OPTIONS policy is present in `server.ts`. Browser cross-origin JSON fetches are not granted CORS, and the JSON-only parser blocks ordinary form-encoded bodies, but these are browser-side/protocol constraints rather than an explicit server-side request-origin policy.

**Impact/evidence:** no current cross-origin browser exploit was established. Ordinary authenticated API routes rely on Bearer tokens, which are not ambient cookies. Owner claim/login are public by design and JSON-only. The absence of an explicit Origin/Fetch-Metadata policy leaves a defense-in-depth gap if a future parser, proxy, endpoint or credential transport changes. It also makes the intended same-origin-only policy implicit rather than testable.

**Preferred solution:** document the API as same-origin-only and add server-side Origin/Fetch-Metadata checks to state-changing browser-facing auth routes, with a carefully scoped exception for non-browser clients that do not send Origin. Do not add wildcard CORS. If external clients are ever required, add a separate Owner-approved explicit origin allowlist, credential policy and OPTIONS handling.

**Alternative:** keep the current no-CORS model but enforce JSON content type, reject form content types on auth routes, and add regression tests proving cross-origin preflight is not accepted and no cookie-authenticated state-changing route is introduced.

**Dependencies/resources:** inventory of supported deployment origins/reverse proxies; client and deployment compatibility review; isolated request tests.

**Security/data implications:** do not break Owner bootstrap or existing same-origin UI. Do not add CORS access for untrusted origins or move bearer tokens into cookies. No live cross-origin test was performed.

**Verification criteria:** test same-origin first-run/login success; reject disallowed Origin on state-changing browser requests; reject unsupported form content types; confirm unauthenticated non-browser bootstrap operations retain the documented behavior; cross-origin JSON preflight receives no allow-origin response unless explicitly approved; authenticated routes remain Bearer-only; archive download remains read-only and Owner-gated.

**Approval/status:** any request-origin enforcement or API access policy change requires Owner approval after deployment-origin review. Inspected; no current bypass proven; defense-in-depth solution designed; no source change or runtime test; not independently verified.

## Remediation register and cycle acceptance

- RE-262: inspected; middleware-order defect confirmed statically; solution designed; Owner review required before source change.
- RE-263: inspected; no current cross-origin bypass established; explicit origin policy remains a defense-in-depth proposal requiring Owner approval.
- RE-258 remains open and is not counted again: public bootstrap status still exposes Owner email/configuration booleans to direct clients, even though browser cross-origin reads are blocked by the current no-CORS behavior.
- Normal API cache headers are present in source; malformed parser error paths remain the exception requiring runtime verification.
- No live CORS, cache, login, claim, or archive request; no production, database, backup or source change.
- **Exact next action:** Cycle 171 — audit request-body parsing, payload size limits, parser error handling and rate-limit ordering (including the special backup-import route); read-only source inspection and isolated test design only.
- **Meaningful cycles completed:** 111
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** one middleware-ordering defect and one explicit-origin-policy gap have documented root causes, evidence, preferred/alternative solutions, dependencies, security implications, approval status and measurable verification criteria. Positive controls and unverified runtime boundaries are distinguished.
