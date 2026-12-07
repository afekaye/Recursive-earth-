# Anomaly-Monitor Rate Windows, Expiry and Memory-Bound Audit

**Cycle:** 178  
**Scope:** per-IP API request windows, per-actor suspicious-probe windows, TTL cleanup, map cardinality, proxy-derived keys and persistent isolation interaction.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `SecurityAnomalyMonitor`, its singleton ownership, API middleware, suspicious-probe call sites, proxy trust and persistent isolation lifecycle. No suspicious probes or test traffic were generated; no rate-limit policy, IP configuration, state or production setting was changed.

## Positive controls confirmed

- API request windows retain only timestamps from the previous 60 seconds for the key being updated.
- Suspicious-probe windows similarly filter timestamps to the previous 60 seconds for the key being updated.
- API rate counting is per resolved client-IP key; the configured request ceiling is 240/minute.
- Suspicious-probe thresholds are bounded by Owner policy update validation (4–120/minute); cooldown duration is bounded (30–3600 seconds).
- Client IP resolution uses Express `req.ip` and only trusts forwarded headers when an explicit proxy-hop count from 1–3 is configured.
- These controls bound timestamps per active key, but do not bound the number of keys.

## Finding RE-275 — anomaly-monitor maps retain expired per-IP/per-actor keys indefinitely

**Root cause:** `SecurityAnomalyMonitor` owns two process-wide Maps: `apiRouteHits` and `suspiciousHits`. Each record method filters stale timestamps only for the key currently being updated, then writes that key back to the Map. No sweep, TTL deletion, maximum map size, LRU eviction, or cleanup method exists. `recordApiRequestRate()` is invoked for every API request, including unauthenticated requests, using `ip:<req.ip>`.

**Impact/evidence:** a single API request from each distinct IP creates a new persistent in-memory Map entry. After 60 seconds the timestamp array becomes stale only when that same key is revisited; otherwise the key and its empty/stale array remain forever. Distributed sources or a spoofable forwarded-IP chain can therefore grow Map cardinality without bound during a long-running process, creating memory exhaustion risk. The suspicious-probe map has the same issue for unique actor keys. This is a confirmed static memory-retention defect; no traffic or load test was run.

**Preferred solution:** implement bounded TTL cleanup across all keys, not just the current key. Track last-seen time and prune expired keys on a bounded cadence or on each operation with a strict work budget. Add a maximum key count and a safe overflow strategy (for example, a shared overflow bucket or fail-closed temporary admission control) that does not silently evict active counters and create a rate-limit bypass. Expose only aggregate map cardinality/oldest-entry age in Owner diagnostics, never raw IPs.

**Alternative:** use a bounded external/shared rate-limit store with TTL and capacity controls. This introduces infrastructure and availability dependencies and requires explicit Owner approval; a process-local bounded cache remains a simpler interim option.

**Dependencies/resources:** Owner-approved memory/capacity policy; deterministic clock-injected unit tests; high-cardinality synthetic test harness; proxy topology review from RE-265; request-admission ordering work from RE-254/RE-171.

**Security/data implications:** cleanup must not erase active counters in a way that allows an attacker to bypass throttling. Avoid persisting raw IP histories beyond the existing security event/audit contract. No production traffic or configuration was changed.

**Verification criteria:**
1. Insert many distinct synthetic actor keys and advance a fake clock beyond 60 seconds; stale keys are removed within the documented cleanup bound.
2. Map cardinality remains below the configured maximum under sustained high-cardinality traffic.
3. Active keys retain correct rolling-window counts; threshold behavior remains correct at boundary times.
4. Overflow behavior is deterministic, observable and does not silently reset active protection.
5. Both API and suspicious-probe maps are covered; process restart starts clean without changing persisted audit/incident history.
6. Tests cover IPv4, IPv6, proxy-derived keys, invalid forwarded headers and trusted-hop misconfiguration.
7. Independent review confirms no unbounded map path remains.

**Approval/status:** rate-limit semantics and overflow behavior require Owner approval before source changes. Inspected; unbounded Map cardinality confirmed statically; preferred/alternative solutions designed; no source/configuration changes or runtime tests; not independently verified.

## Revalidation — existing findings, not new IDs

- **RE-265:** client-IP correctness depends on exact trusted-proxy configuration; wrong hop count can collapse users to a proxy address or trust spoofed forwarded metadata. This amplifies the rate-map cardinality risk but remains the same proxy-trust finding.
- **RE-254 / RE-171:** ordinary JSON parsing still occurs before API rate counting; pre-parser admission remains required.
- **RE-273:** persisted `actor_isolations` map retains expired/cleared entries; no duplicate ID.
- **RE-272:** security incident array still truncates after 300 without verified archival; no duplicate ID.

## Remediation register and cycle acceptance

- RE-275: inspected; unbounded process-local anomaly-monitor key cardinality confirmed statically; TTL sweep, hard capacity and safe overflow solution designed; Owner approval required.
- Existing positive rate-window and policy bounds are preserved.
- No probes, load tests, IP spoofing tests, policy changes, state changes or production requests occurred.
- **Exact next action:** Cycle 179 — audit anomaly policy defaults, enable/disable semantics, threshold enforcement, isolation cooldown transitions and Owner release behavior; read-only source review. Do not change policy or trigger isolation.
- **Meaningful cycles completed:** 119
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** a distinct process-memory exhaustion weakness has root cause, source evidence, preferred/alternative solutions, dependencies, security implications, approval status and measurable verification criteria. Related findings are revalidated without duplicate counting.
