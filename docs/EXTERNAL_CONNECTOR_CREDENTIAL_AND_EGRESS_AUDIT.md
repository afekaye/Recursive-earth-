# External Connector Credential, Allowlist and Endpoint-Security Audit

**Classification:** supplemental read-only audit; not a numbered progress cycle  
**Scope:** connector credential lifecycle, token storage, secret exposure, OAuth scope enforcement, webhook verification, connector allowlist integrity and external URL/SSRF boundary.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473; read-only source review.  
**Method:** inspected connector catalog, connection evaluation/registration/probe methods, API routes, connector-related environment-variable references and repository paths. No environment secret value was read, no token was issued/rotated, no connector was registered/probed and no external URL/webhook was contacted.

## Positive controls confirmed

- Connector catalog exposes configured/not-configured booleans, not secret values.
- Non-Owner channel registration enters owner_review_required when local policy permits; only Owner can approve, suspend or revoke a channel.
- Auth mechanism is restricted to the declared enum at the API route.
- OAuth minimum scopes and connector purpose are documented in the catalog.
- The probe path does not reveal credentials to the client.
- The current code does not execute external connector calls; external sharing remains governed and disabled unless explicitly approved.
- These are governance scaffolds, not a completed credential/connector implementation.

## Finding SUPP-CONN-01 — OAuth, API-key and webhook credential lifecycle is not implemented

**Root cause:** the connector catalog describes OAuth2 PKCE, Microsoft Graph, API-key secrets and webhook HMAC, and checks whether named environment variables exist. The inspected server contains no OAuth authorization/callback/token exchange, PKCE verifier/state lifecycle, encrypted refresh-token storage, token refresh/revocation, webhook signature-verification endpoint, timestamp/replay protection or connector adapter that uses these credentials. The connection probe only evaluates local policy and does not call the external service.

**Impact/evidence:** the platform cannot currently establish or verify the external identities/credentials described by its catalog. A configured environment variable does not prove that OAuth scopes are valid, a token is unexpired, a webhook signature is authentic or a connector is reachable. The capability is not implemented and must not be presented as connected. No credential was read or used.

**Preferred solution:** implement a server-only credential broker after Owner approval:
- OAuth2 Authorization Code + PKCE with cryptographically random state/nonce, exact redirect URI validation, CSRF protection and user/Owner consent.
- Encrypt tokens at rest with a managed key; never send access/refresh tokens to the browser or descendant runtime.
- Enforce exact minimum scopes and reject scope expansion without Owner approval.
- Support refresh, revocation, expiry, key rotation and audit events.
- Verify webhook HMAC over the raw request body with constant-time comparison, timestamp tolerance, replay/idempotency protection and per-connector secret rotation.
- Store connector status separately from policy approval and require a real authenticated handshake before marking connected.

**Alternative:** keep external connectors entirely disabled and expose only a static informational catalog until the credential broker, adapters and independent security review are complete.

**Dependencies/resources:** Owner approval; secure secret manager/KMS; OAuth provider registrations and exact redirect URIs; connector-specific scopes; webhook signing contract; audit/rotation/incident response; legal/privacy review.

**Security/data implications:** do not place secrets in Recursive Earth state JSON, browser storage, logs, descendant modules or UI responses. No credential values were accessed, changed or transmitted. External sharing remains off by default.

**Verification criteria:** token never appears in client responses/logs; PKCE/state/nonce tests prevent CSRF and replay; refresh/revoke/expiry works; scopes are exact; webhook invalid signature/stale timestamp/replay is rejected; key rotation preserves service without exposing old keys; independent security review confirms no secret leakage.

**Approval/status:** credential architecture and all connector enablement require explicit Owner approval. Inspected; credential lifecycle absent from reviewed implementation; preferred/disabled alternative designed; no credentials/network/runtime tests; not independently verified.

## Finding SUPP-CONN-02 — arbitrary connector_key values can be registered without catalog allowlist validation

**Root cause:** the connection registration route accepts any string as connector_key and passes it to registerConnectionChannel(). The store does not resolve the value against getAvailableExternalConnectors() or bind the selected connector to its required auth mechanism, scope set, endpoint class and adapter. Non-Owner requests remain pending Owner review, but Owner approval is not preceded by a strict catalog membership check.

**Impact/evidence:** unsupported, misspelled or attacker-chosen connector identifiers can be persisted as governance channels. The current probe does not execute them, so this is not evidence of arbitrary remote code execution; it creates ambiguous approval records and a future adapter-dispatch risk if connector execution is later added without validation. No channel was registered.

**Preferred solution:** enforce a server-side connector registry keyed by immutable connector ID. Registration must reject unknown IDs, derive auth mechanism/scopes/allowed methods from the registry (never trust client values), bind an exact adapter version and approved endpoint class, and require Owner review for external directions. Connector adapter dispatch must use a closed allowlist, never dynamic import or user-supplied handler names.

**Alternative:** disable external_service channel registration until the registry and adapters exist; allow internal_bus channels only.

**Dependencies/resources:** Owner-approved connector catalog; SUPP-CONN-01 credential broker; versioned adapter registry; strict runtime schema validation; channel approval workflow.

**Security/data implications:** preserve existing channel records; do not silently rewrite unknown connector IDs. Unknown IDs must remain non-executable and clearly marked unsupported. No external call occurred.

**Verification criteria:** unknown connector ID is rejected at API and store boundaries; client cannot override required auth mechanism/scopes; adapter dispatch only resolves allowlisted IDs; retired adapter versions are blocked; Owner approval is bound to exact connector ID/version/direction/scope; fuzz tests reject malformed identifiers.

