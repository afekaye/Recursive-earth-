# Application-side Owner authorization and capability signing boundary

Status: design proposal for independent security review; no implementation or production authorization.
Date: 2026-12-12
Continuity: Recursive Earth / Agent 2 / Issue #200 / PR #199 / PR #201 / PR #202 / PR #203 / PR #204 / PR #205.

## 1. Evidence gates already passed

This proposal is deliberately downstream of the existing application backup and capability-journal gates.

### Application backup compatibility (PR #203)

At PR #203 exact head `d83281e039533d713e48a898fea223daa3aad613`, application verification passed.

- AT-132 compares the application backup manifest to the exact compressed state snapshot: raw/compressed byte counts, plaintext and archive SHA-256 digests, record counts, and audit history at snapshot time.
- AT-133 restores an encrypted application backup and independently compares the primary-file SHA-256, record counts, promoted `.last-good` bytes/state, in-memory state, and merged audit history. It checks that post-snapshot live audit entries and export/import/approval/completion audit events survive.
- Existing AT-128 exercises failed encrypted-restore rollback: exact primary and `.last-good` bytes, durable state and pre-restore audit history are retained; uncommitted approval/restore audit entries are rolled back in memory while the persistence diagnostic remains.
- Existing AT-129 proves restore aborts before the pre-operation backup when the approval audit cannot be durably committed.

Exact-head CI: application run 49032974371 and native run 49032974365, both successful.

### Capability-journal failure matrix (PR #204)

At PR #204 exact head `7a67920bf8a2ea76b74c08ec61522ab533105136`, both workflows passed:

- Application run 49035514032: all four jobs successful; persistence/authorization suite 312/312.
- Native run 49035514047: both `native-dirfd-core` and `systemd-isolation` successful.

The added matrix checks incomplete staging after create/write/file-sync interruption; publication interruption before/after directory sync; torn records; hash-chain tampering; invalid and non-Ed25519 public keys; and the 8,192-record fail-closed capacity boundary. The existing service runtime test independently verifies crash-after-durable-consumption, restart replay rejection and concurrent single-use fencing.

These are CI/test-runtime results, not production integration or physical power-loss qualification.

## 2. Current application authorization facts

Read-only inspection of the existing code establishes:

- `requireAuth` validates a local session token or the verified Supabase sign-in fallback, checks session revocation, reloads the current user from the local store, rejects suspended users and sets `req.authUser` plus `req.sessionId`.
- `requireOwner` currently checks that the reloaded user's current role is `owner`. It records a critical security incident for a non-owner attempt.
- `store.getOwnerId()` identifies the canonical Owner profile. A future capability issuer should require both the current `owner` role and equality with this canonical Owner ID; role text alone is insufficient.
- Local session tokens are HMAC-SHA256 signed with `SESSION_SECRET`, with an ephemeral in-memory fallback if that variable is absent. This is a session-token mechanism, not a durable asymmetric capability-signing key.
- Owner login/claim flows durably audit successful authentication before issuing the normal session token. Supabase Auth fallback is verified server-side, mapped to the local Owner profile, and converted to a local session.
- `store.recordAuditDurably()` returns an explicit `persisted` result and rolls back an uncommitted audit event on persistence failure.
- Owner backup, restore and audit routes are protected by `requireAuth` and `requireOwner`. The existing restore path also has a separate explicit confirmation phrase and mandatory pre-operation backup.

No existing application-side archive capability issuer or dedicated Ed25519 private-key custody mechanism was found in the inspected files.

## 3. Proposed trust boundaries

```text
Owner UI
  |
  | bearer session; explicit action
  v
Recursive Earth API
  |
  +-- requireAuth: verify token, current user, revocation, suspension
  |
  +-- requireOwner: current role AND canonical Owner ID
  |
  +-- capability policy: fixed operation allowlist, resource scope, expiry
  |
  +-- durable issuance audit
  |
  +-- OwnerCapabilitySigner interface
  |      private key remains inside app-side signer boundary
  |      returns signature only; never returns private key bytes
  |
  +-- authenticated local IPC as app service UID
         |
         v
  Isolated archive service
      peer UID/GID + protocol validation
      pinned Ed25519 public key / key ID
      capability signature, expiry, audience and scope validation
      durable single-use nonce journal
      descriptor-relative archive access
      independent manifest verification and receipt
```

The archive service must not decide who the Owner is. It trusts only a signature from a pinned application signing key after enforcing its own peer-identity, protocol, operation, scope, expiry and replay checks. The application must not treat a valid service peer as proof of Owner authorization.

## 4. Issuance policy: narrow first operation

The first application integration, if separately approved, may issue only:

- operation: `archive.verify`;
- storage domain: `receipt-archive`;
- archive identity: one configured archive ID, never a client-supplied path;
- manifest generation and SHA-256: obtained from a service-side read-only inspection response, never accepted from the browser;
- one UUIDv4 nonce;
- a short expiry, initially no more than 30 seconds;
- one fixed audience identifying the archive service.

