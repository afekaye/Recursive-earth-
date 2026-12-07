# Owner Bootstrap Secret Lifecycle and Public Status Audit

**Cycle:** 168  
**Scope:** Owner claim/passcode environment configuration, public bootstrap-status disclosure, secret rotation and emergency recovery.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only inspection. No environment secret value was read, no sign-in/claim was attempted and no configuration was changed.

## Positive controls

- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3 reads RECURSIVE_EARTH_OWNER_PASSCODE and RECURSIVE_EARTH_OWNER_CLAIM_SECRET from process.env; no API response or audit detail inspected here contains either raw secret value.
- The claim secret is required to be at least 32 characters and compared with crypto.timingSafeEqual after a length check.
- The environment passcode disables first-run claim and is compared with timingSafeEqual during Owner login.
- The claim secret is read from process.env at use time; rotating it requires an environment update/restart of the process. Once owner_claimed is true, the first-run claim secret can no longer be used to claim Owner authority.
- The existing Owner password hash is scrypt-based; the environment passcode is a separate recovery/override mechanism.

## Finding RE-256 — unauthenticated bootstrap-status endpoint discloses the Original Owner email and bootstrap configuration flags

### Evidence

- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b, lines 419–421 exposes GET /api/auth/bootstrap-status without requireAuth or requireOwner and returns store.isOwnerAuthConfigured() directly.
- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3, lines 2608–2620 returns:
  - ownerEmail: this.state.owner_email;
  - ownerClaimed: this.state.owner_claimed;
  - envPasscodeActive: whether RECURSIVE_EARTH_OWNER_PASSCODE is set;
  - claimSecretConfigured: whether RECURSIVE_EARTH_OWNER_CLAIM_SECRET has at least 32 characters.
- Therefore any unauthenticated caller can retrieve the Original Owner's full email address and infer whether the bootstrap claim secret or environment passcode is configured.
- The failed claim path also returns an error containing the stored Owner email when the supplied claim secret is correct but the email is wrong (store.ts lines 2651–2656). This is an additional enumeration path for anyone who knows the claim secret.
- No secret value itself is returned; the issue is metadata disclosure.

### Root cause and impact

A public UI bootstrap-status endpoint returns the full internal auth-configuration object rather than a minimal public status projection. This exposes the Owner's login identifier and deployment/bootstrap posture to unauthenticated callers. It can support targeted phishing, credential stuffing, social engineering and prioritization of first-run claim attacks. No account or secret was accessed.

### Preferred remediation

1. Create a dedicated public response DTO containing only the minimum UI state, e.g. bootstrapAvailable and ownerClaimed if the UI truly needs them. Never return ownerEmail, envPasscodeActive or claimSecretConfigured.
2. If the UI needs an identifier, return a deliberately masked value only after Owner approval; prefer not to expose it at all.
3. Make claim failures generic and indistinguishable for wrong secret/email/account state, without echoing the stored Owner email.
4. Keep the exact Owner email in server-side state and use it only for server-side claim validation.
5. Add tests that public bootstrap-status responses contain no email, secret value, secret-presence flag, passcode-presence flag or other auth configuration detail.
6. Keep the endpoint small and rate-limited; it must not trigger secret checks, KDF work or persistence.

### Alternative

If the frontend must know whether first-run claim is possible, expose only a single boolean bootstrapAvailable derived server-side from owner_claimed, envPasscodeActive and claimSecretConfigured. Do not reveal which underlying condition is false.

## Secret lifecycle and recovery requirements (design)

- Generate the bootstrap secret from at least 32 cryptographically random bytes, encoded as base64url; do not treat 32 repeated/low-entropy characters as sufficient.
- Store it only in the approved deployment secret manager/environment; never in source, client config, logs, audit details, status APIs or project ZIPs.
- Rotate by generating a new random value, updating the secret manager/environment, restarting the application and verifying the old value is rejected. Because this is a one-time claim secret, no dual-key overlap is required before first claim; once Owner is claimed, remove the unused claim secret from runtime configuration.
- Keep RECURSIVE_EARTH_OWNER_PASSCODE separate. If used as emergency access, require an Owner-approved, time-bounded procedure: set secret through secure channel, restart, verify access, reset the stored Owner password through an authorized path, remove the override, restart and verify it is no longer accepted.
- If the first-run secret is lost before claim, generate a new value and update environment configuration; do not create a database bypass or direct state-file edit.
- If Owner is already claimed and password access is lost, use the documented Owner recovery process; the first-run claim secret must not reopen claim.
- Add secret-presence health checks only to Owner-authenticated diagnostics; public endpoints should expose no secret metadata.
- Ensure backups and archives never include process environment files or secret values (cross-reference RE-240).

## Verification

- Unauthenticated GET /api/auth/bootstrap-status returns only the approved minimal DTO; assert Owner email and both secret-presence flags are absent.
- Wrong secret, wrong email and already-claimed responses are generic and do not reveal stored email or which credential check failed.
- Test 32 random bytes base64url acceptance and weak/repeated strings rejected under the approved policy.
- Test secret rotation in an isolated process: old secret rejected, new secret accepted before first claim; after Owner claim, neither old nor new claim secret can reopen claim.
- Test emergency passcode override in an isolated environment and verify it is removed after recovery.
- Search logs, audit entries, client bundles, ZIP exclusions and HTTP responses for secret values using test sentinels only.
- No live environment, secret manager or Owner account is changed during testing.

## Approval and status

**Owner approval required:** public bootstrap DTO, masked identifier policy, secret format/entropy policy, secret-manager location and emergency passcode recovery procedure.

**Status:** public metadata disclosure confirmed by source; raw secret value not exposed in inspected API; secret lifecycle documented; no configuration or authentication operation; no code changes or runtime tests; not independently verified.

**Exact next action:** Owner review of the minimal public bootstrap response and approved secret-manager/rotation/recovery procedure. After approval, add tests for response minimization and secret rotation using disposable test secrets.

## Supersession and reconciliation

This document is supplemental parallel review material and is not a separate accepted progress cycle. Parallel Cycle 168 draft; canonical cycle covers RE-256/257/258. Use docs/OWNER_BOOTSTRAP_SECRET_LIFECYCLE_AUDIT.md (5cc51e283fa951ef3b527ae72551d783df625ccf) and the latest canonical progress ledger for authoritative findings, cycle count and next task. Do not increment the accepted cycle tally for this document.
