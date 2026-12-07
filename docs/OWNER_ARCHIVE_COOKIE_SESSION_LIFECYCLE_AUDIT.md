# Owner Archive Cookie Issuance, Login/Logout and Session Revocation Lifecycle Audit

**Cycle:** 160  
**Scope:** local and Supabase login, application token issuance, archive cookie duplication/attributes, logout, revocation and proxy/TLS handling.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473; PR #33 Draft head 10257a9be088905968bbc89062aea0d87f4677ce.  
**Method:** read-only source inspection. No sign-in/out was performed, no cookie was issued, and no live session or secret was accessed.

## Lifecycle findings and positive controls

### Local login
- main server.ts creates a 12-hour HMAC application token, sets re_archive_session for Owner only, clears it for non-Owners, and returns the same token in JSON.
- PR #33 routes local login through issueApplicationSession(), which persists the token fingerprint/session record before returning the token.
- src/lib/api.ts stores the bearer token only in module memory; it does not use localStorage or sessionStorage. This is a positive persistence-minimization control.
- The same application token is returned to JavaScript for Bearer API calls and also placed in the HttpOnly archive cookie for direct browser navigation. HttpOnly therefore protects the cookie copy from direct script reads, but does not make the token secret from JavaScript because the same value is present in the login response and memory.

### Supabase login
- PR #33 verifies the Supabase access token, revokes the temporary upstream login session before issuing the Recursive Earth session, resolves the verified Auth UUID to the internal identity, then issues a local application session.
- It does not return or persist Supabase access/refresh tokens. This is a positive control.
- Owner receives the same local application token in JSON and archive cookie; non-Owner clears the archive cookie.

### Logout and revocation
- main logout revokes the legacy store session and clears the archive cookie.
- PR #33 logout first calls sessionPersistence.revoke(); if that fails, it returns 503 and does not claim sign-out. For Supabase-backed sessions it also revokes the external session through the dedicated repository.
- PR #33 then calls store.revokeSession(req.sessionId) without checking the result, clears the cookie and returns success. This is a revalidation of the existing competing-authority issue, not a new finding.
- The custom project-archive route still checks the legacy store revocation list rather than sessionPersistence.authorize(); the R-005 acceptance tests added in Cycle 158 must prove that a repository-only revocation cannot be bypassed.

## Finding RE-247 — Secure cookie attribute is conditional on req.secure, but no trusted-proxy configuration is present

### Evidence

- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b, lines 99–113: setArchiveSessionCookie() adds Secure only when req.secure is true. Its comment says req.secure respects only an explicitly configured Express proxy chain.
- The inspected main server.ts conditionally configures app.set('trust proxy', trustedProxyHops) from RECURSIVE_EARTH_TRUST_PROXY_HOPS when the value is an integer from 1 to 3; the environment default is 0, which disables proxy trust.
- The server starts with app.listen(PORT, '0.0.0.0') (around lines 3070–3085), using the normal HTTP Express listener. When TLS terminates at an upstream reverse proxy, Express will see an HTTP connection unless a trusted proxy chain is explicitly configured.
- If RECURSIVE_EARTH_TRUST_PROXY_HOPS is unset/0/invalid in an HTTPS-terminated deployment, req.secure remains false and the 12-hour HttpOnly archive cookie is issued without Secure. The code provides a configuration path, but no production startup validation requires the correct hop count.
- If the app is intentionally accessed over plain HTTP, Secure is also absent; no production-only guard was found to prevent issuing the archive cookie over an unencrypted connection.
- No production topology or TLS proxy was changed or tested in this audit.

### Root cause

Cookie security depends on Express's view of the request scheme. A trusted proxy chain can be configured through RECURSIVE_EARTH_TRUST_PROXY_HOPS (1–3), but it defaults to disabled and there is no production startup validation that requires the correct setting when TLS terminates upstream.

### Impact

If deployed behind a TLS-terminating proxy without trusted-proxy configuration, the Owner's 12-hour application session cookie may be transmitted over downstream HTTP without the Secure attribute. On an untrusted network, that increases interception risk. This is deployment-dependent; no production cookie was observed.

### Preferred remediation

1. Establish the actual deployment topology and TLS termination point before changing configuration.
2. If behind a reverse proxy, configure Express trust proxy only for the exact trusted proxy IP/CIDR or hop count; never trust arbitrary client-supplied X-Forwarded-Proto.
3. In production, refuse to issue the archive cookie unless the request is verified HTTPS through a trusted direct TLS connection or trusted proxy chain.
4. Keep HttpOnly, narrow Path, SameSite policy and 12-hour maximum lifetime; consider a shorter, scoped, one-time archive capability instead of duplicating the full application bearer token.
5. If running in local development over HTTP, either disable the archive cookie flow or display a clear development-only warning and restrict network exposure; do not silently treat HTTP as production-safe.
6. Apply equivalent Secure handling to cookie clearing for consistent behavior.

### Alternative

Terminate TLS directly at the Node server and use an HTTPS server with no proxy trust. This changes deployment architecture and requires Owner approval, certificate lifecycle and platform support.

## Token duplication design consideration (not a new finding)

The token is held in memory by the SPA and also copied into the Owner-only HttpOnly cookie. The memory-only storage avoids persistence in localStorage/sessionStorage, but the same value is available to JavaScript for Bearer requests. A future hardening option is a short-lived, single-use, archive-only capability cookie that is never returned in JSON and cannot authorize other API routes. It must remain bound to the authoritative Owner session and be protected by the CSRF controls in RE-246. This is a design improvement, not a confirmed independent vulnerability in this cycle.

## Verification

- Unit tests for local and Supabase login: same local token fingerprint stored before response, Owner cookie set, non-Owner cookie cleared, upstream Supabase temporary session revoked, no refresh/access token returned.
- Logout tests: sessionPersistence revocation failure returns 503 and keeps session blocked; external revocation failure does not claim success; cookie clears only after authoritative revocation.
- Test legacy store revocation failure with dedicated SessionRepository revoked; archive route must still reject (R-005).
- Test HTTPS direct, trusted proxy HTTPS, untrusted forwarded-proto spoof, plain HTTP development and production. Secure must be set only for verified HTTPS; production cookie issuance must fail closed otherwise.
- Test cookie Path/HttpOnly/SameSite/Max-Age and deletion attributes.
- Verify no token in localStorage/sessionStorage and no raw Supabase access/refresh token in responses, audit events or logs.
- Verify the archive-only capability alternative, if approved, cannot authorize any other API route and expires/is consumed once.

## Approval and status

**Owner approval required:** trusted proxy configuration, production HTTPS policy, cookie behavior, session token/capability model and any deployment changes.

**Status:** lifecycle inspected; positive controls confirmed; RE-247 conditional Secure-cookie configuration gap identified; token duplication classified as design consideration; R-005 revalidated; no login/logout/cookie/secret operation performed; no code changes; no runtime tests; not independently verified.

**Exact next action:** Owner confirmation of deployment TLS/proxy topology and archive-cookie policy. After approval, add proxy-spoof/HTTPS tests and ensure Secure is enforced in production before changing live configuration.
