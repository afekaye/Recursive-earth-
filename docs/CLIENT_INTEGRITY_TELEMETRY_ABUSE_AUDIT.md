# Client Integrity Telemetry Abuse and Persistence Audit

**Cycle:** 163 (meaningful cycle; accepted meaningful tally advances from 103 to 104)  
**Scope:** authenticated client integrity telemetry ingestion, input bounds, rate limiting, incident/audit persistence and browser-side deduplication.  
**Baseline:** branch `docs/recursive-earth-500-cycle-ledger-2026-12-06`, ledger checkpoint `7906d79507686de599e1409d3ace0bceef418a04`.  
**Method:** read-only source inspection. No telemetry event was submitted, no user session was used, no live state was changed and no network request was made.

## Evidence and positive controls

- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`, lines 835–852: `POST /api/security/telemetry-event` is protected by `requireAuth`; signal is truncated to 80 characters and details to 300 characters; the category/severity/action are fixed server-side as `client_instrumentation_signal` / `warning` / `logged`.
- The handler passes `trackAnomaly: false`, then returns a 201 response with the generated incident ID.
- `src/lib/clientIntegrityGuard.ts`, blob `0ee095b99e225a239b333cdc043e0902899e15d9`: the browser monitor keeps a page-lifetime `reportedSignals` Set, so one signal name is reported at most once per installed page instance. This is a client-side convenience, not a server security boundary; a caller with a valid session can invoke the API directly or create new page instances.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`, lines 5171–5233: `recordSecurityIncident()` only invokes `anomalyMonitor.recordSuspiciousProbe()` when `trackAnomaly` is true. The telemetry handler explicitly disables this path. Security incident records are capped at 300, but each call also creates an audit entry.
- `server/store.ts`, lines 4831–4844: `recordAudit()` prepends an audit event, enforces archival retention, synchronously persists state, and starts audit sync. `recordSecurityIncident()` then calls `persistToDisk()` again after `recordAudit()` returns. Thus one accepted telemetry event currently causes two synchronous state persistence passes in addition to the audit-sync attempt.
- The server has a global per-IP API request ceiling of 240 requests/minute in the security-header middleware; it is enabled by the default `enable_anomaly_rate_limiting: true` policy. The ceiling is per IP, not per authenticated actor or route, and it executes after the global JSON parser. Therefore it does provide a meaningful broad control, but does not provide route-specific/per-actor fairness or prevent body parsing cost before the limiter runs.

## Finding RE-250 — authenticated telemetry can generate unthrottled persistent audit/write load

**Root cause:** this low-trust client signal endpoint opts out of the suspicious-probe anomaly limiter (`trackAnomaly: false`) and relies only on the broad 240-requests/minute per-IP API ceiling. It has no separate per-actor or route-specific ingestion quota. Browser-side deduplication is bypassable and is not authoritative. Every accepted event creates a security incident and audit event; the store persists synchronously twice per event.

**Impact:** a compromised or abusive authenticated account can submit up to the global per-IP ceiling (240/minute while the default rate-limit policy remains enabled), and users sharing an IP also share that ceiling. The endpoint does not trigger suspicious-probe isolation for telemetry events, but each accepted event can generate audit noise, repeated full-state disk writes, storage churn/archive work and CPU/I/O pressure. The incident list's 300-entry cap does not prevent audit-log growth/archival or write amplification. No exploitation or runtime impact measurement was performed.

## Preferred remediation proposal

1. Add a dedicated server-side token-bucket or sliding-window limiter keyed by authenticated actor ID, with a secondary IP dimension for shared-account/credential abuse detection.
2. Return HTTP 429 with a bounded Retry-After value after the quota; do not automatically isolate or suspend the actor for this low-trust telemetry class.
3. Keep the existing strict field length limits and fixed server-side category/severity/action. Add schema validation, reject unexpected types and enforce a small route-specific JSON body limit.
4. Avoid double persistence: refactor the incident/audit recording path so the combined operation performs one durable write, with explicit error handling and a test that a persistence failure is surfaced rather than acknowledged as recorded.
5. Treat client telemetry as untrusted observations, not authoritative proof of compromise. Keep it visibly distinguished from server-verified security incidents.
6. Bound and monitor quota state; use an expiry/eviction strategy. If distributed deployment is introduced, move quotas to a shared atomic store rather than relying on per-process memory.
7. Preserve audit history and do not silently discard accepted events. Any aggregation/sampling policy must retain counts, time windows and actor attribution without treating client claims as verified facts.

## Alternative

If a shared rate-limit store is not available, use a conservative in-process per-actor token bucket with bounded map size, idle-entry expiry and a documented multi-instance limitation. Keep event details capped and record only quota summaries after the threshold. This is a temporary containment, not a distributed guarantee.

## Dependencies and approval

- Dependencies: agreed per-actor quota/window, small request-body limit, bounded limiter storage, and a testable persistence seam.
- **Owner approval required before production behavior changes** to telemetry quotas, retention/aggregation, response semantics or audit persistence. No source changes were made in this cycle.
- No database, Supabase, permission, Owner-authority, deployment, or protected-record changes are proposed as part of the initial remediation.

## Verification and acceptance criteria

- Unit tests: unauthenticated calls are rejected; authenticated valid payload succeeds; non-string/oversized fields are rejected or safely bounded; unexpected body shapes do not create incidents.
- Rate-limit tests: below-quota submissions are accepted; quota+1 returns 429; Retry-After is bounded; actor isolation is not triggered by telemetry quota exhaustion; actor buckets expire and total bucket count remains bounded.
- Persistence tests: one accepted event produces exactly one intended durable write; injected write failure returns a failure response and does not claim the event was recorded; audit/incident records remain attributable and bounded according to approved retention policy.
- Integration tests with disposable store and stubbed auth: direct API calls bypassing browser deduplication are still throttled; independent users have independent quotas; spoofed client signal text cannot change server-assigned category/severity/action.
- Load test in an isolated environment: measure request latency, disk-write count, CPU and memory under controlled bursts; verify bounded resource use and no data loss.
- Independent review: inspect the final diff and rerun the complete persistence/authorization regression suite plus server/application type checks.

## Status

**Inspected:** route, browser monitor, incident recorder, audit writer and server JSON parser.  
**Finding:** RE-250 identified with static source evidence.  
**Solution designed:** preferred and temporary alternatives documented.  
**Owner approval:** required before production code/policy changes.  
**Implemented/tested/independently verified:** no source change; no runtime test or exploit attempt; not fixed.  
**Data preservation:** no user data, state, backups, database or protected records changed.

**Exact next action:** prepare the proposed telemetry-specific quota and single-write recording change for Owner review; separately audit global request parsing order and unauthenticated request cost. The global per-IP API ceiling is a positive control, but it runs after the JSON parser.

