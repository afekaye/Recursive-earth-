# Global Request Parsing and Rate-Limit Resource Safety Audit

**Cycle:** 164  
**Scope:** Express JSON parser placement/limits, authentication order, global API rate limiting and in-memory rate-limit key retention.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only middleware and limiter inspection. No request was sent, no load test was run and no runtime state was changed.

## Positive controls

- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b, lines 261–270: a 64 MiB backup import parser is intentionally skipped by the global parser and attached after requireAuth and requireOwner on the import-preview route (lines 1661–1680). This is a good privilege-before-large-body pattern.
- Global API middleware uses getClientIp(req), which relies on Express's configured trusted proxy chain and does not read the first raw X-Forwarded-For value directly.
- createDefaultAntiRePolicy() enables anomaly rate limiting by default.
- The API rate ceiling is 240 requests/minute per IP, subject to Owner policy enable_anomaly_rate_limiting.

## Finding RE-251 — rate-limit maps retain every unique actor/IP key indefinitely

### Evidence

- server/ipProtection.ts blob e20812dbf688ba3ac82c7253a2e6c1e7e392d6cc, lines 449–478: SecurityAnomalyMonitor maintains suspiciousHits and apiRouteHits Maps. Each request filters the current key's timestamps to a 60-second window and stores the updated array, but there is no deletion of keys whose arrays become empty, maximum key count, LRU/TTL eviction or periodic cleanup.
- server.ts lines 370–372 calls recordApiRequestRate() with an IP-derived key for every /api request. This creates one map key per observed client IP.
- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3, lines 5202–5209, uses recordSuspiciousProbe() with actor ID or IP keys for security incidents; those keys also persist in the unbounded Map.
- tests/ws1_ws2_hardening.test.ts blob 7cf1b90aea6643c3f66468e8c3c8f52ebb370eb8 contains no references to SecurityAnomalyMonitor, recordApiRequestRate or map eviction.

### Root cause and impact

The sliding-window implementation cleans timestamps only when the same key is used again; it never removes inactive keys. A high-cardinality source population (for example, botnet IPs or many transient actor IDs) can grow both Maps indefinitely, causing persistent process-memory growth. The maps are process-local and are not bounded across restart/instance changes. No memory growth was measured.

### Preferred remediation

1. Add a bounded key store with maximum entries, last-seen timestamps and deterministic idle TTL/LRU eviction.
2. Prune expired keys opportunistically on each operation and in a bounded periodic sweep; never run an unbounded synchronous sweep on the request path.
3. Keep active-window timestamps only; delete the key when no recent timestamps remain.
4. Add a maximum bucket count and safe overflow behavior. Under pressure, use a conservative shared overflow bucket rather than silently allowing every new key unlimited memory.
5. Separate rate-limit state from suspicious-probe state and preserve Owner-configured anomaly behavior.
6. For multi-instance deployment, use a shared atomic limiter or edge gateway; do not claim the in-memory map is distributed protection.

### Alternative

Use a bounded fixed-size ring/hash structure with approximate counters and a documented false-positive/false-negative envelope. This reduces memory but trades exact per-key history for bounded approximation.

## Finding RE-252 — global JSON parsing occurs before the global API rate limiter and before authentication

### Evidence

- server.ts lines 261–270 constructs standardJsonParser with a 10 MiB limit and installs it globally before the global security/API middleware.
- The API rate limiter is applied later in the security middleware at lines 360–372, after the parser has consumed and decoded the JSON body.
- Most protected routes apply requireAuth/requireOwner after the global parser, so unauthenticated callers can cause up to 10 MiB of JSON parsing/allocation before authentication rejection or rate limiting.
- The backup import-preview exception is handled more safely: the global parser skips that exact POST path and the route applies requireAuth and requireOwner before the 64 MiB parser.
- The global limit is 10 MiB for all other JSON endpoints, regardless of their actual payload requirements.
- The default 240 requests/minute per-IP limiter is after parsing and is conditional on Owner policy enable_anomaly_rate_limiting; it cannot protect parser CPU/memory already consumed by the current request.
- Parser errors are also forwarded without the custom safe JSON error middleware identified in RE-239.

