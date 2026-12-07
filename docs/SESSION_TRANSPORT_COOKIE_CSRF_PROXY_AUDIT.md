# Recursive Earth — Session Transport, Archive Cookie, CSRF and Proxy Trust Audit

**Cycle:** 103  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source review. No session, cookie, proxy, CORS or production configuration changed.

## 1. Evidence inspected

- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`:
  - `extractBearerToken` accepts only the Authorization Bearer header.
  - `re_archive_session` cookie is HttpOnly, SameSite=Lax and scoped to `/api/owner/project-archive`; no Domain attribute is set.
  - Cookie Secure is added only when Express `req.secure` is true.
  - `requireAuth` uses the Bearer header, not the archive cookie.
  - The only inspected archive-cookie fallback is `GET /api/owner/project-archive`.
  - `RECURSIVE_EARTH_TRUST_PROXY_HOPS` defaults to 0 and is accepted only as an integer from 1 to 3; `getClientIp` uses Express `req.ip`/socket address.
  - No CORS middleware, `Access-Control-Allow-Origin`, Origin/Referer validation, Fetch-Metadata check or HSTS header was found in this server file.
- `src/lib/api.ts`, blob `9af1c2914ab0182128e90ed08d8208b9acaed2b2`: auth token is held in module memory only; requests use Authorization Bearer and `X-Requested-With`; no localStorage/sessionStorage persistence.
- `src/App.tsx`, blob `e8768b5032441361b394fa0307e70eda5b26eef1`: no localStorage/sessionStorage auth-token persistence found.
- `src/components/ProjectArchiveDownloadGate.tsx`, blob `0bbda06eb93f407c6e600fb2edd3a4b91d2048a6`: archive fetch is same-origin, GET, and supplies Bearer token when present.

## 2. Positive controls

- Ordinary API authentication is Bearer-header-only; the archive cookie is not accepted by general `requireAuth`.
- Browser auth token is held in memory, not localStorage/sessionStorage.
- Archive cookie is HttpOnly, SameSite=Lax, path-restricted and has no Domain attribute.
- The archive endpoint is GET-only in the inspected route; it does not perform a wallet, policy, permission or account mutation.
- No permissive CORS response headers are configured in the inspected server.
- Proxy trust is disabled by default and only enabled through an explicit bounded hop count; raw client-supplied X-Forwarded-For is not directly trusted.

## 3. RE-143 — Cross-site top-level navigation can trigger Owner archive generation/download

### Root cause and evidence

The archive endpoint accepts `re_archive_session` as an authentication fallback. The cookie uses SameSite=Lax, which generally permits cookies on cross-site top-level safe-method navigation. The handler does not validate Origin/Referer or Fetch Metadata (`Sec-Fetch-Site`) before accepting the cookie. It then builds a full project ZIP and returns it as an attachment.

This is not evidence that an attacker can read the archive cross-origin: browser same-origin protections still apply. The demonstrated source-level concern is that an external page may cause an authenticated Owner browser to navigate to the archive GET, trigger an unwanted download, consume archive-generation resources and create audit events. The endpoint is read-only with respect to application data, so this is a forced-action/resource-use concern rather than a confirmed state-changing CSRF.

### Solution

Prefer removing cookie authentication from the archive endpoint and requiring the same-origin Bearer-authenticated fetch already used by the UI. If direct browser navigation must remain supported, use a short-lived, one-time download grant minted by an authenticated same-origin POST and bound to Owner session, archive action, expiry and one use. For cookie fallback, reject `Sec-Fetch-Site: cross-site`; validate exact Origin where present and apply a conservative Referer fallback where policy permits. Add per-Owner/IP archive-generation rate limits and keep the endpoint strictly read-only.

### Alternative

Keep cookie fallback but require an explicit same-origin confirmation step and a single-use CSRF nonce, with Fetch Metadata checks and bounded archive-generation concurrency.

### Dependencies and security/data implications

Requires a reviewed archive-download UX, one-time ticket storage, exact canonical origin configuration, Fetch Metadata compatibility testing and rate-limit policy. Do not broaden cookie Path or accept the cookie in general API middleware. Do not expose archive contents to another origin. Existing archive exclusions for secrets/runtime state must remain intact.

### Verification

Test same-origin UI fetch, same-origin direct navigation, cross-site top-level link/navigation, cross-site iframe/subresource fetch, missing Origin, spoofed Origin, missing/unsupported Fetch Metadata, expired/replayed ticket, revoked Owner session and non-Owner session. Assert cross-site requests cannot trigger archive generation; a valid Owner ticket works once; no application state changes; archive content remains unreadable cross-origin; rate limits bound CPU/memory use.

**Approval:** archive authentication/UX and security middleware changes require Owner review. No code/configuration changed.  
**Exact next action:** choose between Bearer-only archive access and a one-time download grant; prepare a small isolated test plan before implementation.

## 4. RE-144 — Archive cookie Secure attribute depends on correctly configured proxy trust

### Root cause and evidence

`setArchiveSessionCookie` adds `Secure` only when `req.secure` is true. Express proxy trust defaults to 0. If production TLS terminates at a reverse proxy and the exact trusted proxy hop count is not configured, Express may see an internal HTTP connection and emit the cookie without Secure. No HSTS header was found in the inspected application server; the external ingress configuration was not available for verification.

### Impact

A production deployment with TLS termination but missing/mismatched proxy configuration could issue a session-bearing HttpOnly cookie without the Secure attribute. This is a conditional deployment risk, not proof that the current deployment is misconfigured. Incorrectly trusting arbitrary forwarded headers would create a separate spoofing risk.

### Solution

In production, require HTTPS at the trusted ingress and set Secure on the archive cookie unconditionally (with an explicit development-only exception). Configure `RECURSIVE_EARTH_TRUST_PROXY_HOPS` to the exact trusted proxy chain and ensure the application is not directly reachable around that proxy. Set HSTS at the trusted TLS edge after verifying all relevant hostnames/subdomains. Continue deriving `req.secure` and client IP only through the trusted proxy configuration; never trust arbitrary client-supplied forwarded headers.

### Alternative

Terminate TLS directly at the application and keep proxy trust disabled, if the hosting architecture supports that safely.

### Dependencies and security/data implications

Requires verified deployment topology, ingress configuration, environment policy, TLS certificate lifecycle and Owner approval. Do not change production proxy settings based on assumptions. Preserve the narrow cookie path, HttpOnly and SameSite=Lax attributes.

### Verification

Test direct HTTP development, direct HTTPS production, one and multiple trusted proxy hops, missing/mismatched hop count, spoofed X-Forwarded-Proto and X-Forwarded-For, and requests that bypass the ingress. In production mode, assert Secure is always present; untrusted forwarded headers must not affect IP or HTTPS classification. Confirm logout clears the cookie with matching attributes.

**Approval:** production TLS/proxy/security-header configuration changes require explicit Owner approval. No configuration changed.  
**Exact next action:** obtain the actual deployment ingress topology and define the exact trusted-hop and production-cookie policy.

## 5. CORS/CSRF conclusion

No permissive CORS headers or CORS middleware were found in the inspected server. Ordinary API requests require a Bearer header and custom `X-Requested-With`, which are not automatically attached by cross-origin forms; browser cross-origin script requests would require preflight and receive no CORS permission from this server. No Origin/CSRF middleware exists, but the inspected cookie-authenticated path is limited to a read-only GET archive route. The cross-site top-level navigation concern is recorded in RE-143. Reassess CSRF controls before any cookie is accepted by state-changing routes or CORS is enabled.

## 6. Cycle acceptance and preservation

Read-only source/UI review only. No cookies, sessions, credentials, configuration, production ingress, CORS, database, backups, permissions, canonical roots or protected descendants changed. No browser integration tests or live HTTP tests were run.

RE-143 and RE-144 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Positive controls are recorded separately from unresolved hardening gaps.

**Next cycle:** Cycle 104 — inspect production-build and runtime security headers, archive file inclusion/exclusion and deployment ingress assumptions; verify that secret files and runtime state cannot enter project exports. No archive generation or deployment.
