# Content Security Policy and Client-Side XSS Surface Audit

**Cycle:** 161  
**Scope:** server/browser security headers, HTML entry point, React dynamic text rendering and client-side injection sinks.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only inspection of server security middleware, index.html and representative React entry/desktop components; repository code-search queries for common unsafe HTML APIs. No payload was injected and no browser session was attacked.

## Finding RE-248 — no Content-Security-Policy is configured for the application

### Evidence

- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b, lines 270–280, sets X-Content-Type-Options, Referrer-Policy, Permissions-Policy and API no-store headers; no Content-Security-Policy or report-only header is set.
- No CSP header or policy was found in the inspected index.html, Vite configuration, Netlify configuration or _headers files. No netlify.toml or _headers file was found at the inspected repository paths.
- index.html blob c59ec9c3951fdbbefbd19627c090c61cd5bff24c contains the root div and an external Vite module script, plus Google Fonts stylesheet/preconnect; it has no CSP meta element or inline application script.
- The inspected SystemApps.tsx renders audit details as React text nodes ({log.details}), which React escapes by default. No dangerouslySetInnerHTML, innerHTML, DOMParser, eval or new Function usage was found in the inspected App/Desktop/Owner components; GitHub searches for common unsafe HTML APIs returned no matching files.
- The SPA bearer token is held in module memory by src/lib/api.ts, not localStorage/sessionStorage. It remains accessible to JavaScript while the application is running, so CSP is an important defense-in-depth control against script injection.
- No XSS payload or exploitable sink was demonstrated. The inspected files are representative, not a full browser/runtime penetration test.

### Root cause

The server security middleware has several response headers but no Content-Security-Policy. The application therefore lacks a browser-enforced script/resource execution allowlist that could limit the impact of an injection flaw elsewhere in the UI or in future code.

### Impact

If a script-injection flaw is introduced or discovered in a component that renders user-controlled content, a malicious script could execute in the application origin and access the in-memory bearer token and authenticated API capabilities. CSP would not eliminate XSS, but a strict policy can block many inline/eval and untrusted-origin script execution paths. No actual XSS was found in the inspected components.

### Preferred remediation

1. Inventory every production script, style, font, image, connect, worker, frame and media origin from the built application and configured integrations.
2. Deploy Content-Security-Policy-Report-Only first with a restricted report collector or local report capture; review violations and compatibility without blocking production.
3. Define an environment-specific policy:
   - production script-src limited to self and explicit nonce/hash sources; no unsafe-inline or unsafe-eval;
   - style-src self plus the required Google Fonts stylesheet origin, using nonce/hash where inline styles are necessary;
   - font-src self plus fonts.gstatic.com;
   - connect-src self plus explicitly required API/Supabase/AI origins;
   - img-src self/data/blob and only required remote image origins;
   - object-src none; base-uri self; form-action self; frame-ancestors none or an explicitly approved embedding origin.
4. Generate a per-response nonce where needed and ensure every allowed inline script/style is bound to it. Prefer external scripts and static hashes where practical.
5. Use a separate development policy for Vite HMR/WebSocket requirements; do not weaken the production policy to accommodate development.
6. Enforce the reviewed policy in server middleware and any production hosting/CDN header configuration; ensure one authoritative policy is not accidentally overwritten by another.
7. Keep React text rendering for audit/error/user content. If rich text/Markdown is introduced, use a maintained sanitizer and an explicit safe renderer; never introduce dangerouslySetInnerHTML with raw user/audit content.
8. Add automated tests that assert CSP on HTML responses and verify allowed origins/nonce behavior.

### Alternative

If a strict CSP cannot be safely enforced immediately, deploy a carefully reviewed report-only policy, remove any newly discovered unsafe sinks, and add X-Frame-Options: DENY as a legacy frame protection while CSP is being validated. Report-only is monitoring, not a security barrier, and must not be labelled as enforced protection.

## Verification

- Build production output and enumerate every external script/style/font/connect/image/worker/frame origin.
- Browser tests verify legitimate login, Owner archive confirmation, Supabase/AI requests, local fonts/images and application modules work under the policy.
- Inject harmless sentinel XSS strings into display-only audit/error/profile fields in a disposable environment; verify React renders them as text and CSP blocks inline script execution.
- Assert no unsafe-inline/unsafe-eval in production script-src; test nonce rotation and rejection of missing/incorrect nonce.
- Verify CSP header is present on HTML routes and cannot be bypassed by error/static fallback.
- Run separate Vite development tests with its explicit development policy; ensure production policy is not relaxed.
- Confirm in-memory token is not written to persistent browser storage and no raw token appears in violation reports.

## Approval and status

**Owner approval required:** CSP policy/origins, report collector, frame policy, production header configuration and any third-party resource changes.

**Status:** absence of CSP confirmed in inspected server/HTML/hosting files; representative React text rendering is escaped; no unsafe sink or actual XSS demonstrated; preferred/alternative remediation designed; no source changes; no browser payload test; not independently verified.

**Exact next action:** Owner review of the CSP origin inventory and report-only policy. After approval, run browser compatibility tests in a disposable staging environment before enforcing production CSP.