**Approval/status:** connector allowlist and registration policy require Owner approval. Inspected; no catalog membership validation confirmed statically; preferred/disabled alternatives designed; no source/channel/runtime test; not independently verified.

## Finding SUPP-CONN-03 — connector catalog exposes environment-variable names and credential-presence metadata to every authenticated user

**Root cause:** GET /api/governance/connections is authenticated but not Owner-only and returns getAvailableExternalConnectors() for all authenticated users. Each catalog item includes secret_env_var and credential_configured, exposing the names of server environment variables and whether each connector credential is configured.

**Impact/evidence:** secret values are not returned, which is a positive control, but non-Owner users can enumerate configured integration categories and server-side environment-variable naming. This is unnecessary infrastructure reconnaissance information for users who only need connector display names and approval status. No secret value was exposed or read.

**Preferred solution:** split public connector metadata from Owner-only configuration diagnostics. Non-Owners receive connector name, purpose, supported auth class and availability state only if needed; omit secret_env_var and credential_configured. Owner-only diagnostics may show configured/missing without ever returning values.

**Alternative:** keep the route but return a minimal catalog projection for all non-Owner roles and restrict detailed configuration metadata to requireOwner.

**Dependencies/resources:** role-specific API response schema; Owner-only diagnostics; UI update; regression tests for role-based field filtering.

**Security/data implications:** no secret value exposure was found; this is metadata minimization. Do not reveal variable names, token contents or configuration paths to descendants or external parties.

**Verification criteria:** Love/Steward/Restricted users cannot see secret_env_var or credential_configured; Owner can see only presence/absence; no response includes secret values; unauthenticated access remains denied; response tests enforce role-specific projections.

**Approval/status:** configuration visibility policy requires Owner approval. Inspected; authenticated non-Owner metadata exposure confirmed statically; preferred/minimal alternative designed; no route/source change or runtime test; not independently verified.

## Finding SUPP-CONN-04 — external URI guard is incomplete for future outbound requests and accepts HTTP

**Root cause:** evaluateConnectionRequest() accepts both http: and https: even though its error message says the endpoint must be https. Its SSRF check blocks selected host strings (localhost, loopback, metadata IP and common private IPv4 ranges) but does not resolve DNS and validate all resulting addresses, and does not comprehensively block IPv6 unique-local/link-local, IPv4-mapped IPv6, alternate numeric IP encodings, shared-address ranges or DNS rebinding. The current code only evaluates the URL; no outbound fetch is performed in this path.

**Impact/evidence:** there is no confirmed current SSRF because the inspected route does not fetch the URL. However, if a future connector adapter reuses this guard as its only egress protection, it could allow HTTP or a hostname resolving to private/internal infrastructure. The guard is not sufficient as a production outbound-request policy. No URL was contacted.

**Preferred solution:** before any outbound adapter exists, enforce HTTPS-only, parse and normalize hostnames, resolve DNS using a controlled resolver, reject if any A/AAAA result is loopback/private/link-local/ULA/multicast/reserved/metadata, pin the validated address for the connection, revalidate redirects and DNS changes, block credentials in URL, restrict ports, and use an egress proxy/firewall allowlist. Avoid following redirects to unapproved hosts.

**Alternative:** do not accept caller-supplied external_uri; use Owner-maintained connector endpoint IDs mapped to fixed, reviewed hosts.

**Dependencies/resources:** SUPP-CONN-01 connector adapters; SUPP-CONN-02 allowlisted connector registry; controlled DNS/egress proxy; IPv4/IPv6 address classification library; SSRF regression corpus.

**Security/data implications:** no network call is authorized by this audit. Keep external connector execution disabled until the egress policy is independently tested. Do not expose private/internal host details in error messages.

**Verification criteria:** HTTP rejected; private IPv4/IPv6 and mapped forms rejected; DNS names resolving to any prohibited address rejected; DNS rebinding and redirect-to-private tests blocked; only approved ports/hosts connect; connection uses validated pinned address; independent SSRF red-team test passes.

**Approval/status:** egress policy and any external network enablement require Owner approval. Inspected; partial guard and HTTP allowance confirmed statically; preferred/endpoint-ID alternatives designed; no network/runtime test; not independently verified.

## Remediation register and cycle acceptance

- SUPP-CONN-01: inspected; no OAuth/token/webhook credential lifecycle or connector adapter found; secure broker and disabled alternative designed; Owner approval required.
- SUPP-CONN-02: inspected; arbitrary connector_key is accepted without catalog membership binding; closed registry and internal-only alternative designed; Owner approval required.
- SUPP-CONN-03: inspected; non-Owner authenticated route exposes environment variable names/configured flags (not secret values); role-filtered response designed; Owner approval required.
- SUPP-CONN-04: inspected; URL guard accepts HTTP and lacks comprehensive DNS/IPv6 egress validation; HTTPS/DNS-pinned egress or fixed endpoint-ID alternative designed; Owner approval required.
- Existing Owner channel approval/revocation and no-secret-value response are preserved as positive controls.
- No credentials/tokens, external URL, webhook, connector, source/state/database/Supabase or production operation occurred; no runtime tests were run.
- **Canonical next action:** Cycle 202, following the verified Cycle 201 checkpoint. This supplemental audit does not alter the cycle sequence.
- **Cycle tally effect:** none; supplemental audit only.
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** four distinct connector credential, registry, metadata-disclosure and egress-security weaknesses have root causes, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. No connector or credential lifecycle is claimed as operational.
