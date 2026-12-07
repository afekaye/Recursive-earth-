# Owner Project-Archive Cookie and Direct-Download Authorization Audit

**Cycle:** 172  
**Scope:** Owner archive cookie issuance, expiry, logout/revocation, SameSite/Secure behavior, host/path scope, direct-download authorization and trusted-proxy configuration.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected the archive cookie helpers, login/claim/logout routes, direct archive route, session signing/verification and proxy trust configuration. No archive was generated/downloaded; no login/logout, session mutation, environment read or production request occurred.

## Positive controls confirmed

- Cookie name is `re_archive_session`; it is host-only (no Domain attribute), HttpOnly, SameSite=Lax, scoped to `/api/owner/project-archive`, and has a 12-hour Max-Age matching the 12-hour signed session token expiry.
- The Secure attribute is added when Express considers the request secure (`req.secure`).
- First-run claim success sets the cookie for the newly claimed Owner. Local and Supabase login set it only for Owner; non-owner login clears it.
- Logout requires Bearer authentication, revokes the current session ID, and clears the archive cookie.
- Direct archive download accepts a Bearer token or the scoped cookie, validates the signature/expiry, checks the session revocation list, resolves the user from current store state, and rejects non-Owner users.
- Invalid/revoked cookie sessions are cleared. The archive endpoint is GET-only and the cookie is not used by ordinary state-changing API routes.
- The archive route is protected by the API no-store middleware.

## Finding RE-265 — Secure cookie and client-IP controls depend on undocumented trusted-proxy configuration

**Root cause:** `setArchiveSessionCookie()` adds `Secure` only when `req.secure` is true. Express trusts forwarded protocol/IP information only when `RECURSIVE_EARTH_TRUST_PROXY_HOPS` is configured to an integer from 1 through 3; otherwise trust proxy remains disabled. The tracked `.env.example` does not document this setting. The same Express proxy setting affects `req.ip`, which `getClientIp()` uses for isolation and rate limiting.

**Impact/evidence:** with TLS terminated at a reverse proxy and the default trust-proxy value of zero, Express may see the internal HTTP hop, causing the Owner archive cookie to be issued without Secure even though the public site is HTTPS. The app may also see the proxy address rather than the originating client address, causing per-IP throttles/isolation to aggregate users. Conversely, an excessive trusted-hop count can trust a client-controlled forwarded address if the proxy chain is not configured exactly. No live deployment/proxy configuration was inspected, so this is a deployment-dependent risk, not a confirmed production misconfiguration.

**Preferred solution:** document the exact trusted proxy topology and required `RECURSIVE_EARTH_TRUST_PROXY_HOPS` value for each supported deployment. Validate the setting at startup and fail closed or emit a prominent non-secret readiness error when production is behind TLS termination but proxy trust is unset/invalid. Keep Secure cookies mandatory for production HTTPS deployments. Ensure the trusted proxy overwrites forwarded headers and the hop count matches the real chain; never trust arbitrary client-supplied X-Forwarded-For/Proto values.

**Alternative:** terminate TLS directly at the Node server and avoid trusting forwarded headers; this removes the proxy-hop dependency but may not fit the deployment architecture.

**Dependencies/resources:** deployment topology and reverse-proxy documentation; Owner approval for production startup/cookie behavior; staging environment with the same proxy chain; no need to read or expose secret values.

**Security/data implications:** incorrect trust can weaken Secure cookie transport and IP-based throttling/isolation. Do not set trust proxy to a guessed value or blanket `true`; that can make forwarded client metadata spoofable. No session, cookie, permission or Owner state was changed.

**Verification criteria:** direct HTTPS and TLS-terminated proxy tests confirm Secure is present; HTTP test confirms Secure policy is correct for production; spoofed X-Forwarded-For/Proto values from untrusted peers do not change req.ip/req.secure; exact configured proxy hop count resolves the true client IP; IP rate limiting/isolation remains accurate; cookie scope/HttpOnly/SameSite/expiry/revocation/logout and Owner-only archive tests pass.

**Approval/status:** deployment-specific trust-proxy configuration and production startup/cookie policy require Owner approval. Inspected; code dependency confirmed statically; solution and alternative designed; no environment/proxy/source changes or runtime tests; not independently verified.

## Existing session/cookie lifecycle boundaries — no additional defect confirmed

The archive cookie is intentionally persistent for up to 12 hours, matching the session token, and is scoped to the download endpoint. Logout revokes the underlying session and clears the cookie; the archive route checks revocation on each request. No separate defect was confirmed in cookie issuance, expiry, logout, role check or revocation based on static inspection. A runtime browser test is still required to independently verify cookie deletion and browser enforcement.

## Remediation register and cycle acceptance

- RE-265: inspected; deployment-dependent trusted-proxy/Secure-cookie risk confirmed statically; solution designed; Owner approval required for deployment policy.
- Preserve existing positive controls: Owner-only cookie issuance/download, HttpOnly, SameSite=Lax, narrow Path, 12-hour token expiry, revocation check and logout clearing.
- No archive was generated/downloaded; no cookie was set or cleared; no session or environment state was touched.
- **Exact next action:** Cycle 173 — audit session revocation, expiration, role changes and token-to-current-user authorization consistency across local and Supabase-authenticated sessions. Read-only; do not sign in, revoke sessions or change account state.
- **Meaningful cycles completed:** 113
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** a distinct deployment-boundary weakness has root cause, evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Existing positive controls are recorded separately from untested runtime behavior.
