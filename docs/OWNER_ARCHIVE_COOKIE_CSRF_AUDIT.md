# Owner Project Archive Cookie and CSRF Boundary Audit

**Cycle:** 159  
**Scope:** archive-download cookie attributes/lifetime, direct browser navigation, cross-site request handling and CSRF controls.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only cookie/middleware/route inspection. No cookie was issued, no browser request was made and no archive was generated.

## Positive controls

- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b, lines 78–120:
  - cookie name is re_archive_session;
  - cookie is HttpOnly;
  - SameSite=Lax;
  - Path is restricted to /api/owner/project-archive;
  - Max-Age is 12 hours;
  - Secure is set when req.secure is true, and the comment correctly warns not to trust arbitrary X-Forwarded-Proto values.
  - clearing uses the same Path, HttpOnly, SameSite and Max-Age=0.
- server/security.ts blob 56a6032d9ed2dad5121737139d649e19261c70ae, lines 43–49: signed application session tokens expire after 12 hours, matching the cookie Max-Age.
- Global API middleware sets no-store/private and nosniff headers.
- Cookie is issued only for an authenticated Owner on the local/Supabase login paths; non-Owner login clears it.

## Finding RE-246 — SameSite=Lax cookie permits cross-site top-level GET navigation to trigger the Owner archive download

### Evidence

- The archive endpoint is GET /api/owner/project-archive and accepts the re_archive_session cookie when no bearer token is supplied.
- The route determines direct browser navigation by checking that there is no bearer token, no X-Requested-With header, and the Accept header prefers HTML; it then proceeds with cookie authentication if present.
- SameSite=Lax does not send cookies on most cross-site subresource requests, but browsers generally send Lax cookies on top-level cross-site safe-method navigations such as GET.
- The route contains no Origin, Referer or Sec-Fetch-Site validation and no CSRF token/one-time confirmation for cookie-authenticated archive downloads. A search of main server.ts found no CSRF or Sec-Fetch-Site middleware.
- The endpoint returns the full project ZIP as an attachment. Same-origin policy prevents an attacker site from reading the response, but a cross-site top-level navigation may still cause the victim browser to initiate a sensitive download.
- No cross-site request was made and no actual forced download was observed.

### Root cause

The cookie is intentionally usable for direct browser navigation, and the protected resource is served through a GET endpoint. SameSite=Lax is not a complete CSRF defense for top-level GET navigation. There is no request-origin/fetch-metadata check or explicit confirmation step for this sensitive export action.

### Impact

A malicious site could attempt to navigate an authenticated Owner's browser to the archive endpoint and trigger an unsolicited project ZIP download. The attacker cannot directly read the response cross-origin, but the file may be saved to the Owner's device and expose sensitive project/runtime data locally (especially until RE-240 is fixed). Repeated navigations could also create unwanted downloads and resource consumption.

### Preferred remediation

1. Separate archive preparation from download:
   - GET displays an Owner confirmation page with archive scope, exclusions and warning;
   - POST performs the download only with a session-bound CSRF token and a one-time nonce.
2. Validate Origin/Host and Sec-Fetch-Site on cookie-authenticated requests; reject cross-site requests. Treat absent metadata conservatively for the cookie flow.
3. Require same-origin request context and explicit Owner confirmation for the direct browser-download path. Do not rely on X-Requested-With alone.
4. Consider SameSite=Strict for the archive-only cookie if it does not break approved flows; retain HttpOnly, Secure on HTTPS, narrow Path and 12-hour maximum lifetime.
5. Prefer the shared authoritative session validator from R-005; the cookie route must not implement a separate revocation check.
6. Keep no-store/private and nosniff response headers.
7. Add per-Owner rate limiting and a short-lived, one-use download authorization bound to the Owner session, archive hash and request origin.
8. Keep the endpoint GET only for non-sensitive confirmation/status; use POST for the actual archive transfer if browser compatibility allows.

### Alternative

If direct GET download must remain, reject cookie-authenticated requests when Sec-Fetch-Site is cross-site and require a same-origin confirmation page to create a short-lived one-time nonce. Keep bearer-authenticated API calls separate and do not treat a cookie-only cross-site navigation as authorized.

## Verification

- Browser automation tests with same-origin link, external top-level navigation, cross-site iframe/image, form GET/POST, missing Origin, forged Origin and missing/forged Sec-Fetch-Site.
- Assert cross-site cookie navigation cannot initiate archive generation/download.
- Assert same-origin confirmed Owner download succeeds and non-Owner/unauthenticated requests fail.
- Verify CSRF token is session-bound, one-use, expires quickly and cannot be replayed by another Owner session.
- Verify cookie attributes: HttpOnly, Secure on HTTPS, intended SameSite, exact Path and Max-Age; clear cookie attributes match.
- Verify global no-store/private and nosniff headers.
- Confirm revoked/expired local and Supabase sessions are rejected by the authoritative session repository (R-005).
- No test should generate an archive from the live project; use a disposable stub response.

## Approval and status

**Owner approval required:** archive confirmation UX, CSRF token flow, Origin/Fetch Metadata policy, SameSite changes and endpoint method changes.

**Status:** cookie attributes and 12-hour lifetime inspected; positive controls confirmed; conditional cross-site forced-download path identified; no actual download/CSRF request made; preferred/alternative remediation designed; no source change; no runtime test; not independently verified.

**Exact next action:** Owner review of the two-step confirmation/POST CSRF design. After approval, implement browser automation tests in a disposable environment before enabling the new download flow.
