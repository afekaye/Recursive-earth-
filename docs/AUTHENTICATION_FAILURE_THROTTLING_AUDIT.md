# Authentication Failure Throttling and Synchronous Password-Hash Cost Audit

**Cycle:** 166 (meaningful cycle; accepted meaningful tally advances from 106 to 107)  
**Scope:** local login failure throttling, password verification cost, IP-keyed anomaly thresholds and timing of rejection.  
**Baseline:** branch `docs/recursive-earth-500-cycle-ledger-2026-12-06`, last verified ledger checkpoint `5e3b0310272468733c53b71797974360107f0297`.  
**Method:** read-only static source inspection. No credentials, environment secrets, account records, authentication requests or password guesses were used.

## Evidence and positive controls

- `server/security.ts`, blob `56a6032d9ed2dad5121737139d649e19261c70ae`, lines 19–34: `verifySecret()` derives the password hash with synchronous `crypto.scryptSync(plain, salt, 64)`.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`, lines 2690 onward: `authenticateUser()` invokes `verifySecret()` for local Owner and Love/Steward password authentication when a stored hash exists. Unknown accounts and suspended accounts follow separate paths.
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`, lines 464–540: `POST /api/auth/login` calls `store.authenticateUser(email, password)` before recording a failed sign-in incident and checking `anomalyTriggeredRateLimit` / `temporaryIsolationApplied`.
- Failed login incidents use `actor_id: null` and `source_ip: getClientIp(req)`; the anomaly monitor therefore keys the failure threshold by IP, not by the target account.
- `server/ipProtection.ts`, blob `e20812dbf688ba3ac82c7253a2e6c1e7e392d6cc`, lines 454–480: the suspicious-probe tracker returns rate-limit status at the configured threshold (default 12/minute) and isolation status at threshold+3. This decision is evaluated only after the login route has already completed the password verification and any configured Supabase Auth fallback.
- The global API limiter provides a separate 240 requests/minute per-IP ceiling when enabled. It is also later than the global JSON parser (RE-251). These are positive controls, but they do not move the failed-login decision ahead of the expensive hash operation.

## Finding RE-253 — failed-login throttling is applied after synchronous password verification

**Root cause:** the login handler performs local password verification using synchronous scrypt before it records the failed attempt and checks the anomaly threshold. A response of 429 is therefore post-computation: subsequent requests can still perform another synchronous password hash before the route returns 429. The per-IP anomaly key also does not aggregate attempts against one account across many source IPs.

**Impact:** repeated failed login requests can consume CPU and block the Node.js event loop before the post-hoc throttle responds. The 240/minute global per-IP ceiling limits one source IP but still permits substantial expensive work; distributed sources can each exercise the per-IP allowance against the same account. This is a potential authentication availability and distributed password-guessing weakness, not evidence that any account was accessed or that a password was guessed. No authentication attempts or load tests were performed.

## Preferred remediation proposal

1. Apply an authentication-specific admission check before calling `authenticateUser()` or any Supabase Auth fallback. Rejected requests must not execute scrypt or contact Supabase Auth.
2. Track failed attempts by a privacy-preserving account key (e.g. keyed HMAC of normalized account identifier) as well as source IP and account+IP pair. Do not store raw submitted passwords or expose whether an account exists.
3. Use progressive delay / step-up verification rather than permanent account lockout, to avoid letting attackers deny service to the Owner by deliberately exhausting a hard account lockout threshold.
4. For local password verification, evaluate asynchronous `crypto.scrypt()` or a bounded worker pool so password hashing does not block the main event loop. Keep KDF parameters and memory/CPU budgets explicit and compatible with existing stored hashes.
5. Keep global API rate limiting as defense in depth. Ensure the login-specific limiter has bounded memory and safe expiry, incorporating the RE-252 bounded-counter remediation.
6. Ensure Supabase Auth fallback is subject to the same pre-admission limits before any external authentication request.

## Alternative

If an immediate async-KDF migration is too risky, keep the current hash format but put a bounded pre-auth token bucket ahead of local and Supabase verification, with a small concurrency semaphore around synchronous hashing and a measured safe ceiling. This is interim containment; synchronous hashing can still block the event loop while one admitted hash runs.

## Dependencies and approval

- Dependencies: privacy-preserving account-key derivation, bounded limiter storage (RE-252), agreed progressive-delay/step-up policy, async KDF compatibility test harness, and Supabase fallback mock.
- **Owner approval required** for authentication policy, account-based throttling, step-up requirements and KDF implementation/parameters. No source changes were made.
- No credentials, secrets, user records, permissions, Owner authority, database/Supabase schema or production configuration were changed.

## Verification and acceptance criteria

- Unit tests prove the pre-auth limiter rejects before `verifySecret` and before Supabase Auth is called.
- Distributed-IP tests show attempts against the same normalized account aggregate without storing raw identifiers or revealing account existence.
- Progressive delay/step-up tests prove the Owner is not permanently locked out by an attacker; Owner can recover through the approved strong verification path.
- Async KDF or bounded worker tests measure event-loop delay, CPU and memory under concurrent valid/invalid attempts; enforce a strict concurrency and memory budget.
- Existing scrypt hashes continue to verify; new hashes use an explicitly versioned and tested profile; no silent credential reset.
- Test proxy/IP spoofing and shared NAT behavior; preserve the global 240/minute limiter as defense in depth.
- Test local and configured Supabase login paths; no credential/token leakage; run full authentication, persistence, authorization and regression suites.
- Independent review of exact diff and test results before merge/deploy.

## Status

**Inspected:** login route, local credential verifier, store authentication path and IP-keyed anomaly monitor.  
**Finding:** RE-253 identified with static evidence.  
**Positive controls:** per-IP global API ceiling; failed-sign-in anomaly threshold and temporary-isolation policy; timing-safe hash comparison.  
**Solution designed:** pre-auth admission control, account+IP aggregation, progressive step-up and async/bounded password hashing.  
**Owner approval:** required before authentication behavior or KDF changes.  
**Implemented/tested/independently verified:** no source changes; no authentication/runtime tests; not fixed.  
**Data preservation:** no user data, credentials, backups, database or protected records changed.

**Exact next action:** prepare a non-lockout pre-auth rate-limit design and async-KDF compatibility test plan for Owner review; separately revalidate the deployment-specific trusted-proxy assumptions without counting RE-247 again.
