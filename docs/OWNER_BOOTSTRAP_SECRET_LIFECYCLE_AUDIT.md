# Owner Bootstrap Secret Lifecycle and Configuration Boundary Audit

**Cycle:** 168  
**Scope:** Owner bootstrap secret configuration, environment loading, startup validation, diagnostics exposure, session-signing secret lifecycle, rotation and emergency recovery.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; documentation branch `docs/recursive-earth-500-cycle-ledger-2026-12-06`.  
**Method:** read-only inspection of tracked source and configuration templates. Secret values were not read, printed, requested, or changed. No environment configuration, auth state, sessions, production settings, database, or backups were modified.

## Evidence inspected

- `.env.example`, blob `89fa345c153a0069450df26d49ba433364857e0f`: documents `SESSION_SECRET`, `RECURSIVE_EARTH_OWNER_EMAIL`, and `RECURSIVE_EARTH_OWNER_PASSCODE`, but does not declare `RECURSIVE_EARTH_OWNER_CLAIM_SECRET`.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`, lines 2606–2619 and 2622–2645: bootstrap status and claim logic use `RECURSIVE_EARTH_OWNER_CLAIM_SECRET` (minimum 32 characters), separately from `RECURSIVE_EARTH_OWNER_PASSCODE`.
- `server/security.ts`, blob `56a6032d9ed2dad5121737139d649e19261c70ae`, lines 4–10: creates a random process-local `EPHEMERAL_SIGNING_KEY` at module load and uses it whenever `SESSION_SECRET` is unset.
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`, lines 381–419: public health endpoint exposes boolean presence of several provider credentials; public `/api/auth/bootstrap-status` returns `store.isOwnerAuthConfigured()`.
- `server/store.ts`, lines 2606–2619: that bootstrap status object includes `ownerEmail`, `envPasscodeActive`, `ownerClaimed`, and `claimSecretConfigured`.
- `server.ts`, lines 2990–3087: startup performs guarded Supabase readiness/sync and starts the listener, but no explicit production fail-closed validation of `SESSION_SECRET` or a documented Owner secret rotation/recovery procedure was found in the inspected startup path.
- `package.json`, blob `29de41aeaaea5486b4556ac03e3149f699bc618f`: defines tests and server/application type checks. No runtime tests were executed for this read-only audit.

## Finding RE-256 — bootstrap claim secret is absent from the tracked configuration template

**Root cause:** implementation requires a distinct `RECURSIVE_EARTH_OWNER_CLAIM_SECRET`, but the tracked environment template only names the Owner email and environment passcode. The bootstrap secret's separate name, minimum entropy/length requirement, provisioning location, rotation and emergency recovery are not represented in the template.

**Impact/evidence:** operators following the checked-in template may not provision the required secret, leaving first-run Owner claim disabled or causing confusing setup failures. The template's Owner passcode is not interchangeable with the claim secret. No actual deployment configuration was inspected.

**Preferred solution:** add a clearly labelled placeholder entry for `RECURSIVE_EARTH_OWNER_CLAIM_SECRET` to the template, explicitly state that it must be generated as a high-entropy secret of at least 32 characters and stored only in the deployment secret manager (not committed .env files or source control), and add a runbook covering provisioning, controlled rotation before first claim, post-claim disablement, incident response and recovery. Do not provide a real secret or a default.

**Alternative:** remove first-run claim from the deployment path and use a separately approved, authenticated Owner bootstrap procedure; this is a product/security design change requiring Owner approval.

**Dependencies/resources:** Owner-approved bootstrap lifecycle; secure secret manager access; deployment-specific operator runbook; CI checks that validate template variable names without requiring real secret values.

**Security/data implications:** documentation/template-only correction can reduce setup errors without changing any live secret, identity, permission, Owner authority, database, or user data. Rotation after Owner claim must not silently invalidate or reassign the Owner identity.

**Verification criteria:** template contains the exact variable name and no value; docs clearly distinguish claim secret from Owner passcode; secret scanners confirm no live secret is committed; configuration validation reports presence/absence without echoing values; first-run and already-claimed behavior tested in isolated fixtures; rotation/recovery tested without touching production identity.

**Approval/status:** documentation/template correction is safe as an additive non-production change; any live secret provisioning, rotation, or bootstrap procedure change requires explicit Owner approval. Inspected; finding confirmed statically; solution and alternative designed; no source/configuration change; no runtime test; not independently verified.

## Finding RE-257 — missing SESSION_SECRET silently falls back to a process-local signing key

**Root cause:** `getSigningKey()` selects `process.env.SESSION_SECRET || EPHEMERAL_SIGNING_KEY`; the fallback is generated randomly at process startup. The inspected startup path does not fail closed in production when `SESSION_SECRET` is missing or weak.

**Impact/evidence:** a restart or a second application instance with a different ephemeral key cannot validate sessions signed by the previous process. This can cause unexpected Owner/user logout and inconsistent authentication across replicas. It is not evidence of secret disclosure or authentication bypass. The .env template has a placeholder for SESSION_SECRET but no enforcement was found.

