# Recursive Earth — Session Token Transport, Query Logging and Revocation Audit

**Cycle:** 115  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source and prior-audit review. No login/logout, live session, token, cookie, production request or proxy configuration was used.

## 1. Evidence inspected

- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`:
  - ordinary `requireAuth` reads only `Authorization: Bearer`; it does not accept tokens in query strings or general cookies;
  - project archive handler prefers a Bearer header and reads the archive cookie only when no Bearer header is present;
  - archive cookie is used only for the Owner project-archive GET route;
  - invalid-token, non-Owner, failed Owner-claim, failed login, protected-path and API-enumeration incident callsites pass `req.originalUrl` into persistent security incidents; non-Owner Owner-route denial details also interpolate `req.originalUrl`;
  - logout calls `store.revokeSession(req.sessionId)`, clears the archive cookie and always returns `{ ok: true }`.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`:
  - `recordSecurityIncident` stores `params.endpoint` and `params.details` without query redaction, then persists the incident and writes an audit event;
  - `revoked_session_ids` is a plain string array; `isSessionRevoked` uses linear `includes`; `revokeSession` appends and calls void `persistToDisk` without returning durable success/failure;
  - no expiry/retention cleanup for revoked IDs was found.
- `server/security.ts`, blob `56a6032d9ed2dad5121737139d649e19261c70ae`:
  - custom session tokens are HMAC-SHA256 signed, have 12-hour expiry, and are not encrypted;
  - payload contains `uid`, `email`, `role`, `sid` and `exp`;
  - verification checks signature and expiry but does not explicitly validate a complete payload schema.
- `src/lib/api.ts`, blob `9af1c2914ab0182128e90ed08d8208b9acaed2b2`: token is held in module memory only, never localStorage/sessionStorage, and attached through the Authorization header.
- Prior findings rechecked:
  - RE-081 durable logout revocation;
  - RE-083 Supabase fallback revocation;
  - RE-084 stable signing key;
  - RE-143 archive cookie cross-site top-level GET behavior;
  - RE-144 production Secure-cookie/proxy trust.

## 2. Positive controls verified

- Ordinary APIs accept Bearer header only; no query-string token acceptance path was found.
- Browser token is module-memory-only and sent in Authorization header; no localStorage/sessionStorage persistence.
- Archive cookie is HttpOnly, SameSite=Lax, host-only, path-limited to `/api/owner/project-archive`, and has a 12-hour Max-Age.
- Archive handler uses Bearer first; cookie is considered only when no Bearer header exists. A supplied invalid Bearer header does not silently fall back to the cookie.
- Custom HMAC token signature is checked with `timingSafeEqual`; expiry is 12 hours; custom-token requests check the local revocation list.
- Login failure and invalid-session responses are generic and do not intentionally return the password or bearer token.
- These controls do not prevent query strings from being copied into security logs.

## 3. RE-190 — Full request URLs with query strings are persisted in security incidents

**Status:** Confirmed in current-main source; unresolved.

### Root cause and evidence

Multiple security incident callsites set `endpoint: req.originalUrl`. Express `originalUrl` includes the query string. `recordSecurityIncident` stores `params.endpoint` verbatim in the persistent `security_incidents` record. Some Owner-route denial details also interpolate the full original URL into audit details.

Affected categories include invalid bearer token, non-Owner Owner-route access, failed Owner claim, failed login, project archive authentication failure, protected path probes and API enumeration.

### Impact

The application does not accept bearer tokens from query parameters, but if a client accidentally sends a password, claim secret, reset code, access token, passphrase or other secret in a URL query, the request target can be written to persistent security incidents and potentially duplicated into audit details. Query strings may also be retained by reverse proxies, browser history and upstream access logs. This creates a credential persistence path even though query authentication is unsupported.

### Solution

Introduce a single `sanitizeRequestTarget` helper:
1. Record only the HTTP method and route path/template by default; omit query strings entirely.
2. If a route requires non-sensitive query diagnostics, allowlist specific parameter names and redact every other value.
3. Never store raw `req.originalUrl`, `req.url`, Referer or full request headers in security incidents/audit events.
4. Apply the helper centrally in `recordSecurityIncident` as a defense-in-depth boundary, not only at individual callsites.
5. Preserve correlation ID, route path, status and incident category for investigations.

### Alternative

Store a route identifier and a keyed hash of the query string for correlation, without storing any query values. Use only if correlation is genuinely needed and the hash cannot be used to recover input.

### Dependencies/security/data implications

Requires a central request-target sanitizer and callsite migration. Do not rewrite historical incident/audit data in this cycle; preserve existing evidence. New incidents must never persist secret-bearing query values.

### Verification

Send synthetic `?token=`, `?access_token=`, `?password=`, `?claim_secret=`, `?passphrase=` and benign query parameters to each incident-producing route. Assert persistent incident/audit fields contain only method/path/route ID and no query values. Assert client error responses remain generic.

**Approval:** security incident schema/logging changes require Owner review.  
**Exact next action:** prepare a central request-target sanitizer and test all `req.originalUrl` callsites.

