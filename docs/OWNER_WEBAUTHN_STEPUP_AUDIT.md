# Recursive Earth — Owner Passkey Metadata vs Real WebAuthn Authentication Audit

**Cycle:** 101  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only authentication feature review. No credential, passkey, login or session changed.

## 1. Evidence inspected

- src/types/recursiveEarth.ts: WebAuthnCredentialMeta contains id, label, rp_id, created_at, last_used_at, status and device_id; it has no credential_id, public_key, signature counter or transport data.
- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3: registerOwnerPasskeyMeta() stores label and rp_id metadata only.
- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b: GET/POST/DELETE /api/owner/passkeys use requireAuth + requireOwner and call metadata list/register/remove functions.
- src/components/OwnerAuthorityView.tsx blob (inspected): UI explicitly says “Registered WebAuthn device-enclave passkey metadata” and “Password + HMAC session authority remains intact; optional device passkey metadata can be registered above.”
- server/security.ts blob 56a6032d9ed2dad5121737139d649e19261c70ae: HMAC session token signing/verification, no WebAuthn challenge/assertion verification.
- package.json: no WebAuthn server library or WebAuthn challenge/verification package found.
- No navigator.credentials.create/get call, challenge issuance, attestation verification, assertion verification or credential public-key storage found in inspected main files.

## 2. RE-137 — Owner passkey feature is metadata-only and cannot provide step-up authentication

### Root cause and evidence
The current “passkey” feature stores a user-supplied label and RP ID as metadata. It does not register a cryptographic credential, store a credential public key, issue/verify a challenge, verify an assertion/signature, enforce RP ID/origin, check user verification or update a signature counter. It is not used by requireOwner or any high-risk action middleware.

The UI does disclose that this is metadata-only and that password + HMAC session authority remains in effect. Therefore this is a capability gap, not evidence that the existing passkey feature is silently authenticating users.

### Impact
The metadata cannot prove device possession or user presence and cannot mitigate a stolen 12-hour Owner session. It does not satisfy the step-up requirement proposed in RE-134.

### Solution
Implement standards-based WebAuthn/passkey authentication as a separate, versioned authentication capability:
1. Registration options endpoint issues a cryptographically random, one-time challenge bound to Owner ID, session, RP ID, origin and expiry.
2. Browser uses navigator.credentials.create() with userVerification required.
3. Server verifies attestation, challenge, origin, RP ID, credential ID, public key, supported algorithms and user handle using a maintained WebAuthn library.
4. Store only public credential material and metadata (credential ID, public key, signature counter where meaningful, transports, backup eligibility/state, created/revoked status); never store biometric templates or private keys.
5. Authentication options endpoint issues a one-time challenge; browser uses navigator.credentials.get().
6. Server verifies signature, challenge, origin, RP ID, credential status and user verification; update counter/last-used state.
7. Issue a short-lived, one-use step-up token bound to the exact high-risk action and canonical payload hash.
8. Require step-up for RECOIN policy changes, billing enablement, Owner permission changes, backups/restores and other sensitive actions.

### Alternative
Use an external identity provider's verified MFA assurance (with token assurance-level validation) plus a strong password re-check for platforms without passkey support. Metadata-only registration must never be treated as authentication.

### Dependencies/security/data
WebAuthn server library, secure challenge store, trusted origin/RP ID configuration, TLS, replay prevention, credential revocation/recovery workflow, secure audit and cross-platform browser/device test matrix. Owner approval is required for new credential schema and authentication behavior.

### Verification
Test valid registration/authentication, wrong origin/RP ID, altered challenge, expired/replayed challenge, invalid signature, revoked credential, wrong user handle, backup/syncable passkey counter behavior, missing user verification and recovery. Test Android, Windows, macOS, Linux and supported mobile browsers. A valid Owner step-up token must be one-use and payload-bound.

**Approval:** new authentication capability and credential storage require explicit Owner approval. No implementation made.  
**Exact next action:** select a maintained WebAuthn server library and define RP ID/origin/credential/recovery policy for Owner review.

## 3. Session lifecycle and high-risk action implication

Current local HMAC sessions expire after 12 hours and revocation is checked by requireAuth. requireOwner then checks current role only. This is a useful baseline, but a valid session is not equivalent to fresh user verification. Until real step-up is implemented, high-risk policy changes should remain Owner-gated and should not be broadened to weaker identity paths.

## 4. Cycle acceptance and preservation

Read-only source/type/UI/package inspection. No passkey metadata, credential, login, session, MFA, permission, policy, database, backup, secret, canonical root or protected descendant changed. No authentication tests run.

RE-137 has root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. RE-134 remains open.

**Next cycle:** Cycle 102 — inspect account recovery, password reset, Owner claim and session revocation paths for takeover risks and confirm that recovery cannot silently elevate a non-Owner to Owner. No credentials or account settings changed.
