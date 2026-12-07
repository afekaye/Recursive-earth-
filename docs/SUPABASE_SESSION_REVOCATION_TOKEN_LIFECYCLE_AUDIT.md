# Recursive Earth — Supabase Session Revocation and Token Lifecycle Audit

**Cycle:** 75  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only auth flow inspection. No live token, login, logout or Supabase session was used.

## 1. Evidence inspected
- `server/security.ts`, blob `56a6032d9ed2dad5121737139d649e19261c70ae`: custom HMAC session token with 12-hour expiry; signature checked using timingSafeEqual; payload UID and expiry checked.
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`: `requireAuth()` around lines 123–190; custom-token path checks `store.isSessionRevoked(payload.sid)`; Supabase fallback verifies token and assigns `req.sessionId = sb_{sbIdentity.authUserId}` but does not call `isSessionRevoked()`.
- `server/supabaseSync.ts`, blob `5f69a4d45e490a9fe3b1f8289e4c3bf438cee363`: `verifySupabaseAccessToken()` around line 150 calls `sb.auth.getUser(token)` and returns only authUserId and email; it does not return a Supabase session identifier.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`: `revokeSession(sid)` records an ID; `isSessionRevoked(sid)` checks it.

## 2. RE-083 — Supabase Auth fallback does not consult the local session-revocation list

### Root cause and evidence
The custom HMAC token path checks `isSessionRevoked(payload.sid)` before accepting the request. The Supabase JWT fallback path calls `verifySupabaseAccessToken(token)`, resolves the user, assigns `req.sessionId = sb_{sbIdentity.authUserId}` and calls next() without checking the revocation list.

The logout route calls `store.revokeSession(req.sessionId)` for either session type. Therefore a Supabase-authenticated logout records a value in revoked_session_ids, but the fallback path does not consult that value on subsequent requests. The JWT may remain accepted until Supabase rejects/expires it.

### Impact
Logout/revocation semantics differ by authentication mode. A user may be told logout succeeded while a still-valid Supabase access JWT continues to authenticate requests. This is a confirmed code-path gap, not an observed compromise.

### Important correction constraint
Do not simply add `isSessionRevoked(sb_{authUserId})` without changing the identifier: authUserId is a user identity, not a unique login session. That naive patch could block every future session for the same user after one logout.

### Solution
- Extend the verified Supabase identity result to include a stable session identifier (prefer the verified JWT `session_id` claim, or a provider-supported revocation identifier), not merely user ID.
- Obtain that identifier only from a token whose signature/claims have been successfully verified by Supabase; do not trust an unverified decoded claim.
- Assign a namespaced session ID based on the verified session identifier.
- Check the local revocation index in the Supabase fallback path before accepting the request.
- Make logout revocation durable and idempotent (RE-081/RE-060); return success only after durable revocation commit.
- If a stable session ID cannot be verified, use a provider-supported sign-out/revocation mechanism or reject the fallback for routes requiring revocable sessions; do not pretend user ID is a session ID.

### Alternative
Use a dedicated server-side session table keyed by Supabase session ID with expiry and revocation state, plus a provider sign-out/revoke operation where supported. This requires separate schema/provider approval.

### Dependencies/security/data implications
Supabase JWT claim contract, verified identity adapter, durable revocation store, expiry/retention policy and cross-auth-mode tests. Never log bearer JWTs or store raw tokens. Keep user identity separate from session identity.

### Verification
1. Create two independent Supabase sessions for the same user in a disposable test project.
2. Authenticate both and confirm distinct stable session IDs.
3. Logout/revoke one; verify only that session is rejected after restart.
4. Verify the second session remains valid.
5. Replay the revoked JWT; require 401.
6. Simulate persistence failure; logout must not claim durable revocation.
7. Verify expired and malformed JWTs remain rejected.
8. Test custom HMAC and Supabase session paths with identical revocation semantics.

**Approval:** production auth/provider/schema changes require explicit Owner approval. No change made.  
**Exact next action:** define the verified Supabase session-ID extraction contract and add disposable integration tests; do not use live credentials or tokens.

## 3. RE-084 — Ephemeral signing key fallback invalidates custom sessions on process restart

### Root cause and evidence
`server/security.ts` creates `EPHEMERAL_SIGNING_KEY = crypto.randomBytes(32).toString('hex')` at process startup. `getSigningKey()` uses `process.env.SESSION_SECRET || EPHEMERAL_SIGNING_KEY`. If SESSION_SECRET is absent, custom HMAC session tokens become unverifiable after every process restart.

### Impact
This is fail-closed from a token-forgery perspective, but it causes all custom sessions to expire on restart and can appear as unexpected login loss. It also makes multi-layer operation impossible if each process has a different ephemeral key.

### Solution
Require a stable high-entropy SESSION_SECRET in production and fail startup/readiness if it is absent. Keep ephemeral fallback only for explicitly identified local development/test mode. For multi-layer deployment, securely provision the same secret through the approved secret manager with rotation/version policy; do not commit it to source or replicate it through ordinary application data.

### Alternative
Use asymmetric token signing with a managed key service and key IDs/rotation; more operational complexity, but avoids distributing a shared HMAC secret.

### Dependencies/security/data implications
Deployment environment classification, secret manager, rotation and overlap policy, readiness check, secure backup/restore and multi-node key provisioning.

### Verification
- Production mode without SESSION_SECRET fails readiness/startup safely.
- Development/test mode may use ephemeral key with clear warning.
- Stable configured key preserves sessions across restart.
- Key rotation invalidates/revalidates tokens according to documented overlap policy.
- Distinct layer instances validate the same approved key version without logging or exposing it.

**Approval:** production configuration/secret management changes require explicit Owner approval. No environment variables or secrets were changed.  
**Exact next action:** inventory deployment modes and confirm whether SESSION_SECRET is set through approved configuration; do not reveal or log its value.

## 4. Cycle acceptance and preservation

Read-only source review only. No live Supabase auth calls, tokens, logins, logout, sessions, secrets or user data used. No tests run. No source, configuration, database, permissions, backups, canonical roots or protected descendants changed.

RE-083 and RE-084 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. RE-081 remains open as a related durable-revocation issue.

**Next cycle:** Cycle 76 — inspect rate limiting, claim/login anomaly handling and security-incident persistence; verify whether authentication failures and rate-limit state survive restart safely.
