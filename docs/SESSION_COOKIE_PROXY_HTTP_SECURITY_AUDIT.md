# Recursive Earth — Browser Session, Cookie, Proxy and HTTP Security Audit

**Cycle:** 103  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source review. No HTTP headers, cookies, proxy settings or authentication state changed.

## 1. Positive controls verified

- src/lib/api.ts stores bearer token only in module memory; it explicitly avoids localStorage/sessionStorage.
- Normal API authentication uses Authorization: Bearer; requireAuth does not accept the archive cookie.
- Archive cookie is HttpOnly, SameSite=Lax, host-only (no Domain), path-limited to /api/owner/project-archive and 12-hour max-age.
- The archive cookie is used only by GET /api/owner/project-archive in the inspected server route; no state-changing cookie-authenticated route was found.
- No CORS middleware or Access-Control-Allow-Origin header was found; browser API access is same-origin by default.
- getClientIp uses Express req.ip, not raw X-Forwarded-For.
- Express trust proxy is disabled by default and can be configured only through RECURSIVE_EARTH_TRUST_PROXY_HOPS with a bounded 1–3 hop value.
- X-Content-Type-Options:nosniff, Referrer-Policy:no-referrer and Permissions-Policy are set; X-Powered-By is disabled.

## 2. RE-143 — CSP, anti-framing and HSTS are not set by the inspected Express application

### Root cause and evidence
No Content-Security-Policy, frame-ancestors/X-Frame-Options or Strict-Transport-Security header was found in current-main server.ts. No netlify.toml exists in the inspected repository tree. A hosting/CDN layer may add headers, but that deployment configuration was not inspected.

### Impact
Without a verified CSP, the app has less defense against script injection; without frame-ancestors/X-Frame-Options, clickjacking protection is not established by the app; without HSTS, browser HTTPS enforcement is not established by this source. This is a hardening gap, not proof that the live deployment is currently served insecurely.

### Solution
Define and verify a deployment-wide header policy:
- Content-Security-Policy with restrictive default-src, script-src nonce/hash strategy, object-src 'none', base-uri 'self', frame-ancestors 'none' or approved embedding origins, connect-src allowlist and upgrade-insecure-requests where compatible;
- Strict-Transport-Security only after HTTPS is confirmed across all supported hosts/subdomains and rollback implications are understood;
- X-Frame-Options DENY as legacy fallback where compatible;
- retain nosniff, no-referrer and least-privilege Permissions-Policy.

### Alternative
Configure equivalent headers at the trusted edge/CDN and add an automated deployment header test.

### Dependencies/security/data
Vite asset strategy, inline script/style inventory, API/WebSocket origins, voice/microphone needs, deployment host inventory and compatibility testing.

### Verification
Inspect response headers on every production host and test CSP report-only first; then enforce after fixing violations. Verify app login, voice, images, API, downloads and update flows. Confirm framing is blocked and HSTS is applied only to HTTPS domains.

**Approval:** production security-header changes require Owner review.  
**Exact next action:** inventory actual deployment response headers and prepare CSP/HSTS policy; do not change hosting configuration.

## 3. RE-144 — Archive cookie Secure attribute depends on proxy configuration

### Root cause and evidence
setArchiveSessionCookie() adds Secure only when req.secure is true. req.secure depends on Express trust proxy. trust proxy is disabled by default; it is enabled only when RECURSIVE_EARTH_TRUST_PROXY_HOPS is a valid 1–3 value.

### Impact
If TLS terminates at a reverse proxy but the trusted hop setting is absent/incorrect, req.secure may be false and the HttpOnly archive cookie may be issued without Secure. The cookie remains SameSite=Lax and path-limited, but it could be sent over an accidental HTTP path.

### Solution
In production mode, require HTTPS and a verified trusted-proxy configuration. Set Secure unconditionally for production archive cookies; fail startup/readiness if HTTPS termination and proxy trust are not correctly configured. Keep local development behavior explicit and separate.

### Alternative
Terminate TLS directly in the app and avoid proxy-derived secure detection, if the deployment architecture supports it.

### Dependencies/security/data
Deployment proxy topology, exact hop count/IP ranges, HTTPS redirect and health checks.

### Verification
Test direct HTTP, direct HTTPS, one/two/three proxy hops, spoofed X-Forwarded-Proto and untrusted source. Production cookie must always carry Secure; untrusted forwarded headers must not influence req.secure.

**Approval:** deployment/cookie changes require Owner review.  
**Exact next action:** verify the deployed proxy chain and trust-hop setting; do not infer from local source.

## 4. RE-145 — Numeric trust-proxy hop configuration requires deployment-specific verification

### Root cause and evidence
The app trusts a configured number of proxy hops (1–3), not an explicit proxy subnet/address allowlist. getClientIp relies on req.ip for rate limiting and security incident attribution.

### Impact
If the configured hop count does not match the actual topology, client IP attribution can be wrong; in some topologies, a client-controlled forwarded chain may influence req.ip. This can weaken IP-based rate limiting and anomaly isolation, though it does not directly bypass bearer authentication.

### Solution
Document exact proxy topology and use the narrowest trusted proxy configuration supported by the deployment (trusted subnets/functions rather than broad hop count where feasible). Ensure direct access to the app origin is blocked when behind a proxy. Add tests for spoofed X-Forwarded-For chains.

### Alternative
Use authenticated edge-provided client IP metadata, accepted only from a verified proxy connection.

### Dependencies/security/data
Hosting topology, network ACLs, Express trust proxy configuration and security monitoring.

### Verification
Test real deployment path plus direct-origin access and spoofed XFF. Logged client IP must match trusted edge address; direct/untrusted requests cannot spoof rate-limit identity.

**Approval:** deployment/network configuration changes require Owner approval.  
**Exact next action:** inspect hosting topology and confirm trust proxy hops before changing any setting.

## 5. CSRF and token storage assessment

- Bearer token is memory-only and attached by apiRequest; cross-site pages cannot read it or normally attach it.
- Archive cookie is scoped to a read-only GET route, HttpOnly and SameSite=Lax. No cookie-authenticated financial or destructive POST route was found.
- X-Requested-With is added by the client but is not validated server-side; it must not be treated as CSRF protection.
- No CORS allow-origin policy was found; do not add permissive wildcard CORS.
- Origin/Referer validation is not present in the inspected API middleware. It is not currently relied upon for bearer auth, but should be added as defense-in-depth for any future cookie-authenticated state-changing route.

## 6. Cycle acceptance and preservation

Read-only server/client source inspection. No cookie, token, header, proxy setting, CORS, session, database, permission, backup, secret, canonical root or protected descendant changed. No live deployment headers were inspected and no runtime security test was executed.

RE-143–RE-145 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Positive controls are documented separately.

**Next cycle:** Cycle 104 — inspect security headers and API rate-limiting middleware ordering, verify protected route handling and error behavior, and identify any middleware bypass or path-normalization issue. No deployment changes.
