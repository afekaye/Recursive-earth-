# Recursive Earth — Owner Claim, Account Recovery and Session Revocation Audit

**Cycle:** 102  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only authentication/session review. No credential, account, session or secret changed.

## 1. Positive controls observed

- First-run Owner claim requires a configured claim secret of at least 32 characters and compares supplied bytes with timingSafeEqual.
- Claim is restricted to the configured original Owner email and is one-time through owner_claimed.
- Password hashes use scrypt with random salt and timing-safe comparison.
- Failed claim/sign-in attempts create security incidents and can trigger rate limiting/temporary isolation.
- Local sessions are HMAC-SHA256 signed, expire after 12 hours, and require current user lookup plus session revocation check.
- Logout calls revokeSession and clears the Owner archive cookie.
- Supabase Auth fallback verifies sign-in server-side and does not expose refresh tokens.

## 2. RE-138 — Logout reports success even if session revocation persistence fails

### Root cause and evidence
store.revokeSession() appends sid to in-memory revoked_session_ids and calls void persistToDisk(). persistToDisk catches write errors and returns without a typed failure. POST /api/auth/logout ignores any persistence outcome and always returns {ok:true}.

### Impact
If persistence fails, the session is revoked only in the current process. After restart, the revocation may be lost and a stolen bearer token can become valid again until its 12-hour expiry. The user receives a success response despite the revocation not being durable.

### Solution
Make revokeSession return a typed durable outcome. Persist revocation through an append-only durable session registry/journal and verify read-back before returning success. If durable revocation fails, return an explicit error, keep the current process denylisted, raise a critical alert and provide a separate emergency revoke path.

### Alternative
Use a short-lived server-side session record with durable revocation and rotate bearer tokens; do not rely only on an array in the local JSON state.

### Dependencies/security/data
RE-060/073 typed persistence, RE-101/102 journal, session registry, alerting and Owner recovery.

### Verification
Inject primary/last-good failure during logout, restart process, replay original token and assert it remains rejected. Confirm success is returned only after durable revocation receipt.

**Approval:** session schema/security changes require Owner review.  
**Exact next action:** add durable revocation outcome to the session security design.

## 3. RE-139 — Ephemeral signing-key fallback breaks session continuity across restart and multiple layers

### Root cause and evidence
server/security.ts defines EPHEMERAL_SIGNING_KEY = crypto.randomBytes(32) at module load. getSigningKey() uses SESSION_SECRET if set, otherwise this process-local random key. A different process/restart receives a different key. No startup gate requiring a stable secret was found in the inspected path.

### Impact
Without SESSION_SECRET, every restart invalidates all local sessions; different server instances/layers cannot verify each other's tokens. This is incompatible with three-layer failover/rotational operation. If SESSION_SECRET is weak or inconsistently configured across nodes, tokens may be guessable or fail intermittently.

### Solution
Require a strong, high-entropy SESSION_SECRET or KMS-backed signing key in production. Startup readiness must fail closed for multi-instance/production mode if the stable key is absent or below policy. Use managed key rotation with key IDs and overlap windows; all layers obtain the same signing/verification capability without storing keys in source or ordinary backups.

### Alternative
Use a central identity provider's signed tokens with validated issuer/audience/expiry and shared JWKS verification; retain local session registry for revocation.

### Dependencies/security/data
Secret manager/KMS, startup health checks, key rotation plan, secure deployment configuration and three-layer shared identity design.

### Verification
Test restart, two independent instances, rotation overlap, expired/revoked tokens, missing/weak/mismatched secret and key compromise rotation. All healthy layers verify same valid token; no token survives intended revocation.

**Approval:** production secret management and identity changes require Owner approval.  
**Exact next action:** add SESSION_SECRET readiness requirement and key-management design to the three-layer deployment specification.

## 4. RE-140 — Session revocation is local JSON state, not a shared multi-layer authority

### Root cause and evidence
isSessionRevoked() checks the local store's revoked_session_ids array; revokeSession() appends to that local state file. No shared session registry, cross-layer replication or centralized revocation RPC exists in current main.

### Impact
When the three-layer architecture is introduced, revoking a token on one layer will not automatically invalidate it on another layer unless revocation state is synchronously shared. A stale replica could continue accepting a revoked session.

