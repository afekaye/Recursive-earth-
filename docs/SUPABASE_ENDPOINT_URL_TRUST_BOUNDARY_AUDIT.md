# External URL, Navigation Sink and Supabase Endpoint Validation Audit

**Cycle:** 162  
**Scope:** client external links/navigation sinks, blob-download URLs, script integrity URL parsing and server-side Supabase endpoint validation.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only inspection of all 35 TypeScript/TSX files under src plus server-side Supabase URL code. No URL was opened, no external navigation executed and no Supabase request was made.

## Client navigation review — no unsafe external-link sink found in inspected source

- No window.open, location.assign/replace, user-controlled window.location.href, target=_blank or external anchor href was found in the inspected src TypeScript/TSX files.
- ProjectArchiveDownloadGate and OwnerAuthorityView create blob URLs from locally received Blob objects, assign them to a programmatically created anchor and revoke the object URL. These are local download flows, not user-supplied navigation URLs.
- ReverseEngineeringView uses FileReader.readAsDataURL for image uploads; the inspected code validates image MIME prefix but the user-facing text claims PNG/JPEG/WebP only. This is a separate file-type validation consideration, not an external navigation sink.
- clientIntegrityGuard parses injected script src values with URL() and reports non-same-origin script elements, but it is telemetry-only; it does not block the script. CSP is absent (RE-248), so this monitor is not a preventive control.
- src/lib/supabaseCheck.ts normalizes a server-configured URL. This is the significant URL trust boundary identified below.

## Finding RE-249 — server-side Supabase verifier can send the service-role key to an arbitrary configured host

### Evidence

- src/lib/supabaseCheck.ts blob b4d10361ddb952fb91d4751bc968cf6501a5c78f, lines 22–35: normalizeSupabaseProjectUrl() accepts any syntactically valid URL. If hostname ends with .supabase.co it returns parsed.origin; otherwise it returns parsed.toString() with trailing slashes removed. It does not require https, restrict the host to the expected project, reject URL credentials/query/fragment, or enforce a self-hosted endpoint allowlist.
- Lines 44–68: verifySupabaseReadWrite() reads SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from server environment, then passes both directly to createClient(supabaseUrl, serviceRoleKey).
- Lines 84–100: the client sends read-only queries to live schema tables using that service-role credential.
- Lines 111–119: verifySupabaseRlsProtection() uses the same normalized URL with the anon key.
- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b, lines 1586–1605: the Owner Supabase verification route calls verifySupabaseReadWrite() directly; it does not call inspectSupabaseUrlShape() or enforce isSupabaseCoHost/protocolHttps before the client is created.
- inspectSupabaseUrlShape() reports protocolHttps, isSupabaseCoHost, isDashboardUrl and hasExtraPath, but verifySupabaseReadWrite() does not consume or enforce those flags.
- No environment values were read and no external request was made. The finding concerns unsafe acceptance of configuration, not a demonstrated misconfigured live endpoint.

### Root cause

URL syntax parsing is treated as endpoint validation. The helper accepts arbitrary hosts and schemes, while the privileged client is initialized with the service-role key before the URL shape report is used as a gate. A valid but unintended URL can therefore receive privileged credentials.

### Impact

If SUPABASE_URL is misconfigured, altered or compromised to an attacker-controlled HTTPS/HTTP host, the verifier may send the service-role key as the Supabase client authorization credential to that host. Even though the current probe is read-only, the credential itself is highly privileged and its disclosure can enable unauthorized database access. This is a high-severity configuration trust-boundary risk; no live secret was accessed or sent.

### Preferred remediation

1. Validate SUPABASE_URL before reading/using the service-role key:
   - require https: in production;
   - reject username/password, query, fragment and unexpected path;
   - require exact expected Supabase project host or an explicit Owner-approved self-hosted endpoint allowlist;
   - reject dashboard hosts and lookalike suffixes.
