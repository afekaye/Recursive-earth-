# Recursive Earth — Middleware Ordering, API Rate Limits and Path-Confinement Audit

**Cycle:** 104  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only middleware/source review. No server config, routes or deployment changed.

## 1. Current middleware order

Current-main server.ts:
1. Express app disables x-powered-by and configures trust proxy.
2. Global JSON parser runs first (10 MiB), except backup import preview.
3. Security headers, path confinement and API rate ceiling (240/IP) run second.
4. Routes run afterward.
5. Unmatched /api/* route logs enumeration and returns 404/429.
6. Vite middleware is mounted whenever NODE_ENV !== 'production'; otherwise dist static files are served.

Backup import preview bypasses the global 10 MiB parser, then the route applies requireAuth + requireOwner before its dedicated 64 MiB parser. This ordering protects the large import parser with authentication and the global API rate middleware.

## 2. RE-146 — Standard JSON parsing occurs before security headers and API rate limiting

### Root cause and evidence
The global standardJsonParser is mounted at server.ts lines ~261–270. The global security-header/path-confinement/API-rate middleware begins at ~272. A malformed or oversized ordinary JSON request can fail in the parser before reaching the later middleware. No custom app-level error handler was found in the inspected server.ts.

### Impact
- Parser errors may not receive nosniff/referrer/permissions/cache-control headers.
- The 240/IP API rate ceiling runs after body parsing, so repeated large (up to 10 MiB) requests consume parsing resources before the rate limiter.
- Parser failures may use Express default error formatting instead of a consistent JSON response.

### Solution
Move basic security headers and early IP rate limiting ahead of body parsing. Apply a streaming/request-byte cap before JSON parse. Keep the backup import preview special case but ensure its early rate gate runs before authentication/body parsing, then require Owner before the 64 MiB parser. Add a centralized JSON parser error handler that returns generic structured errors and never leaks stack traces.

### Alternative
Use a trusted edge/WAF request-size and rate limiter before the Express origin, with in-app limits as defense in depth.

### Dependencies/security/data
Proxy topology RE-145, body-size budgets, rate-limit store, parser error taxonomy and observability.

### Verification
Send malformed JSON, >10 MiB ordinary JSON and repeated large requests. Confirm early 413/429, consistent security headers, no stack trace, bounded memory and no route execution. Confirm authorized backup preview still supports its intended 64 MiB encrypted envelope.

**Approval:** middleware ordering/config changes require Owner review.  
**Exact next action:** draft a middleware ordering patch and failure-injection test plan; do not modify main.

## 3. RE-147 — Public server binds 0.0.0.0 while any non-production NODE_ENV mounts Vite dev middleware

### Root cause and evidence
startServer() mounts Vite middleware whenever NODE_ENV !== 'production', then app.listen binds 0.0.0.0. No startup guard prevents a publicly reachable deployment with unset/misconfigured NODE_ENV from serving the Vite development middleware/HMR and source modules.

### Impact
If deployment environment is accidentally non-production, development tooling and source modules may be exposed on a network-facing listener. This is configuration-dependent; no live deployment environment was inspected.

### Solution
Require an explicit deployment mode. In public/server deployment, fail startup unless NODE_ENV === 'production'. Permit Vite middleware only in local development with an explicit opt-in and loopback binding, or a separate dev-only entry point. Add readiness assertion that production build assets exist before listening.

### Alternative
Keep development server separate from production Express server and never mount Vite in the production process.

### Dependencies/security/data
Deployment configuration, build pipeline, health/readiness checks and local developer workflow.

### Verification
Test NODE_ENV unset/development with public bind (must refuse), explicit local dev (loopback only), production build (static dist only), missing dist and production start. Verify no Vite HMR/source endpoint is reachable in production.

**Approval:** deployment/runtime changes require Owner review.  
**Exact next action:** define allowed development vs production startup modes.

## 4. RE-148 — Path-confinement logic lacks a committed canonicalization regression matrix

### Root cause and evidence
The middleware lowercases req.path, decodes it once with decodeURIComponent, checks traversal/backslashes and blocks sensitive source/config paths. It allows exact backup/archive routes through explicit allowlists. No dedicated path-confinement test file was found in the inspected main tree for double encoding, mixed case, encoded separators, malformed percent sequences, null bytes and route-allowlist interactions.

### Impact
Without regression tests, future routing/static changes may create a bypass or accidentally block legitimate Owner backup routes. This is a verification gap, not proof of an existing traversal bypass.

### Solution
Create a table-driven path test suite for raw/encoded/double-encoded traversal, slash/backslash variants, mixed case, Unicode normalization, malformed encodings, sensitive extensions, backup/archive allowlist paths and API 404 behavior. Ensure path confinement runs before Vite/static fallback.

### Alternative
Use a single canonical path-normalization library and deny-by-default route allowlist for sensitive path families.

### Dependencies/security/data
Express/Vite/static middleware versions, Windows/Linux path semantics and proxy decoding behavior.

### Verification
Run tests against the actual Express stack and static middleware in production and development modes; assert forbidden paths return 403 and are never served; legitimate backup/archive routes still reach Owner authorization.

**Approval:** source test additions are safe in an isolated branch; any runtime/path behavior change requires Owner review.  
**Exact next action:** create isolated path-confinement test matrix.

## 5. Positive controls

- Backup import preview skips the global parser and requires authentication + Owner before its dedicated 64 MiB parser.
- Sensitive server, Supabase, .env, backup, state and key files are blocked by path-confinement checks.
- Unmatched API routes are handled before SPA fallback and logged as enumeration.
- Production static serving uses dist; Vite middleware is intended for development.
- API responses receive no-store after the global middleware.

## 6. Cycle acceptance and preservation

Read-only source inspection only. No route, parser, middleware, proxy, environment, deployment, database, permission, backup, secret, canonical root or protected descendant changed. No runtime HTTP tests executed.

RE-146–RE-148 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action.

**Next cycle:** Cycle 105 — inspect current tests and workflows for persistence, authentication, route authorization and backup coverage; map each high-priority finding to an existing or missing regression test and identify any unverified CI claims.