## 4. RE-191 — Revoked session IDs accumulate without expiry and every authenticated request performs a linear scan

**Status:** Confirmed in current-main source; unresolved performance/security hygiene issue.

### Root cause and evidence

`revoked_session_ids` is an unbounded `string[]`. `revokeSession` appends a session ID and never removes expired entries. `isSessionRevoked` calls `Array.includes`, which is O(n). Custom tokens expire after 12 hours, but the revocation record does not retain an expiry timestamp.

### Impact

Over time the state file grows and every custom-token authentication performs a longer linear scan. This creates avoidable persistence growth and request latency. It also makes safe cleanup impossible because the list does not record when the corresponding token expires.

### Solution

Represent revocations as durable records containing unique `sid`, `revoked_at`, token `expires_at` and reason. Use an indexed Set/Map or dedicated durable index for O(1)-average lookup. Retain each revocation until token expiry plus clock-skew margin; only then may a separately verified maintenance task remove the expired record. Make cleanup idempotent and crash-safe. Keep the durable logout commit requirement from RE-081.

### Alternative

Use a dedicated session/revocation table with a unique session ID and expiry index, subject to explicit database/schema approval. Do not introduce a database migration without Owner approval.

### Dependencies/security/data implications

Requires token expiry to be passed into the revocation record, a versioned state migration, indexed lookup and retention tests. Never prune a revocation while its token could still be accepted. Preserve existing revoked IDs until their safe expiry can be established.

### Verification

Create many synthetic sessions and revocations, measure lookup behavior, and verify revoked tokens remain rejected across restart until expiry. Test duplicate logout, persistence failure, clock skew and cleanup interruption. Assert only expired records are eligible for cleanup and unrelated sessions remain valid.

**Approval:** revocation schema and retention changes require Owner review.  
**Exact next action:** define a durable `RevokedSessionRecord` schema and expiry/lookup policy; no state migration yet.

## 5. RE-192 — Signed session payload contains redundant readable personal/role data

**Status:** Identified; remediation designed.

### Root cause and evidence

`signSessionToken` base64url-encodes a JSON payload containing `email` and `role` in addition to `uid`, `sid` and expiry. HMAC signs but does not encrypt the payload. `requireAuth` resolves the current user by `uid` and uses the current stored role; it does not need the token's email or role fields for authorization.

### Impact

Anyone who obtains a bearer token can decode its payload and read the user's email and role. The bearer token itself is sensitive, but minimizing redundant PII reduces exposure if it is accidentally copied into diagnostics or logs.

### Solution

For a future token version, use the minimum claims required for verification and lookup: user ID, unique session ID, issue time, expiry, issuer and audience. Continue loading current role/permissions from the authoritative store. Support a controlled overlap period for existing tokens and never accept unsigned or weakly signed legacy tokens.

### Alternative

Keep the existing payload but explicitly document it as readable signed data and guarantee that no log, URL, analytics event or client error includes the token.

### Dependencies/security/data implications

Requires a versioned token schema and rolling compatibility policy. Do not invalidate existing sessions or rotate signing keys without Owner approval and a tested re-authentication plan.

### Verification

Decode synthetic tokens and assert only the approved minimal claims are present in the new version. Confirm role changes take effect from the authoritative store and cannot be overridden by token claims. Test version transition, expiry and signature rejection.

**Approval:** token format change requires Owner approval.  
**Exact next action:** design a minimal v2 claim set and backward-compatible verification policy.

## 6. Revalidated existing session findings

- **RE-081 remains unresolved:** `revokeSession` returns void and calls `persistToDisk`; logout always returns success even if durable persistence was not confirmed. After restart, a failed revocation may be lost.
- **RE-083 remains unresolved:** Supabase fallback verifies the provider token, assigns `sb_{authUserId}` as session ID, and does not consult the local revocation list. Logout records that synthetic value but the fallback path does not check it. Do not naively revoke by user ID because that could block every future session.
- **RE-084 remains unresolved:** `getSigningKey` has an ephemeral fallback when `SESSION_SECRET` is absent; production must require a stable high-entropy secret.
- **RE-143 remains unresolved:** the archive cookie's SameSite=Lax behavior can permit a cross-site top-level GET to trigger an Owner archive download; use Bearer-only or a one-time same-origin download grant.
- **RE-144 remains unresolved pending deployment evidence:** `Secure` is added only when `req.secure` is true; actual trusted proxy/TLS topology is unavailable, so production safety is unverified.

## 7. Cycle acceptance and preservation

Read-only source/prior-audit review. No live session, token, login/logout, cookie, proxy setting, request, database, user record, backup, permission, canonical root or protected descendant was accessed or changed. No tests run.

RE-190–192 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Existing RE-081/083/084/143/144 remain open and are not marked resolved.

**Next cycle:** Cycle 116 — inspect authorization freshness, role/permission changes, suspension, descendant access and cross-user data isolation; verify every request uses current server-side permissions rather than stale client/token claims. No user permissions or records changed.
