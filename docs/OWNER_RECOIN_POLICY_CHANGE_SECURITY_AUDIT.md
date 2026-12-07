# Recursive Earth — Owner Authority and RECOIN Policy Change Security Audit

**Cycle:** 100  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only authentication/authorization/audit review. No policy changes, login, MFA challenge or financial operation performed.

## 1. Positive controls verified

- PATCH /api/owner/recoin/policy is protected by requireAuth and requireOwner.
- requireAuth validates HMAC-signed local session tokens, checks revocation, resolves current user from store and rejects suspended accounts.
- requireOwner checks the resolved current account role is owner; non-Owner attempts generate a critical security incident.
- Local session tokens expire after 12 hours.
- updateRecoinPolicy records RECOIN_POLICY_UPDATED and attempts a pre-operation backup.

These controls are useful, but high-impact financial policy changes need stronger assurance and durable audit.

## 2. RE-134 — Owner-only financial policy mutation lacks step-up authentication and explicit high-risk confirmation

### Root cause and evidence
- requireOwner() checks only req.authUser.role === 'owner' after requireAuth.
- The local HMAC session is valid for 12 hours; no recent-authentication timestamp, WebAuthn assertion, MFA assurance level or step-up token is required by the RECOIN policy route.
- The inspected PATCH /api/owner/recoin/policy route passes req.body directly to updateRecoinPolicy and has no explicit confirmation phrase/second approval for enabling billing or increasing reward/cap values.
- requireAuth also accepts a verified Supabase access token path; no MFA/assurance-level requirement is enforced in the inspected Owner middleware.

### Impact
A stolen or unattended valid Owner session can change reward rates, daily caps, login reward behavior or billing_enabled without a fresh Owner verification step. This is not evidence of a compromised session; it is a defense-in-depth gap for high-impact financial controls.

### Solution
Introduce a high-risk Owner action gate:
1. require recent re-authentication within a short policy window;
2. require WebAuthn/passkey or MFA step-up where the platform supports it, with a strong password re-check fallback;
3. require explicit confirmation for billing enablement, reward/cap increases, issuance policy and other high-impact fields;
4. bind confirmation to a canonical hash of the exact proposed changes, actor, target and expiry;
5. require a separate Owner approval event for commercialization/billing enablement if that is the Owner's policy;
6. invalidate the step-up token after one use and audit success/failure.

### Alternative
Require a second independent Owner confirmation from a separate authenticated session/device for billing and issuance policy changes.

### Dependencies/security/data
Owner identity and passkey verification flow, MFA assurance, replay-resistant one-time approval token, policy change diff and secure audit. Do not weaken existing authentication or allow the browser to self-assert MFA.

### Verification
Test stale 12-hour session, revoked session, missing MFA, invalid/replayed step-up token, altered payload after confirmation, non-Owner and valid Owner step-up. Only the exact confirmed payload may change policy.

**Approval:** authentication/Owner policy changes require explicit Owner approval. No code changed.  
**Exact next action:** define step-up authentication and confirmation policy for RECOIN billing/reward/cap changes.

## 3. RE-135 — RECOIN policy update proceeds when mandatory pre-operation backup fails (RE-092 application)

### Root cause and evidence
updateRecoinPolicy() calls createPreOperationBackup('pre_recoin_policy', ...) but ignores its nullable result, then mutates recoin_policy and persists. createPreOperationBackup() returns null on failure after recording BACKUP_CREATE_FAILED. The policy update does not abort.

### Impact
A high-impact financial policy change can proceed without a verified pre-operation recovery point. This is the same class as RE-092 and conflicts with backup-before-mutation safety.

### Solution
Require a successful backup manifest and read-back/hash verification before changing policy. If backup fails, return an explicit error and leave the old policy unchanged. Do not merely record a critical audit event and continue.

### Alternative
Use an independently verified immutable pre-change snapshot; if both backup paths fail, block the policy update.

### Dependencies/security/data
RE-067/068/092, typed backup result, RE-060/073 persistence outcome and backup health indicator.

### Verification
Inject backup archive/manifest/verification/disk-full/directory-fsync failures. Assert policy bytes and in-memory values remain unchanged. Success path verifies backup before policy write.

**Approval:** backup/policy source changes require Owner review.  
**Exact next action:** include RECOIN policy in the mandatory backup-gate remediation list.

## 4. RE-136 — Policy audit event omits most changed fields and before/after provenance

### Root cause and evidence
updateRecoinPolicy() records RECOIN_POLICY_UPDATED with details containing only enabled, login_coin_reward, daily_user_cap and billing_enabled. It does not record the complete changed field set, previous values, resulting values, policy version/hash or confirmation/approval ID.

### Impact
An audit reviewer cannot reliably reconstruct which reward thresholds, generosity allocation, freeze-related values or other policy fields changed from the audit event alone. This weakens financial accountability and incident review.

### Solution
Record a canonical redacted policy diff: field names, previous/new values for non-secret policy settings, policy revision, before/after content hashes, actor ID, session/step-up assurance, confirmation ID and backup manifest ID. Never log credentials or tokens.

### Alternative
Store an immutable policy-version record with full approved policy JSON and hash, referenced by audit event; restrict read access to Owner/auditors.

### Dependencies/security/data
Audit schema, immutable archive retention, Owner UI and RE-088/089 integrity.

### Verification
Change each supported policy field and assert audit diff includes exact old/new value, version, backup reference and actor; tamper detection must fail; no secrets in logs.

**Approval:** audit schema changes require Owner review.  
**Exact next action:** define versioned policy-change audit event schema.

## 5. Policy mutation scope

The route can modify:
- RECOIN enabled state and reward rates;
- login reward/cooldown;
- positive/negative/BALANCE/LOVE rewards;
- generosity duration and per-user allocation;
- billing_enabled;
- launch-day internal valuation reference;
- daily user cap and anti-gaming thresholds.

These are financially consequential even though RECOIN remains an internal ecosystem unit. Billing enablement must remain off until explicit Owner authorization and required legal/accounting review. No billing or external commercialization was enabled in this audit.

## 6. Cycle acceptance and preservation

Read-only source inspection only. No policy patch, Owner login, WebAuthn challenge, MFA operation, wallet, reward, transfer, database, backup, permission, secret, canonical root or protected descendant changed. No tests run.

RE-134 and RE-136 have complete remediation paths; RE-135 explicitly carries forward RE-092. Existing requireAuth/current-role check/session revocation/Owner-only route are recorded as positive controls.

**Next cycle:** Cycle 101 — inspect Owner passkey/WebAuthn implementation and session lifecycle for actual cryptographic verification, credential binding, replay protection and recovery; distinguish metadata-only features from enforceable authentication.
