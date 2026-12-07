# Owner Role, Suspension, Permission and Credential-Change Session Consistency Audit

**Cycle:** 174  
**Scope:** Owner-managed role changes, suspension/reactivation, capability changes, password resets and active-session invalidation.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `updateUserGovernance()`, Owner user-management routes, local HMAC authorization and Supabase fallback. No user, role, permission, password, session or account state was changed; no authentication request was made.

## Positive controls confirmed

- `requireAuth()` resolves a local HMAC token's user ID against current stored state rather than trusting the token's embedded role.
- A currently suspended user is denied; `requireOwner()` checks the current stored role.
- Supabase fallback maps the server-verified identity to the current local user record, so local role/suspension changes are reflected on the next request.
- Capability updates are applied to the current user object returned by the store; routes that check `req.authUser.permissions` see the current values rather than stale permission claims in the token.
- The Original Owner cannot be downgraded through `updateUserGovernance()`.

These controls make role/permission revocation effective while the account remains in its changed state. They do not by themselves invalidate existing sessions.

## Finding RE-268 — password reset and suspension/reactivation do not invalidate existing sessions

**Root cause:** `updateUserGovernance()` can replace a user's password hash and change a non-Owner user's role, including setting `suspended`, but it does not revoke that user's active session IDs or advance a per-user session/authentication version. The HMAC token carries user ID, email, role, session ID and expiry, but no credential-version claim. The current user role is reloaded on each request, so suspension blocks access while active; however, old tokens remain cryptographically valid and can become usable again if the account is later reactivated. A password reset likewise leaves already-issued tokens valid until their 12-hour expiry.

**Impact/evidence:** after a password reset prompted by suspected credential compromise, a previously stolen session can continue to access the account until expiry. A suspended user is blocked during suspension, but a prior token can regain access if the account is restored without session invalidation. Permission removals are immediately enforced by current-state lookup, but the session itself remains active. This is a confirmed static absence of invalidation in the inspected governance flow; no account was changed and no token was replayed.

**Preferred solution:** introduce a per-user `auth_version`/session epoch in durable user state. Include the current version in each newly issued Recursive Earth token and compare it with the current user record on every request. Increment it on password reset, suspension, reactivation, role/security-boundary changes and Owner-directed global session revocation. Require reauthentication after the version changes. Coordinate this with RE-266: raw Supabase JWT fallback must also be bound to a local session/version policy or removed from protected-route authentication after an approved compatibility migration.

**Alternative:** maintain an explicit active-session registry keyed by user ID and session ID, then revoke all active session IDs on password reset, suspension/reactivation or Owner-selected security events. This is more stateful and requires durable issuance/revocation bookkeeping.

**Dependencies/resources:** Owner-approved session invalidation policy; additive local state migration with backward-compatible loading; token issuance and validation updates; Supabase fallback compatibility decision; reauthentication UX; fault-injection tests for durable epoch updates.

**Security/data implications:** incrementing the Owner's own auth version will invalidate the current Owner session and require a controlled reauthentication flow. Do not accidentally invalidate other users or transfer Owner authority. Do not rely on password hash changes alone to revoke sessions. Preserve all existing identities and historical records.

**Verification criteria:**
1. A password reset invalidates all pre-reset local sessions for the target user after durable commit.
2. Suspension invalidates sessions; reactivation does not revive pre-suspension tokens.
3. Capability revocation takes effect immediately and remains revoked across existing tokens.
4. A fresh login issues a token with the current auth version and restores only currently permitted capabilities.
5. Owner self-password reset safely requires reauthentication without lockout or authority transfer.
6. Direct Supabase JWTs cannot bypass the version/revocation policy (coordinate with RE-266).
7. Persistence failure never reports a completed security change; restart preserves the new version/revocation state.
8. Existing local/Supabase auth, Owner protection, role/permission, archive and RECOIN authorization regression tests pass.
9. Independent review verifies every token-authenticated route uses the current version/role/capabilities.

**Approval/status:** session invalidation and state/token schema behavior require explicit Owner approval. Inspected; missing invalidation confirmed statically; preferred/alternative solutions designed; no source/state/auth changes or runtime tests; not independently verified.

## Revalidation — persistence confirmation and Supabase fallback (existing findings)

- **RE-160:** `updateUserGovernance()` calls void `persistToDisk()` and returns success without verifying durable commit. This is another caller-level revalidation of the existing persistence issue, not a new finding ID.
- **RE-266:** the Supabase fallback remains outside local session-revocation checking; coordinate its resolution with the auth-version policy rather than designing conflicting parallel mechanisms.
- **RE-267:** unbounded revoked-session string storage remains open; a per-user auth-version approach may reduce the need for per-session tombstones but must preserve existing revocations safely.

## Remediation register and cycle acceptance

- RE-268: inspected; missing invalidation after password reset/suspension/reactivation confirmed statically; Owner approval required before token/state behavior changes.
- Current-state role and permission checks are positive controls and must remain.
- RE-160 and RE-266 are revalidated, not recounted.
- No user, permission, password, session, database, backup or production state was changed; no runtime tests were run.
- **Exact next action:** Cycle 175 — audit authentication and Owner-claim password input validation, Unicode/byte-length limits, hash cost bounds and malformed credential handling; read-only source review and isolated test design. Do not submit credentials or run scrypt load tests.
- **Meaningful cycles completed:** 115
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** a distinct credential/session invalidation weakness has root cause, source evidence, preferred/alternative remediation, dependencies, security/data implications, Owner approval status and measurable verification criteria. Existing positive authorization controls and related prior findings are not double-counted.
