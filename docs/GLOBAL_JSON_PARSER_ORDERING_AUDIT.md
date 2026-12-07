# Global JSON Parser Ordering and Unauthenticated Request-Cost Audit

**Cycle:** 164 (meaningful cycle; accepted meaningful tally advances from 104 to 105)  
**Scope:** global JSON request parsing, per-IP API rate-limit ordering, authentication middleware and large Owner backup import exception.  
**Baseline:** branch `docs/recursive-earth-500-cycle-ledger-2026-12-06`, last ledger correction `a6509a4ba022b45dc41b7b754b0944885f6f94cc`.  
**Method:** read-only source inspection. No HTTP request, live load test, authentication attempt or server process was run.

## Evidence and positive controls

- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`, lines 261–272: `standardJsonParser = express.json({ limit: '10mb' })` is installed globally before route registration. All requests except the Owner backup import preview path pass through it.
- The backup import preview route is deliberately excluded from the global parser and later uses a separate 64 MB parser after `requireAuth` and `requireOwner` middleware. This is a positive control: the larger import body is parsed only after Owner authorization.
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`, lines 366 onward: the API rate ceiling is applied in the later security-header middleware, after the global JSON parser. It counts by client IP with a ceiling of 240 requests per rolling minute when anomaly rate limiting is enabled.
- `server/ipProtection.ts`, blob previously inspected at branch checkpoint: the API request-rate method counts timestamps in a 60-second window and returns allowed only while count is at or below the configured limit.
- Authentication middleware is route-level and executes after global middleware, so unauthenticated JSON requests are parsed before `requireAuth` rejects them.

## Finding RE-251 — JSON parsing occurs before API rate limiting and authentication

**Root cause:** the global `express.json({ limit: '10mb' })` middleware is registered before the API rate-limit middleware and all route-level authentication. Therefore an unauthenticated caller can make the server receive and parse a JSON body up to the configured 10 MB parser limit before the per-IP 240/minute API ceiling or route authentication is evaluated.

**Impact:** an attacker can consume CPU and memory through repeated bounded-but-large JSON parsing before the rate limiter rejects excess requests. The per-request 10 MB limit is a useful upper bound and the 240/minute per-IP ceiling is a positive control, but neither prevents the parser work for requests that are later rejected. This is a resource-exhaustion exposure, not evidence of authentication bypass or data access. No live request or load test was performed.

## Preferred remediation proposal

1. Move the existing per-IP API request-rate middleware ahead of body parsing so API request counts are checked before JSON parsing. Preserve the existing trusted `getClientIp()` behavior and the Owner-controlled rate-limit enablement policy.
2. Keep the 64 MB backup import exception isolated; its route must continue to authenticate and verify Owner authority before invoking the large parser.
3. Inventory actual request payload requirements. Introduce smaller route-specific JSON limits for ordinary API endpoints, retaining larger limits only for endpoints with a documented need (e.g. image/screenshot or other explicitly supported uploads).
4. Ensure parser errors are handled consistently and do not expose stack traces or sensitive request contents.
5. Add request-timeout/connection limits at the hosting edge where supported; do not assume application middleware alone protects socket-level resource use.

## Alternative

If middleware reordering risks changing route behavior, add a dedicated lightweight pre-parser API guard using the existing per-IP counter, then keep the existing later guard temporarily as defense in depth. Avoid duplicate counting by making the early guard the sole counter or by explicitly separating early admission from later anomaly response.

## Dependencies and approval

- Dependencies: payload-size inventory by route; integration tests for the Owner backup import flow; confirmation that the early guard preserves intended health/bootstrap/API semantics.
- **Owner approval required before changing production request admission, rate-limit policy or body-size limits.** No source changes were made.
- No database, Supabase, authentication model, permissions, Owner authority, deployment or protected data changes are proposed.

## Verification and acceptance criteria

- Disposable Express integration tests prove the per-IP ceiling is applied before JSON parsing for API requests.
- A body larger than the approved route limit is rejected with 413; parser work does not occur for requests rejected by the pre-parser rate guard.
- Unauthenticated requests remain 401/appropriate public-route responses after the pre-parser guard; valid authenticated requests remain functional.
- Owner backup import preview still bypasses the 10 MB parser, authenticates and authorizes Owner before the 64 MB parser, and preserves existing encrypted import limits.
- Exercise health/bootstrap endpoints and verify the intended rate policy without exposing secrets.
- Test proxy IP resolution with direct connections and configured trusted proxy hops; untrusted forwarded headers must not bypass quotas.
- Load-test only in an isolated harness; measure parser CPU/memory and confirm rate rejection precedes body parse.
- Inspect exact diff and rerun complete persistence/authorization tests, TypeScript checks and production build.

## Status

**Inspected:** parser registration/order, API request-rate middleware, auth middleware and large Owner import route.  
**Finding:** RE-251 identified with static evidence.  
**Positive controls:** 10 MB parser ceiling; 240/minute per-IP API ceiling; 64 MB import parser is placed after Owner authorization.  
**Solution designed:** preferred middleware reordering and route-specific limits; alternative early guard.  
**Owner approval:** required before production behavior changes.  
**Implemented/tested/independently verified:** no source change; no runtime tests/load test; not fixed.  
**Data preservation:** no live state, backup, database or protected record changed.

**Exact next action:** inspect the API rate-counter implementation for bounded memory, expiry/eviction and proxy/IP-key abuse; continue read-only and do not generate traffic.
