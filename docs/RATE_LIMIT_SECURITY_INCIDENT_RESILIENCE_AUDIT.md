# Recursive Earth — Rate-Limit State, Security Incident and Restart Resilience Audit

**Cycle:** 76  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source audit; no rate-limit attack, load test or security incident was generated.

## 1. Evidence inspected
- `server/ipProtection.ts`, blob `e20812dbf688ba3ac82c7253a2e6c1e7e392d6cc`: `SecurityAnomalyMonitor` around line 449.
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`: global API rate middleware around line 369; `requireAuth`, `requireOwner`, login and claim routes.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`: `recordSecurityIncident()` around line 5162; `actor_isolations` persistence.

## 2. RE-085 — In-memory rate-limit maps can grow without a global bound

### Root cause and evidence
SecurityAnomalyMonitor stores per-key timestamps in `suspiciousHits` and `apiRouteHits` Maps. Each call filters timestamps only for the key being accessed and writes the updated array back. No global maximum key count, idle-key expiry sweep or bounded LRU was found in the class.

Global middleware calls `recordApiRequestRate(ip:<clientIp>, 240)` for every API request. A stream of requests with many unique source IP keys can create map entries that remain after their timestamps age out unless that same key is seen again.

### Impact
A high-cardinality source-IP/actor stream can grow process memory over time. In a multi-layer deployment, each process would independently accumulate its own map. This is a potential memory-exhaustion/availability weakness; no load test or observed exhaustion is claimed.

### Solution
Use a bounded rate-limit store with:
- maximum key count and bounded per-key event window;
- idle-key eviction/periodic cleanup;
- fixed-size counters or token buckets rather than unbounded timestamp arrays;
- normalized trusted client identity and safe proxy configuration;
- global memory budget and metrics;
- shared/distributed enforcement for multi-layer production where appropriate.

### Alternative
Use a mature external rate-limit service/store with TTL and atomic counters after Owner approves infrastructure and data-processing implications. An interim bounded LRU/token-bucket map can protect the single-process deployment but is not distributed enforcement.

### Dependencies/security/data
Trusted proxy configuration, identity keying, eviction semantics, time source, metrics and load tests. Do not trust arbitrary X-Forwarded-For headers unless the trusted proxy hop count is explicitly configured.

### Verification
Generate many unique IP keys and prove map size remains below the configured maximum; verify idle entries expire; verify per-key limits remain accurate under concurrency and clock changes; test spoofed proxy headers and multi-instance distribution.

**Approval:** production rate-limit implementation/infrastructure changes require Owner review. No change made.  
**Exact next action:** design bounded token-bucket semantics and high-cardinality test fixture.

## 3. RE-086 — Rate-limit counters are process-local and reset on restart / are not shared across layers

### Root cause and evidence
The store constructs `new SecurityAnomalyMonitor()` as an in-process property. Its Maps are not part of persisted RecursiveEarthState. Global API rate limiting and suspicious-probe thresholds therefore reset when a process restarts and are independent across server processes.

### Impact
Repeated requests can receive a fresh counter after restart. With multiple execution layers behind a load balancer, traffic can be spread across independent counters, multiplying the effective rate ceiling and weakening a unified security policy. Persisted actor isolation helps after a threshold is reached, but it does not make the underlying counters shared or durable.

### Solution
Define rate-limit scope explicitly:
- per-IP and per-authenticated-actor keys;
- atomic shared counters with TTL and server-side time;
- common policy across all active layers;
- fail-safe behavior when the shared limiter is unavailable;
- separate durable temporary-isolation state with expiry and Owner override;
- bounded local emergency limiter as defense in depth, not the source of truth.

### Alternative
Use a gateway/WAF rate limiter at the edge plus per-user application quotas; retain local process limiter as secondary control.

### Dependencies/security/data
Approved shared rate-limit service or gateway, trusted identity extraction, TTL/clock policy, privacy-minimized keys, operational monitoring and fail-open/fail-closed decision.

### Verification
Run traffic across three isolated instances and prove aggregate limit is enforced globally; restart one/all instances and prove counters/TTL semantics; simulate shared store outage and verify chosen safe behavior; test IP and authenticated actor key separation.

**Approval:** shared service, gateway and production rate-limit changes require explicit Owner approval. No changes made.  
**Exact next action:** define the global rate-limit policy and failure mode before three-layer deployment.

## 4. RE-087 — Security incident/isolation persistence shares the void persistence failure contract

### Root cause and evidence
recordSecurityIncident() mutates security_incidents and actor_isolations, calls recordAudit(), then calls void persistToDisk() and returns anomaly/isolation results. If the persistence write fails, the current process may enforce a temporary isolation in memory but restart may lose it; incident/audit persistence can also be incomplete. This is an application of RE-073 to the security control plane.

### Solution
Persist security incident and isolation changes through a failure-propagating security transaction. If durable isolation fails, enforce an in-memory emergency block for the current process, raise a critical health alert, and fail closed for the protected operation; do not represent the durable isolation as committed. Store a durable expiry and actor key. Keep audit evidence append-only and verify archival before pruning.

### Alternative
Use a dedicated durable security event/lockout store with atomic counters and expiry, subject to Owner approval.

### Dependencies/security/data
RE-060/RE-073 typed persistence, RE-085/086 bounded/shared counters, audit archival and alerting.

### Verification
Inject persistence failure during threshold crossing, restart, and confirm security policy does not silently clear; test expiry and Owner release; verify incident evidence survives restore and is not duplicated.

**Approval:** production security/persistence changes require Owner approval. No change made.  
**Exact next action:** include security incidents and actor isolations in Tier 0 persistence migration.

## 5. Cycle acceptance and preservation

Read-only source inspection only. No load/attack tests, rate-limit probes, authentication attempts, security incidents, user isolations, configuration changes or runtime restarts. No tests run; no code, data, backups, database, permissions, secrets, canonical roots or protected descendants changed.

RE-085–RE-087 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. None is marked fixed.

**Next cycle:** Cycle 77 — inspect the security event/audit archival failure path and verify that overflow is never silently dropped or allowed to proceed without an explicit degraded status.