No generic signer endpoint, arbitrary operation string, path, filesystem name, UID, GID, cleanup flag, or caller-selected public key is permitted. No append, backup, restore, quarantine, cleanup, checkpoint or state mutation capability is included in this first integration.

### Service-side inspection challenge

The application needs the current manifest generation and digest before it can sign a scope-bound capability. Add a read-only service operation (proposed name `archive.describe`) that:

- is available only to the configured application peer UID/GID;
- returns the configured archive ID, verified manifest generation and exact manifest SHA-256;
- returns no arbitrary paths, file contents, private data or mutation handle;
- performs an independent archive verification and obtains a consistent snapshot;
- has strict request/response size and timeout limits.

The subsequent `archive.verify` request must independently re-check the manifest bytes and generation against the signed scope. A stale or changed manifest rejects the request. The application must not accept manifest fields supplied by the browser.

## 5. Proposed signed payload version 2

The current test-only version 1 payload proves operation/domain/archive/generation/digest binding but does not identify the application Owner session or key ID. Do not silently expand version 1. Before application integration, introduce a separately versioned, strict version 2 contract:

| Field | Purpose |
|---|---|
| `version` | Exact protocol version 2 |
| `keyId` | Selects one pinned Ed25519 public key |
| `issuer` | Fixed Recursive Earth application identifier |
| `audience` | Fixed archive-service identifier |
| `authorizationId` | UUID linking issuance audit, service receipt and result audit |
| `ownerSubject` | Canonical Owner profile ID |
| `sessionBindingSha256` | Domain-separated SHA-256 binding to the active local session ID; raw session ID is never sent |
| `nonce` | UUIDv4, single-use durable replay key |
| `issuedAt`, `expiresAt` | Canonical UTC timestamps; maximum 30-second validity for initial verify |
| `operation` | Exact allowlisted operation `archive.verify` |
| `storageDomain` | Exact value `receipt-archive` |
| `archiveId` | Service-configured archive identity |
| `expectedGeneration` | Non-negative safe integer |
| `expectedManifestSha256` | Exact 64-character lowercase SHA-256 digest |

The payload must have an exact field set, canonical field order/serialization, strict types, no duplicate keys, no unknown fields and no implicit defaults. The signature is Ed25519 over the canonical payload bytes. The service must pin `keyId` to a configured public key and require Ed25519 key type.

The version 2 durable journal record should retain the nonce, key ID, authorization ID, Owner subject, session-binding digest, capability digest, operation, storage domain, archive ID, expected generation/digest, consumption timestamp, sequence, previous hash and record hash. No bearer capability or private key is written to the journal.

## 6. Application authorization sequence

A future issuer should execute this exact sequence:

1. Accept only a same-origin, authenticated API request with a strict JSON body and CSRF/origin policy appropriate to the existing bearer-token model.
2. Run the existing `requireAuth` and `requireOwner` guards.
3. Re-read the current user from the store. Require `user.role === 'owner'`, `user.id === store.getOwnerId()`, a non-empty `req.sessionId`, and a session that is still not revoked. Recheck immediately before signing to reduce revocation races.
4. Apply per-Owner and per-IP rate limits and reject any active security isolation.
5. Obtain the archive identity, verified generation and manifest digest from `archive.describe`; do not trust browser-supplied scope.
6. Generate `authorizationId` and nonce server-side; construct the exact fixed-scope version 2 payload.
7. Durably record `OWNER_ARCHIVE_CAPABILITY_ISSUE_REQUESTED`. If `recordAuditDurably().persisted` is false, stop without signing or contacting the archive service.
8. Ask the dedicated signer to sign the canonical payload. The signer must refuse missing, malformed, expired, wrong-algorithm or unapproved key configuration.
9. Durably record `OWNER_ARCHIVE_CAPABILITY_ISSUED` with authorization ID, Owner ID, key ID, operation, archive ID, generation, manifest digest, expiry and a digest of the nonce/capability. Never log the signature or capability bearer value. If this audit cannot be persisted, do not transmit the capability.
10. Send the signed capability over the already peer-authenticated local IPC channel. The service independently validates it and durably consumes its nonce before acknowledging.
11. On response, verify the service receipt is bound to the same authorization ID, nonce, archive, generation and digest. Durably record a result event with the receipt sequence/hash and outcome.
12. If the response is lost, do not mint a retry with the same nonce. Query service receipt/status using a separately authorized, read-only reconciliation path; otherwise require a fresh Owner request and new capability.

A successful signature is not a successful archive operation. Only a valid service receipt after durable nonce consumption and independent verification can establish service-side completion.

## 7. Key custody, rotation and recovery

