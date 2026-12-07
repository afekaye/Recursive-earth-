# Session Revocation, Expiration and Current-Identity Authorization Audit

**Cycle:** 173  
**Scope:** local HMAC session expiry/revocation, Supabase access-token fallback, logout behavior, current-role lookup and revoked-session storage growth.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `server/security.ts`, `server/supabaseSync.ts`, `server/store.ts`, and `server.ts` auth/logout middleware. No sign-in, logout, token issuance, token replay, session revocation, account change, environment read or production request was performed.

## Positive controls confirmed

- Recursive Earth HMAC session tokens have a 12-hour expiry and are verified with HMAC-SHA256 and timing-safe signature comparison.
- Local-token authorization checks the revoked session ID, then resolves the current user from the current store by user ID. It does not trust the token's embedded role as the source of current authorization.
- Current suspended state is denied; Owner-only middleware checks the current stored role. This means a local token does not retain Owner permissions after the stored account role is changed.
- Logout revokes the session ID and clears the Owner archive cookie.
- Supabase access tokens are verified server-side using `sb.auth.getUser(token)`; the code does not trust a client-supplied email alone.

## Finding RE-266 — Supabase access-token fallback bypasses the local session-revocation check

**Root cause:** `requireAuth()` first tries the Recursive Earth HMAC token. If that fails, it verifies the supplied token with Supabase and maps the verified email to a current local user. In that fallback branch it sets `req.sessionId = sb_<authUserId>`, but it does not call `store.isSessionRevoked()` for that identifier. The logout route calls `store.revokeSession(req.sessionId)`, but a subsequent request with the same still-valid Supabase access JWT enters the fallback branch again and is accepted without checking the recorded revocation.

**Impact/evidence:** logout of a request authenticated by a direct Supabase access JWT does not locally revoke that token. This can leave the same Supabase JWT usable against Recursive Earth endpoints until Supabase rejects/expires it, including Owner-only routes if the verified Supabase email maps to the current Owner. The standard first-party login flow exchanges Supabase identity for a Recursive Earth HMAC token, but the middleware still accepts direct Supabase JWTs as an alternate bearer credential. This is a confirmed static control-flow defect; no token was submitted or replayed.

**Preferred solution:** define one explicit session identity contract for Supabase fallback. After server-side Supabase verification, derive a stable per-session identifier (not merely the user ID), check it against local revocation state before authorizing, and revoke the same identifier on logout. Preserve token expiry and current local-user/role lookup. If a reliable per-session identifier cannot be obtained, stop accepting raw Supabase access JWTs at protected endpoints and allow them only at the explicit login/exchange boundary, after an approved migration plan.

**Alternative:** use a supported server-side Supabase Auth session-revocation operation and verify its effect before returning logout success, while retaining a local denylist as defense in depth. Do not assume that recording `sb_<authUserId>` is effective without checking it on every fallback request.

**Dependencies/resources:** Owner approval for the authentication compatibility contract; Supabase session identifier/revocation semantics; isolated Supabase Auth mock; migration/compatibility plan for any existing clients that send raw Supabase JWTs.

**Security/data implications:** preserve current account mapping, Owner authority and user permissions. Do not invalidate every session for an account accidentally when the intended behavior is single-session logout. Do not weaken Supabase verification or trust unverified JWT claims. No database or Supabase configuration change is authorized.

**Verification criteria:** issue two distinct Supabase sessions for one test user; logout one and prove only the intended session is rejected (or all sessions only if explicit policy says so); replay the logged-out token against normal and Owner-only routes and confirm rejection before handler execution; prove a second valid session remains usable under single-session policy; test revoked-token behavior after process restart; confirm local HMAC token revocation and current-role checks remain correct; independent review of middleware branches.

**Approval/status:** authentication behavior change requires explicit Owner approval. Inspected; bypass confirmed statically; preferred and alternative solutions designed; no source/auth/database changes or runtime tests; not independently verified.

## Finding RE-267 — revoked-session identifiers accumulate without expiry or compaction

**Root cause:** state stores `revoked_session_ids` as a string array. `revokeSession()` appends a session identifier and no expiry timestamp, maximum size, or cleanup path was found. Recursive Earth HMAC tokens expire after 12 hours, but the revocation record does not retain that expiry.

**Impact/evidence:** every logout can permanently increase the state array and the serialized state size. Over long operation this creates avoidable memory, persistence, startup parsing and membership-check costs. The issue is cumulative rather than an immediate authorization bypass.

**Preferred solution:** migrate new revocation records to structured tombstones containing session ID, revoked-at time and token-expiry time. Retain each tombstone until the maximum possible token lifetime plus clock-skew margin has elapsed; then compact only expired tombstones. Preserve all legacy string entries until a safe migration rule proves they can no longer represent valid tokens. For Supabase sessions, use the actual session expiry/identifier rather than assuming the 12-hour local-token lifetime.

**Alternative:** maintain a bounded external revocation store with TTL and durable replication, but this adds infrastructure and must not become a single point of failure. A hard cap that drops old active revocations is not acceptable.

**Dependencies/resources:** Owner-approved state migration; compatibility reader for existing string-array entries; defined maximum token lifetime and clock skew; persistence and restart tests.

**Security/data implications:** never prune a revocation while its token could still be accepted. Preserve all existing revoked identifiers during migration. No state file was modified.

**Verification criteria:** migration preserves every existing revocation; new entries include valid timestamps; entries are retained through token expiry plus skew; expired tombstones compact safely; active/revoked tokens behave correctly across restart; large-volume synthetic logout tests show bounded state growth; no active revocation is lost.

**Approval/status:** state schema/compaction change requires Owner approval. Inspected; unbounded accumulation confirmed statically; solution and alternative designed; no code/state changes or runtime tests; not independently verified.

## Revalidation — persistence confirmation on logout (existing RE-160)

`store.revokeSession()` calls `persistToDisk()`, whose return type is void and which records write failures in `lastPersistError` rather than propagating a success/failure result. The logout route responds `{ ok: true }` without confirming durable persistence. If disk persistence fails, in-memory revocation may be lost on restart and the local token could become valid again until expiry. This is a session-specific revalidation of existing RE-160, not a new finding ID. The existing remedy remains: require an explicit durable commit result before reporting logout success, and test primary/last-good write failures and restart behavior. No disk failure was induced.

## Remediation register and cycle acceptance

- RE-266: inspected; Supabase fallback revocation bypass confirmed statically; Owner approval required for auth compatibility change.
- RE-267: inspected; unbounded revocation tombstone accumulation confirmed statically; Owner approval required for state migration/compaction.
- RE-160: revalidated; logout does not confirm durable persistence before returning success; no duplicate issue ID.
- Positive local HMAC expiry, current-user role lookup, suspended-user denial, server-side Supabase identity verification and archive-cookie clearing are preserved.
- No sign-in, logout, token replay, session mutation, database/Supabase action or runtime test occurred.
- **Exact next action:** Cycle 174 — inspect Owner role-change, suspension and permission-revocation flows for session invalidation consistency across all active local and Supabase-authenticated sessions. Read-only; do not modify users, roles or permissions.
- **Meaningful cycles completed:** 114
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** two distinct session lifecycle findings have root causes, evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria; the persistence issue is correctly treated as revalidation of an existing finding.
