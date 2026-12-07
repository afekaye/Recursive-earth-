# Security-Incident Call-Site, Actor-Key and Enforcement-Mapping Audit

**Cycle:** 180  
**Scope:** every server/store `recordSecurityIncident()` call site, actor identity/IP provenance, anomaly-tracking opt-in, endpoint/action mapping and route response consistency.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** enumerated incident call sites in `server.ts` and `server/store.ts`, inspected `recordSecurityIncident()`, API 404 handling, auth middleware, Owner archive route and IP resolution. No incident was generated, no probe or authentication attempt was made, and no policy/state change occurred.

## Positive controls confirmed

- Unauthenticated invalid-token, claim/login failure, source-extraction and API-enumeration events use resolved client IP and null actor ID, so the anomaly key falls back to `ip:<clientIp>`.
- Authenticated Owner-protected route violations and compiler/reverse-engineering probes use the current user ID, so repeated activity follows the actor across changing IPs.
- Internal store events explicitly mark source IP as `internal`; they do not falsely claim a client IP.
- Client instrumentation telemetry explicitly sets `trackAnomaly: false`, which is appropriate for non-attack telemetry.
- Owner project archive performs its own IP-isolation check before cookie/Bearer authorization; it does not silently bypass the IP cooldown.
- Trusted client IP still depends on the explicit proxy-hop configuration described by RE-265.

## Finding RE-277 — critical tamper and inter-descendant security events bypass suspicious-probe tracking

**Root cause:** `recordSecurityIncident()` only calls `anomalyMonitor.recordSuspiciousProbe()` when callers explicitly set `trackAnomaly: true`. Several high-severity security events omit this flag, including `signature_tamper_detected` in the server export/launch path and store export/launch paths, and `inter_descendant_leak_blocked` in store bridge-call checks. These events are persisted, but do not increment the per-actor suspicious-probe window or trigger the lower threshold/temporary isolation logic.

**Impact/evidence:** repeated authenticated attempts to export/launch tampered descendants or inspect another descendant's protected internals can generate critical/warning incident records without contributing to the 12/minute default suspicious-probe threshold or the 15-probe isolation threshold. The global 240/minute/IP API ceiling still applies, so this is not a total rate-limit bypass; it is a bypass of the stricter actor-level anomaly response for these categories. No attempt was made.

**Preferred solution:** centralize the mapping from incident category/severity to anomaly tracking instead of relying on every call site to remember an optional flag. Default security-critical categories (signature tamper, inter-descendant leak, permission bypass, source extraction, AI IP extraction, API enumeration and authentication failure) to tracked; allow explicit opt-out only for enumerated benign telemetry categories with a documented reason. Keep internal source IP as `internal` and use authenticated actor ID for those events.

**Alternative:** explicitly add `trackAnomaly: true` to each reviewed high-risk call site and maintain a CI test that fails when a new critical category is introduced without a declared tracking policy. This is simpler but more vulnerable to future omission.

**Dependencies/resources:** Owner-approved category-to-response matrix; review of every incident category; isolated tests with injected clock; preserve the client-instrumentation opt-out.

**Security/data implications:** do not automatically isolate users for benign telemetry or ordinary validation failures. Maintain the global per-IP ceiling and current role checks. No security policy or state was changed.

**Verification criteria:** for each high-risk category, repeated synthetic events from one authenticated actor reach the configured threshold and produce the intended 429/isolation behavior; benign telemetry does not; unauthenticated events group by verified client IP; internal events group by actor ID; no event category silently lacks a declared policy; Owner can release isolation through the approved recovery path.

**Approval/status:** anomaly response policy changes require Owner approval. Inspected; high-risk call-site omissions confirmed statically; preferred/alternative solutions designed; no source/policy/state changes or runtime tests; not independently verified.

## Finding RE-278 — security incident action metadata can disagree with the actual HTTP outcome

**Root cause:** the unmatched API route always records `action_taken: 'rate_limited_429'` before it checks whether the anomaly threshold was reached. If the threshold is not reached, the handler returns 404, not 429. Separately, the invalid/tampered Bearer token path records `action_taken: 'blocked_403'` but returns HTTP 401. The event model therefore records an enforcement action that did not occur or does not match the response.

**Impact/evidence:** Owner incident history can falsely report that a request was rate-limited when it received 404, or report 403 when it received 401. This reduces forensic accuracy, makes operational metrics misleading and can distort later security policy evaluation. No request was sent.

**Preferred solution:** separate the incident's primary disposition from the HTTP status. Record a neutral initial action such as `logged` or `blocked_401` as appropriate, then update/append an explicit enforcement outcome only after the rate-limit decision is known. Use a typed response/action mapping shared by the handler and incident recorder so the persisted event matches the actual result.

**Alternative:** defer incident creation until the route knows whether it will return 404 or 429, then record the exact action in one call. Ensure a failure to persist the event does not change the security response.

**Dependencies/resources:** audit schema/action enum review; Owner approval for event semantics; route tests covering below/at/above thresholds and invalid token outcomes.

**Security/data implications:** this is an audit integrity issue; it does not itself grant access. Preserve existing records and do not rewrite historical action labels without a separate approved correction/migration.

**Verification criteria:** unknown API path below threshold records 404/not-rate-limited; at threshold records 429/rate-limited; invalid Bearer token records 401/unauthenticated; Owner-only violation records 403/blocked; persisted incident and audit event agree with actual response; tests assert no mismatched status/action combinations.

**Approval/status:** audit event contract change requires Owner approval. Inspected; metadata mismatch confirmed statically; solution and alternative designed; no source changes or runtime tests; not independently verified.

## Revalidation — existing findings, not new IDs

- **RE-265:** client IP provenance depends on trusted proxy topology.
- **RE-276:** same-IP Owner isolation release remains blocked by `requireAuth()` ordering.
- **RE-275:** anomaly maps retain high-cardinality keys without global TTL cleanup.
- **RE-272/273:** security incident truncation and inactive isolation-map retention remain open.
- **RE-277 does not apply to explicitly non-security client instrumentation telemetry**; the opt-out is intentional.

## Remediation register and cycle acceptance

- RE-277: inspected; high-risk category tracking omissions confirmed statically; central policy mapping/CI alternative designed; Owner approval required.
- RE-278: inspected; incident action/HTTP response mismatch confirmed statically; typed disposition mapping designed; Owner approval required.
- No incidents/probes/auth attempts, source changes, policy changes, database operations or production requests occurred.
- **Exact next action:** Cycle 181 — audit audit-log and incident read/export authorization, filtering, pagination, and archived-record access for Owner-only confidentiality and completeness. Read-only; do not export or mutate logs.
- **Meaningful cycles completed:** 121
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** two distinct anomaly-enforcement and audit-integrity findings have root causes, evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Related prior findings are revalidated without duplicate counting.