### Solution
Use a strongly consistent, durable session registry/revocation stream with monotonic epochs, shared across layers. Fail closed if revocation state is stale/unavailable for Owner and sensitive actions. Include user-wide session revocation and password/credential-change invalidation.

### Alternative
Short-lived tokens plus centralized introspection for sensitive actions; this reduces but does not eliminate the need for revocation propagation.

### Dependencies/security/data
Three-layer quorum/consistency design, RE-138 durable writes, RE-139 shared signing and health/latency targets.

### Verification
Revoke on Layer 1 and immediately test Layer 2/3; simulate partition/stale replica; ensure no layer accepts revoked Owner session. Test failover and recovery.

**Approval:** session architecture changes require Owner review.  
**Exact next action:** add shared revocation state and fencing epoch to three-layer identity design.

## 5. RE-141 — First-run Owner claim continues when pre-claim backup fails

### Root cause and evidence
claimOwnerPassword() calls createPreOperationBackup('pre_owner_claim', ...) but ignores the nullable result, then changes password_hash and owner_claimed and calls void persistToDisk(). This mirrors RE-135 and RE-092.

### Impact
A one-time, high-impact Owner identity transition can proceed without a verified recovery point. If persistence or later authentication fails, the original claim state may be difficult to restore.

### Solution
Require verified pre-claim backup and typed durable persistence before marking owner_claimed. If backup or commit fails, leave original state unchanged and return an explicit failure. Keep an out-of-band recovery method using a verified environment secret, with audited Owner review.

### Alternative
Use a transaction journal that preserves exact prior Owner credential/claim bytes and supports verified rollback.

### Dependencies/security/data
Backup manager, typed persistence, session/identity recovery, RE-060/073/092/102.

### Verification
Inject backup archive/manifest/hash, primary write, last-good and restart failures. Verify owner_claimed/password_hash remain unchanged unless commit is durable and recoverable.

**Approval:** Owner identity/recovery changes require explicit Owner approval.  
**Exact next action:** add a hard pre-claim backup gate and atomic identity commit to the recovery design.

## 6. RE-142 — No integrated post-claim password reset or user-wide session recovery route found

### Root cause and evidence
The inspected server routes include first-run /api/auth/claim-owner, /api/auth/login and /api/auth/logout. No custom forgot-password, reset-password, change-password or revoke-all-sessions endpoint was found in current server.ts. Supabase Auth fallback may provide provider-level recovery for linked users, but no application recovery flow was found that synchronizes a changed Supabase password with the local scrypt password hash or revokes all local sessions.

### Impact
After owner_claimed is true, the first-run claim route refuses re-claim. If local password is lost and Supabase recovery is unavailable/unlinked, the app lacks a documented in-app recovery path. A password change through an external provider may leave local credential/session state inconsistent.

### Solution
Design a controlled Owner recovery flow with step-up verification, verified out-of-band recovery secret, short-lived single-use reset token, durable audit, mandatory session revocation across all layers, and clear synchronization rules for local/Supabase identity. Never let recovery elevate a non-Owner; Owner identity remains anchored to the immutable Owner profile and recovery authority.

### Alternative
Document an audited operator-assisted recovery procedure using environment secret rotation and verified backup restore, with no direct database editing or privilege escalation.

### Dependencies/security/data
RE-134/137 WebAuthn step-up, RE-138/140 durable revocation, RE-139 KMS secret management, Owner identity registry and support process.

### Verification
Test lost password, invalid/expired/replayed reset token, wrong email, non-Owner, revoked session, linked/unlinked Supabase user and restart/failover. No recovery path may alter role or Owner identity.

**Approval:** account recovery policy and credential changes require explicit Owner approval.  
**Exact next action:** define an Owner-only recovery threat model and step-by-step audited recovery protocol.

## 7. Cycle acceptance and preservation

Read-only source review only. No credential, account, session, MFA, secret, database, backup, permission, canonical root or protected descendant changed. No tests run.

RE-138–RE-142 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Existing claim-secret timing-safe check, scrypt password hashing, failed-attempt rate limiting and current-role resolution are preserved as positive controls.

**Next cycle:** Cycle 103 — inspect session token storage, cookie attributes, CORS/CSRF, proxy trust and origin validation; verify bearer/cookie handling across browsers and future OS layers. No configuration changes.