**Preferred solution:** require a sufficiently strong externally provisioned `SESSION_SECRET` in production and fail startup before listening if missing/invalid; retain an explicitly development-only ephemeral fallback with a clear non-secret warning. Define a controlled signing-key rotation protocol (key identifiers and bounded previous-key verification window, if multi-key rotation is needed) and emergency revocation procedure.

**Alternative:** continue single-key operation but use a secure deployment secret manager with an operational rotation/restart runbook and an explicit production readiness check. This is less resilient to rolling deployments and should not be treated as equivalent to key-ring rotation.

**Dependencies/resources:** Owner-approved session policy; secure secret manager; environment-specific startup tests; coordinated deployment/restart plan; decision on single-instance versus multi-instance deployment.

**Security/data implications:** do not change current signing behavior without Owner approval because existing sessions may be invalidated. Preserve existing user credentials and sessions during any planned migration. Never log or expose the signing key.

**Verification criteria:** production startup rejects absent, whitespace-only, and below-policy-strength keys before opening the listener; development fallback remains clearly scoped; same configured key validates across restarts/instances; rotation accepts only the approved overlap window and rejects retired keys after expiry; no secret appears in logs, diagnostics, error responses or artifacts; authentication and authorization regression suite passes.

**Approval/status:** production auth behavior and rotation require explicit Owner approval. Inspected; fallback confirmed statically; solution and alternative designed; no code/environment changes; no runtime tests; not independently verified.

## Finding RE-258 — public bootstrap diagnostics disclose Owner email and secret-configuration state

**Root cause:** public `GET /api/auth/bootstrap-status` serializes `store.isOwnerAuthConfigured()` directly. That object includes the Owner email and booleans indicating whether environment passcode and claim secret are configured. This is more than the boolean/non-sensitive contract described above the adjacent health endpoint.

**Impact/evidence:** unauthenticated callers can learn the configured Owner email and infer bootstrap secret configuration/claim state. The secret values themselves are not returned. This creates avoidable identity reconnaissance and deployment-state disclosure.

**Preferred solution:** define a minimal public bootstrap response containing only the fields strictly required by the first-run UI (for example, whether Owner claim is available), and move Owner email plus detailed configuration state behind authenticated Owner-only diagnostics. Avoid revealing which secret is absent in public responses; keep detailed failure reasons in access-controlled, redacted diagnostics.

**Alternative:** rate-limit and cache a minimal bootstrap response while keeping all identity/configuration details private; rate limiting alone does not remove the disclosure.

**Dependencies/resources:** UI consumer inventory for `/api/auth/bootstrap-status`; Owner-approved public response contract; route and client tests.

**Security/data implications:** changing the public response can affect first-run UI behavior; inspect all consumers before implementation. No current Owner identity or permissions should be altered.

**Verification criteria:** anonymous response contains no email, secret values, or per-secret configuration booleans; first-run UI still renders correct available/claimed state; Owner-only diagnostic returns details only after authorization; tests cover unauthenticated, authenticated non-owner and Owner cases; no regression to first-run claim flow.

**Approval/status:** route behavior change requires Owner approval after client-consumer review. Inspected; disclosure confirmed statically; solution and alternative designed; no source changes or runtime requests; not independently verified.

## Cross-cutting lifecycle controls

1. Maintain an inventory of secret name, purpose, owner, storage location, consumers, rotation procedure, and emergency revocation path; never store values in the inventory.
2. Separate bootstrap authorization, Owner login passcode, session-signing key, provider API credentials, and database credentials; never reuse them by default.
3. Validate presence and policy at startup without logging values. Production must fail closed for mandatory secrets; development-only fallbacks must be explicit.
4. Keep public health responses coarse and non-identifying; put detailed configuration state behind Owner authorization.
5. Add secret scanning to CI and ensure backups/archives exclude live environment files and process secrets.
6. Exercise rotation and recovery in isolated fixtures before any production change.

## Cycle acceptance and remediation register

- RE-256: inspected; solution designed; awaiting approved additive template/runbook update.
- RE-257: inspected; solution designed; Owner approval required before authentication behavior or environment changes.
- RE-258: inspected; solution designed; Owner approval required before API contract change and client-consumer verification.
- No finding is marked fixed. No runtime test, deployment, secret read, secret rotation, backup operation, database/Supabase action, or production change occurred.
- **Exact next action:** Cycle 169 — inspect CI/workflow and project archive/export boundaries for accidental inclusion of environment files, local state, signing keys, or secret-bearing artifacts; read-only, no archive generation or secret access.
- **Meaningful cycles completed:** 109
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** distinct configuration lifecycle and public diagnostics weaknesses have root causes, source evidence, preferred and alternative solutions, dependencies, data/security implications, approval status, and measurable verification paths. No artificial closure.