- Use a dedicated Ed25519 key, independent from `SESSION_SECRET`, Supabase keys, encryption passphrases, RECOIN keys and all application data-signing keys.
- Do not derive the capability private key from the session HMAC secret and do not use the ephemeral session-key fallback.
- Do not generate a production signing key automatically on application startup. Missing, invalid, wrong-type, mismatched or unreadable key configuration must disable capability issuance and fail closed.
- Preferred interface: `OwnerCapabilitySigner.sign(canonicalPayload)` plus `keyId` and public-key fingerprint. The private key is not returned to route handlers.
- Initial file-backed implementation, if selected after review: key file outside the application data/backup root; fixed configured location; no symlink following; regular-file and ownership/mode checks; application-UID read access only; bounded read; key type/fingerprint validation; key bytes never logged or copied into state backups. An Owner-controlled secret manager/HSM adapter may implement the same interface later.
- The archive service receives only the pinned public key(s). Private key material never crosses IPC.
- Rotation is an explicit Owner-controlled ceremony: provision new key ID and public key, verify fingerprint out of band, activate one key, then revoke the old key. Preserve old journal records and key IDs. No automatic fallback to an unknown key and no journal reset on rotation.
- The current journal has no compaction path. Capacity exhaustion remains fail-closed until a separately reviewed, lossless compaction/checkpoint design exists.
- Recovery must require Owner-controlled offline recovery material and a documented re-provisioning process. Do not store private signing material in Supabase, the application database, normal backups, GitHub secrets in the repository, or RECOIN.

## 8. Revocation and residual risk

The service currently verifies a short-lived signed assertion and durable one-use nonce; it does not independently query the application session database. Therefore, revoking an application session after issuance does not automatically revoke an already signed capability. For the initial read-only verification operation, limit this exposure with a 30-second maximum lifetime, single-use nonce, peer UID/GID checks and immediate pre-sign revocation recheck.

Before any future mutation capability, require a separately designed revocation/authorization epoch check at the service commit boundary, plus explicit Owner step-up authentication and a human confirmation bound to the exact operation, resource and digest. A normal 12-hour session must not count as recent step-up authentication. Do not infer a step-up timestamp from the current session schema; it does not presently carry one.

A compromised application process with access to the signing key can issue capabilities within the key's allowed service scope. The service's peer identity and fixed operation allowlist reduce exposure but do not eliminate that threat. A separate signer process or hardware-backed signer could reduce key extraction risk, but does not by itself prove the Owner was authenticated; it would still need a narrowly authenticated signing policy.

## 9. Required independent-review checklist

Before implementing the application signer, reviewers should challenge:

- canonical Owner identity: current role plus canonical Owner ID, and behavior if multiple owner-role profiles exist;
- local and Supabase-auth login paths, local session conversion, session revocation races and session expiry;
- exact version 2 canonicalization and cryptographic test vectors;
- key file permissions, symlink/race handling, process memory exposure, rotation, revocation and disaster recovery;
- whether the service-side describe/verify pair is a consistent snapshot and resistant to stale-manifest TOCTOU;
- durable audit ordering, audit-write failure behavior and lost-response reconciliation;
- IPC peer UID/GID and public-key pinning under real systemd isolation;
- rate limits, denial-of-service and journal capacity exhaustion;
- nonce replay after every crash boundary and malformed journal startup;
- logging/redaction, data minimization and secret exclusion from backup/export;
- migration/versioning behavior and fail-closed handling of unknown key IDs or protocol versions.

## 10. Required application tests before any integration approval

1. Non-owner and non-canonical Owner ID are rejected before signer invocation.
2. Suspended, revoked, expired and missing-session requests are rejected.
3. Session revocation between initial route guard and signing is rechecked and blocks issuance.
4. Owner audit persistence failure prevents signing and IPC.
5. Signing-key missing, malformed, wrong algorithm, wrong fingerprint, unsafe permissions and symlink substitution fail closed.
6. Browser-supplied operation, archive ID, path, generation, digest, key ID or nonce are ignored/rejected.
7. Manifest changes between describe and verify reject the capability.
8. Wrong audience, issuer, key ID, Owner subject, session binding, expiry and operation are rejected.
9. Duplicate nonce and concurrent use produce one durable winner.
10. Crash after durable consumption but before response is reconciled without reusing the nonce.
11. Service receipt and application audit events correlate by authorization ID without persisting capability secrets.
12. Existing Owner login, session revocation, backup, restore, audit and 312-test application suites remain unchanged and green.

## 11. Explicit non-goals and approval boundary

This PR contains design documentation only. It does not modify `server.ts`, `server/security.ts`, `server/store.ts`, production configuration, database schema, service UID, permissions, deployments, live archives, backup/restore callers or RECOIN.

No private key is generated or provisioned. No application capability endpoint is created. No production capability is issued. The current test-only version 1 helper remains test/development-only.

Independent review must approve the trust model, version 2 contract, key custody and failure semantics before implementation. A separate explicit Owner authorization is required before any production integration, mutation capability, deployment, database or permission change.
