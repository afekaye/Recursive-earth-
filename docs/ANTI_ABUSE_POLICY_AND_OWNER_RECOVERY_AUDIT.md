# Anti-Abuse Policy Defaults, Isolation Thresholds and Owner Recovery Audit

**Cycle:** 179  
**Scope:** anti-abuse policy defaults, rate-limit/isolation toggle semantics, suspicious-probe thresholds, cooldown behavior, IP/account keying and Owner early-release path.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected policy defaults/update validation, security incident actor-key selection, `requireAuth()` isolation ordering, isolation expiry/clear methods and Owner clear route. No suspicious probes, isolation changes, policy updates, authentication attempts or production requests were performed.

## Positive controls confirmed

- Default anti-abuse policy enables both API anomaly rate limiting and temporary isolation.
- Default suspicious-probe threshold is 12 per minute; temporary isolation begins at threshold + 3 probes (15 within the rolling 60-second window); default cooldown is 180 seconds.
- Owner policy updates clamp threshold to 4–120 per minute and cooldown to 30–3600 seconds.
- Rate-limit and temporary-isolation switches are separate: disabling rate limiting does not silently disable temporary isolation, and vice versa.
- Unauthenticated suspicious probes are grouped by resolved IP; authenticated suspicious actors are grouped by local actor ID.
- Expired isolation is treated as inactive; Owner clear route is Owner-only and records an audit event.

## Finding RE-276 — an IP-isolated Owner cannot use the same IP to clear the isolation

**Root cause:** `requireAuth()` checks `getActiveActorIsolation(ip:<clientIp>)` before reading or verifying the Bearer token. The Owner early-release route `POST /api/owner/ip-protection/isolations/:key/clear` is protected by `requireAuth` and `requireOwner`. Therefore, when an IP key is isolated, a valid Owner request from that same IP is rejected by `requireAuth` before Owner identity is verified and before the clear route can execute.

**Impact/evidence:** an unauthenticated actor sharing the Owner's public NAT/network can trigger IP isolation through repeated suspicious probes. The isolation then blocks all users behind that IP, including the Owner. The Owner cannot clear the isolation from that same IP; they must wait for the cooldown to expire or use a different network path. With defaults, the threshold is 12 probes/minute, isolation starts at 15, and cooldown is 180 seconds. This is a confirmed static recovery-path deadlock for same-IP early release, not a permanent lockout. No isolation was triggered.

**Preferred solution:** implement a tightly scoped break-glass recovery path that still verifies the Owner independently and permits only clearing the exact current IP isolation. Require a fresh step-up proof (for example, reauthentication with the Owner credential plus an independent factor where configured), strict request rate limits, immutable audit record, and no access to other Owner operations through the exception. The exception must not trust an unverified forwarded IP and must not allow a non-Owner to clear another actor's isolation.

**Alternative:** provide an Owner-approved out-of-band recovery channel (for example, verified secondary network/device or offline signed recovery procedure) that can clear a temporary IP isolation without weakening ordinary `requireAuth()`. This avoids a same-IP bypass but may be less convenient and must be tested operationally.

**Dependencies/resources:** Owner-approved break-glass policy; trusted-proxy configuration from RE-265; step-up authentication capability; immutable audit evidence; security review of route scope and abuse resistance.

**Security/data implications:** do not simply exempt all Owner traffic from IP isolation or bypass authentication. The recovery path must preserve IP anti-abuse controls for all normal operations and must not enable account/permission changes. No security policy or isolation state was changed.

**Verification criteria:**
1. Simulate a shared-IP isolation and prove normal requests remain blocked.
2. Prove a valid Owner can clear only that IP isolation using the approved step-up flow from the same IP.
3. Prove non-Owners, invalid Owner credentials, replayed proofs and spoofed forwarded headers cannot clear it.
4. Prove the clear event is durably audited and the isolation remains active if audit/persistence fails.
5. Confirm cooldown expiry still clears active status automatically and Owner release from a different network still works.
6. Independent review confirms the break-glass exception cannot authorize unrelated Owner routes.

**Approval/status:** break-glass authentication and anti-abuse policy changes require explicit Owner approval. Inspected; same-IP early-release deadlock confirmed statically; preferred/alternative recovery paths designed; no source/policy/state changes or runtime tests; not independently verified.

## Policy semantics and threshold revalidation

- Defaults and clamps are explicit and bounded.
- The API request ceiling is 240/minute/IP; the suspicious-probe threshold and temporary-isolation threshold are separate controls.
- Temporary isolation can remain active when the API rate-limit toggle is disabled; this is a deliberate separate-switch behavior, not treated as a defect.
- Existing map-cardinality weakness RE-275 and expired-isolation storage RE-273 remain open; no duplicate finding IDs.
- Existing proxy trust issue RE-265 remains a dependency because accurate IP isolation requires correct proxy topology.

## Remediation register and cycle acceptance

- RE-276: inspected; same-IP Owner early-release deadlock confirmed statically; scoped break-glass and out-of-band alternatives designed; Owner approval required.
- Preserve default thresholds and current denial behavior until an approved recovery design is implemented and tested.
- No policy updates, probes, isolation triggers, account changes, source edits or production tests occurred.
- **Exact next action:** Cycle 180 — inspect all call sites that create security incidents/isolation to verify actor-key consistency, trusted source-IP provenance, event category/action mapping and whether authenticated/unauthenticated probes can be incorrectly grouped or bypass thresholds. Read-only; do not trigger incidents.
- **Meaningful cycles completed:** 120
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** a distinct Owner recovery/availability weakness has root cause, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Policy defaults and separate-toggle behavior are documented as positive/intentional controls.
