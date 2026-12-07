# In-Memory Security Rate-Counter Cardinality and Retention Audit

**Cycle:** 165 (meaningful cycle; accepted meaningful tally advances from 105 to 106)  
**Scope:** in-memory suspicious-probe and API request-rate maps, timestamp expiry, key cardinality and client-IP-derived keys.  
**Baseline:** branch `docs/recursive-earth-500-cycle-ledger-2026-12-06`, last verified ledger checkpoint `74109496b05f52f7f3e4c7b39a2381dbf225273c`.  
**Method:** read-only source inspection. No synthetic keys, live requests, load tests or server process were run.

## Evidence and positive controls

- `server/ipProtection.ts`, blob `e20812dbf688ba3ac82c7253a2e6c1e7e392d6cc`, lines 449–489: `SecurityAnomalyMonitor` holds two process-local maps: `suspiciousHits` and `apiRouteHits`.
- Each call filters the selected key's timestamp array to the last 60 seconds before appending the new timestamp. This bounds the retained timestamps for a repeatedly used key.
- Neither method deletes a key when its filtered array becomes empty, and neither method bounds total map size or prunes inactive keys belonging to actors/IPs that never return.
- `server.ts` uses `getClientIp(req)` to form `ip:<address>` API rate keys. `getClientIp` uses Express's resolved `req.ip`, and trusted proxy hops are explicitly configurable (0–3); this is a positive control against blindly trusting the raw first X-Forwarded-For value when configured correctly.
- The API request ceiling remains 240 requests per rolling minute when the Owner-controlled anomaly-rate-limit policy is enabled. This per-key threshold does not bound the number of distinct keys retained.

## Finding RE-252 — rate-counter maps retain unbounded inactive keys

**Root cause:** timestamp windows are pruned only when the same key is used again. A unique IP/actor key is inserted into a Map and remains there indefinitely after its timestamp array becomes empty. There is no TTL deletion, periodic cleanup, cardinality ceiling or eviction policy.

**Impact:** sustained requests from many distinct source IPs/actor keys can grow process memory even when each key stays below the per-key request threshold. This can cause memory pressure or process instability. The risk is conditional on exposure to sufficiently high unique-key cardinality; no memory exhaustion was demonstrated. The issue affects both suspicious-probe and API request-rate maps.

## Preferred remediation proposal

1. Introduce bounded TTL storage for both maps. Remove keys whose timestamp arrays contain no event inside the active 60-second window.
2. Add a hard maximum number of retained keys and expose a bounded counter/metric for evictions and capacity pressure.
3. Do not silently evict active keys and reset their quotas. When capacity is reached, preserve active buckets and apply a documented fail-closed overflow policy to new keys (for example, a shared overflow bucket or bounded temporary 429) until stale entries expire.
4. Keep the trusted `getClientIp()` behavior and existing per-key thresholds unchanged in the first hardening change. Validate proxy-hop configuration separately; never accept raw forwarded IP as authoritative without the trusted proxy chain.
5. If the service becomes multi-process/multi-instance, replace process-local counters with a shared atomic TTL store and documented failure behavior.

## Alternative

Use a well-reviewed bounded TTL/LRU cache with a conservative overflow bucket. Eviction must not silently reset a still-active key's rate history; active-key overflow behavior must be explicit and tested. A shared Redis/managed rate-limit store is a later option and would require infrastructure and Owner approval.

## Dependencies and approval

- Dependencies: bounded map capacity, cleanup policy, overflow response behavior, and a metrics/test seam.
- **Owner approval required** for capacity thresholds and overflow behavior that may reject new source IPs during saturation. The TTL cleanup itself can be implemented as a non-semantic memory bound once reviewed.
- No changes to Owner authority, user permissions, authentication, database/Supabase, deployments, financial operations or protected records are proposed.

## Verification and acceptance criteria

- Unit tests insert many unique inactive keys and prove both maps return to a bounded size after expiry/cleanup.
- Active-key tests prove timestamps remain effective across key churn and cleanup never resets active quotas.
- Capacity tests fill the map, add new keys and verify deterministic fail-closed overflow without evicting active entries.
- Expiry tests verify old entries are removed and new activity starts a fresh 60-second window.
- Trusted proxy tests verify direct remote IP and configured 1–3 hop chains, including spoofed X-Forwarded-For values from untrusted peers.
- Isolated load test records memory usage and map cardinality under high unique-IP churn; verify bounded memory and stable process behavior.
- Run persistence/authorization regressions and server/application type checks; inspect the complete diff independently.

## Status

**Inspected:** both maps, 60-second timestamp filtering, API key construction and trusted-proxy resolution.  
**Finding:** RE-252 identified with static evidence.  
**Positive controls:** per-key timestamp filtering; existing 240/minute per-IP ceiling; explicit trusted-proxy configuration.  
**Solution designed:** bounded TTL map, hard cardinality ceiling and explicit active-key-preserving overflow behavior.  
**Owner approval:** required for capacity/overflow policy.  
**Implemented/tested/independently verified:** no source changes; no synthetic/runtime tests; not fixed.  
**Data preservation:** no user data, backups, database or protected records changed.

**Exact next action:** prepare a bounded TTL map implementation and unit tests in an isolated branch after Owner review of capacity/overflow behavior; continue separate read-only review of client IP trust-proxy configuration and authentication limiter interaction.