### Root cause and impact

The middleware order prioritizes generic body parsing before cheap source/IP admission and authentication. The global 10 MiB ceiling is much larger than most login, telemetry, policy and status payloads. Repeated or concurrent unauthenticated requests can consume parser CPU and memory before the 240/minute limiter responds. This increases denial-of-service exposure even though a byte ceiling exists. No load test was run.

### Preferred remediation

1. Add a cheap pre-body admission layer before any JSON parser: connection/request concurrency cap, per-IP token bucket, request/header timeout and bounded request-body streaming.
2. Reduce the default parser limit to the smallest common payload requirement (proposed 256 KiB or lower after route inventory).
3. Move route-specific parsers into route middleware after authentication/Owner checks wherever the body is not required to authenticate.
4. Keep login/registration endpoints on a small dedicated parser; keep backup import on the existing 64 MiB parser after requireAuth + requireOwner.
5. Give AI/reverse-engineering/offline-sync/quantum endpoints explicit per-route limits based on measured legitimate payload needs.
6. Reject unsupported content types and bodies on routes that do not accept payloads.
7. Install the final safe parser/error middleware from RE-239 so malformed/oversized bodies return safe JSON 400/413 without stack/body disclosure.
8. Ensure the pre-parser limiter itself uses bounded memory and trusted source identity; preserve legitimate proxy clients and mobile reconnect behavior.

### Alternative

If parser restructuring is not immediately approved, lower the global JSON limit, apply a cheap per-IP/concurrency guard before the parser, and keep the large import route on its existing auth-before-parser exception. This is temporary containment; route-specific limits remain the preferred design.

## Verification

- Test unauthenticated JSON bodies at 0, 256 KiB, 1 MiB, 10 MiB and limit+1; verify rejected bodies are not fully buffered/parsed before admission.
- Assert login, telemetry, ordinary APIs and Owner backup import each use their approved per-route parser and order.
- Concurrent unauthenticated payload test in isolated environment measures RSS, event-loop delay and request latency; never load-test production.
- Map-eviction unit test creates many unique actor/IP keys, advances a deterministic clock, asserts expired keys are removed and bucket count remains under configured maximum.
- Verify active keys retain correct 60-second counts and 240/minute behavior; test Owner-disabled anomaly policy still leaves the separately approved baseline admission control active.
- Test trusted proxy chain and spoofed X-Forwarded-For; no direct client header may bypass the pre-parser quota.
- Test malformed/oversized JSON produces safe 400/413 responses with no stack, body echo or secrets.
- Run full auth, backup-import, telemetry, rate-limit and persistence regression suites.

## Approval and status

**Owner approval required:** baseline limiter policy, bucket limits/eviction semantics, global/per-route body limits, parser middleware order, request concurrency/timeouts and proxy configuration.

**Status:** RE-251 unbounded map retention and RE-252 post-parse rate limiting confirmed by static inspection; positive Owner-before-large-import-parser control noted; no requests/load tests; no source/config changes; preferred/alternative solutions designed; not independently verified.

**Exact next action:** Owner review of bounded limiter and pre-parser admission design. After approval, implement deterministic limiter tests and parser-order tests in an isolated branch before changing live middleware.

## Supersession and reconciliation note

This file was drafted as a parallel Cycle 164 review while the canonical progress ledger was being updated. The canonical Cycle 164 deliverable is docs/GLOBAL_JSON_PARSER_ORDERING_AUDIT.md (commit 87ddda46e36fd6b14e154673c297ac562e3c69a2), and Cycle 165 is separately documented in docs/SECURITY_RATE_COUNTER_CARDINALITY_AUDIT.md (commit ed46687d50f58c7207d532764056ca4478313f9e). The canonical ledger assigns RE-251 to parser ordering and RE-252 to rate-counter cardinality. This supplemental draft used the opposite ID order and must not be treated as authoritative or counted as an additional cycle. Preserve it as historical review material; use the canonical ledger/docs for all future status and acceptance decisions.