2. Do not use hostname.endsWith('.supabase.co') as the sole trust check. Compare normalized hostname against the exact configured project reference/approved allowlist.
3. Make URL validation return a typed trusted endpoint result. createClient() must accept only this validated result, not a raw string.
4. Ensure verifySupabaseReadWrite() and verifySupabaseRlsProtection() both use the same strict validator before constructing any client.
5. Fail closed with a generic configuration error before loading or transmitting service-role key material.
6. Do not automatically follow redirects to another host. If the client/library follows redirects, verify and constrain redirect behavior or use an approved direct endpoint.
7. Keep self-hosted Supabase support only through an explicit Owner-approved endpoint allowlist with HTTPS and certificate validation.
8. Add tests proving a malicious URL never causes createClient/fetch to be invoked with the service-role key.

### Alternative

If arbitrary self-hosted Supabase endpoints must be supported, require a signed/Owner-managed allowlist of exact HTTPS origins, with an explicit approval workflow and audit event when an endpoint is added. No wildcard host suffixes.

## Verification

- Unit-test accepted exact project URL and approved self-hosted origin.
- Reject http://, ftp://, file://, javascript:, dashboard URLs, attacker.supabase.co, arbitrary public hosts, URL userinfo, query/fragment, unexpected path, trailing dot, punycode lookalikes, encoded host confusion and malformed values.
- Mock createClient/fetch and assert rejected URLs cause zero client construction/network requests and the service-role key is never passed.
- Test environment mutation after startup; endpoint validation must be immutable or revalidated before privileged use.
- Test HTTPS proxy/redirect behavior and prevent credential forwarding to a different origin.
- Preserve read-only verification behavior; do not perform any live DB writes or cleanup.

## Approval and status

**Owner approval required:** exact Supabase host allowlist, self-hosted endpoint policy, HTTPS requirement and any environment/configuration changes.

**Status:** client navigation scan found no user-controlled external anchor/window navigation sink in inspected source; local blob downloads are used. RE-249 URL trust weakness confirmed by static dataflow; no real secret/request sent; remediation/alternative designed; no source/config/database changes; no runtime tests; not independently verified.

**Exact next action:** Owner confirmation of the exact allowed Supabase endpoint(s). After approval, implement pure URL validation tests and a mocked no-network test proving invalid URLs cannot receive the service-role key.

## Cycle 163 revalidation — the unsafe URL policy is shared by the primary Supabase client factory

A wider server-side client inventory confirms RE-249 is not isolated to the read/write verification helper:

- server/security.ts blob 56a6032d9ed2dad5121737139d649e19261c70ae, lines 81–97, defines getNormalizedSupabaseUrl() with the same behavior: any syntactically valid URL is accepted; .supabase.co hosts are reduced to origin, all other hosts are returned as full URL, and HTTPS/exact project host/userinfo/query/fragment are not enforced.
- Lines 99–115 pass that normalized URL and SUPABASE_SERVICE_ROLE_KEY to createClient() in getSupabaseAdmin().
- Lines 118–129 use the same URL for getSupabaseAnon().
- server/supabaseSync.ts blob 5f69a4d45e490a9fe3b1f8289e4c3bf438cee363 obtains its admin client from getSupabaseAdmin() for schema status, profile/sector/policy/experiment/audit synchronization and verifySupabaseAccessToken(). Therefore a wrong endpoint can receive the service-role key and, in auth verification, a user's supplied Supabase access token.
- server/supabaseBridge.ts blob e0262457e7831f35c006178b128b34ae54e23cb2 receives an already-created AdminClient; it does not create or validate the endpoint itself.
- The legacy root supabaseCheck.ts and supabaseSync.ts also use the permissive URL helper/admin factory, but the active server imports the newer src/lib/supabaseCheck.ts and server/supabaseSync.ts paths.

**Conclusion:** one central strict endpoint validator must gate every client factory, including getSupabaseAdmin(), getSupabaseAnon(), verifySupabaseReadWrite() and verifySupabaseRlsProtection(). A wrapper-only fix to src/lib/supabaseCheck.ts would leave auth, sync and diagnostics exposed. This expands the affected call graph of RE-249 but is the same root cause and is not assigned a second finding ID or counted as a new issue. No env values, keys or network calls were used.
