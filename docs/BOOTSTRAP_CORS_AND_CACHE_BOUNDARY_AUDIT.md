# Public Bootstrap and Claim Endpoint CORS/Cache Boundary Audit

**Cycle:** 170  
**Scope:** cross-origin read access to bootstrap-status, cross-site claim submission, JSON parser behavior and cache controls.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only middleware/route inspection. No cross-origin request was sent and no browser or CORS configuration was changed.

## Verified result — no CORS allow-origin policy is present in the inspected application

- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b contains no cors() middleware, Access-Control-Allow-Origin header, Access-Control-Allow-Credentials header or app.options CORS handler.
- package.json does not include the cors package.
- No urlencoded parser is installed. The global parser is express.json only.
- GET /api/auth/bootstrap-status returns JSON, but browser JavaScript on another origin cannot read it under the default same-origin policy because the server does not grant CORS access.
- POST /api/auth/claim-owner expects a JSON body. A cross-origin HTML form submits form-urlencoded/multipart/text/plain, which is not parsed by the application; a cross-origin fetch with application/json requires a preflight, and no CORS preflight permission is provided. This prevents ordinary browser-based cross-origin submission of an accepted JSON claim body.
- Global API middleware applies Cache-Control: no-store, no-cache, must-revalidate, private and X-Content-Type-Options: nosniff. This protects bootstrap/auth API responses from ordinary HTTP cache storage.
- Deployment-level proxy/CDN CORS headers were not inspected; repository-level behavior alone cannot prove the deployed edge adds no CORS policy.

## Residual considerations

- RE-256 remains valid: direct unauthenticated clients can call bootstrap-status and receive Owner email/configuration metadata. CORS prevents cross-origin JavaScript reads; it does not make a public API response private from curl or other direct clients.
- No explicit Origin or Sec-Fetch-Site check exists on claim-owner. Current browser protections rely on JSON-only parsing and the absence of CORS. A future parser/CORS change could silently weaken this boundary.
- CORS is not authentication and should not be used as a substitute for server-side Owner authorization, secret validation or request admission.
- No cross-site browser request was executed; this is a static middleware conclusion.

## Recommendation

1. Preserve the default same-origin policy; do not add wildcard CORS to authentication/bootstrap routes.
2. If cross-origin API access is ever required, use an exact Owner-approved origin allowlist, explicit methods/headers, credentials policy and Vary: Origin; never use wildcard origin with credentials.
3. Add explicit Origin/Fetch-Metadata checks to the unauthenticated claim route as defense in depth, while retaining the 32+ character claim secret and Owner-email server-side check.
4. Keep JSON-only parsing for claim-owner; do not add global urlencoded parsing.
5. Keep no-store/private and nosniff headers on all auth/bootstrap responses.
6. Minimize the public bootstrap response under RE-256; CORS is not a remedy for the direct metadata disclosure.

## Verification

- Unit-test that no Access-Control-Allow-Origin/credentials headers are emitted for untrusted origins.
- Browser tests verify cross-origin fetch to bootstrap-status is unreadable and JSON claim fetch fails preflight; form-urlencoded/text/plain requests do not reach claimOwnerPassword().
- Verify same-origin frontend bootstrap flow remains functional.
- Verify Cache-Control no-store/private and X-Content-Type-Options nosniff on 200, 400 and 500 auth/bootstrap responses.
- Inspect deployed proxy/CDN response headers separately before claiming edge CORS behavior.

## Approval and status

**Owner approval required:** any future CORS allowlist, Origin/Fetch-Metadata policy and parser changes.

**Status:** repository-level same-origin/CORS boundary confirmed statically; positive cache controls confirmed; RE-256 direct endpoint disclosure remains; deployment proxy behavior unverified; no cross-origin request or configuration change; no runtime tests; not independently verified.

**Exact next action:** Owner review of maintaining same-origin-only authentication/bootstrap endpoints. Before any CORS change, add automated browser tests and inspect the actual deployed edge headers in an approved environment.

## Acceptance update

This focused CORS/cache boundary review is now accepted as the distinct Cycle 170 deliverable following the canonical Cycle 169 archive/export audit. It does not duplicate the Cycle 168 bootstrap metadata disclosure finding: it verifies that repository-level same-origin policy and no-store headers prevent ordinary browser cross-origin reads/submissions, while RE-256 remains a direct unauthenticated API metadata disclosure. No cross-origin request was sent and no code/configuration was changed.
