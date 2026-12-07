# Owner First-Run Claim Throttling and Backup/Durability Audit

**Cycle:** 167  
**Scope:** unauthenticated first-run Owner claim, failed-attempt throttling, scrypt input bounds, pre-operation backup gating and durable claim commit.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only source inspection. No claim attempt was submitted, no claim secret/password/environment value was read, and no backup or authentication state was changed.

## Positive controls

- server.ts, blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b, lines 425–458: claim route is intentionally unauthenticated for first-run bootstrap; it requires string email/password fields and delegates claim state checks to store.
- server/store.ts, blob 030aee399229c5a0a5975eac80343fec101173f3, lines 2622–2655: claim is disabled if environment passcode is active or owner_claimed is true; requires configured RECURSIVE_EARTH_OWNER_CLAIM_SECRET of at least 32 characters; uses length check plus timingSafeEqual; validates the normalized original Owner email before accepting.
- server/security.ts, blob 56a6032d9ed2dad5121737139d649e19261c70ae, lines 12–29: password hashes use scrypt and timing-safe comparison.
- The failed-claim incident does not log the supplied claim secret or account identifier.
- The global API rate ceiling and suspicious-probe monitor exist, but their placement/enforcement limitations are described below and in RE-251/RE-252.

## Finding RE-254 — first-run Owner claim does not enforce the recorded IP isolation before processing another claim attempt

### Evidence

- server.ts lines 425–432: /api/auth/claim-owner has no requireAuth or early getActiveActorIsolation(ip:...) check; it calls store.claimOwnerPassword() immediately after basic type validation.
- server.ts lines 433–447: only after claimOwnerPassword() fails does it call recordSecurityIncident(trackAnomaly:true) and return 429 when anomalyTriggeredRateLimit/temporaryIsolationApplied is true.
- requireAuth() does check getActiveActorIsolation(ip:clientIp) before token verification, but the public first-run claim route does not use requireAuth and does not perform an equivalent early IP isolation check.
- server.ts global API rate limiting runs after the global JSON parser and allows up to 240 requests/minute/IP when enabled. The suspicious-probe threshold is also evaluated after the claim attempt.
- store.claimOwnerPassword() verifies the environment claim secret before password hashing; invalid secrets do not reach scrypt. Thus the primary repeat-attempt cost is request parsing and incident/audit persistence, not repeated scrypt for invalid secrets.
- recordSecurityIncident() also causes synchronous audit/state persistence (RE-250 write-amplification evidence), so failed attempts still consume storage I/O before the route returns 429.
- No claim attempts were submitted.

### Root cause and impact

The claim route relies on post-failure anomaly recording to signal rate limiting, but does not check the resulting IP isolation at the beginning of the next request. A source already isolated by the anomaly monitor can continue reaching claimOwnerPassword() and generating another incident/audit write before receiving 429. This weakens the intended pre-auth protection and increases resource use. It does not bypass the 32-character environment secret check or directly grant Owner authority.

### Preferred remediation

1. Add a dedicated pre-auth claim admission middleware before claimOwnerPassword(): resolve trusted client IP, check active IP isolation and apply a bounded claim-specific token bucket.
2. Keep the existing post-failure incident record, but do not rely on it as the first throttle.
3. Ensure rate rejection occurs before claim-secret comparison, backup creation, scrypt and audit persistence.
4. Use progressive cooldown and bounded counters; do not permanently lock the legitimate Owner out after mistakes.
5. Preserve the fixed generic failure response and never log claim secret/password.
6. Keep the claim route's one-time owner_claimed guard and constant-time secret comparison.

### Alternative

If a dedicated limiter is not ready, add the same early active-IP-isolation check used by requireAuth plus a bounded per-IP counter. This is temporary; a claim-specific quota and body cap are still recommended.

## Finding RE-255 — Owner claim proceeds without confirming pre-operation backup success

### Evidence

- server/store.ts lines 1900–1938: createPreOperationBackup() returns BackupManifest on success or null on failure; failure is audited but not thrown.
- server/store.ts lines 2671–2674: claimOwnerPassword() calls createPreOperationBackup('pre_owner_claim', ...) but ignores its return value, then changes owner.password_hash and owner_claimed.
- Therefore, if backup creation fails, the Owner claim continues and mutates authentication state without the intended pre-operation snapshot.
- The claim method later calls recordAudit() and persistToDisk(), but persistToDisk() returns void and catches write failures. The method returns {ok:true,user} without checking lastPersistError or a durable commit result. This is a route-specific revalidation of RE-160's persistence false-success, not a new finding ID.

### Root cause and impact

The pre-operation backup API exposes failure through null, but the critical Owner-claim caller ignores it. The subsequent persistence API also does not provide a commit result. A failed backup can therefore be followed by a claim mutation, and a failed state write can still be reported as a successful claim. In the latter case, the in-memory session/token may work until restart while the persisted Owner claim/password state remains old. No disk failure was induced.

### Preferred remediation

1. Require a successful pre-operation backup manifest before mutating the Owner password/claim state; if null, abort with a safe retryable error and leave state unchanged.
2. Make the claim transition transactional: build a candidate state, hash password with bounded KDF, persist candidate atomically, verify primary/last-good commit, then publish state and issue the session token.
3. Do not set owner_claimed or issue a token until durable persistence confirms success.
4. If persistence fails, retain the prior state, preserve the pre-operation backup, return a safe failure/correlation ID, and require controlled recovery.
5. Make the backup and persistence result explicit return values rather than relying on void methods or lastPersistError side channels.
6. Add fault injection for backup failure, primary write failure, last-good write failure, fsync failure and restart after uncertain commit.

### Alternative

If a full transactional claim refactor cannot be approved immediately, check the backup result and block on null, then check persistence status immediately after persistToDisk and do not issue a token on failure. This is an interim safeguard; it must be backed by tests because the current void persistence API can still hide partial commit states.

## Scrypt resource-bound revalidation — RE-253

- hashSecret()/verifySecret() use synchronous crypto.scryptSync with no explicit password byte-length ceiling.
- Owner claim checks only password.length >= 8 and does not impose a maximum before hashSecret().
- The normal login path also calls verifySecret synchronously before failed-attempt throttling (RE-253, Cycle 166).
- In Owner claim, scrypt is reached only after the caller supplies the correct high-entropy 32+ character environment secret and matching Owner email; the claim is one-time. This narrows exposure but does not justify unbounded input or synchronous event-loop work.
- Extend RE-253 acceptance criteria to cover claim password max bytes and bounded async KDF/worker capacity. Do not assign a duplicate finding ID.

## Verification

- Claim rate tests: repeated invalid secrets from an isolated IP are rejected before claimOwnerPassword() and before another incident write; a valid Owner can still claim after cooldown.
- Validate that rate limits do not disclose Owner email or whether the secret matches.
- Password tests: reject overlong UTF-8 byte length before scrypt; minimum/maximum boundaries; existing hash compatibility; asynchronous KDF concurrency cap.
- Backup tests: injected createPreOperationBackup failure returns null and claim state remains byte-for-byte unchanged.
- Persistence tests: injected primary/last-good/fsync failure never returns successful claim or issues a token; restart sees either prior state or fully committed claimed state, never ambiguous half-state.
- Confirm no secret/password appears in audit logs, backups, responses or console output.
- Run existing auth/backup/persistence regression suite and independent diff review after approval.

## Approval and status

**Owner approval required:** claim limiter/cooldown, password byte ceiling/KDF behavior, backup-required policy and transactional Owner claim semantics.

**Status:** RE-254 post-attempt throttling gap and RE-255 ignored backup result confirmed statically; RE-160 and RE-253 cross-referenced; no claim attempt, secret read, backup operation, code change or runtime test; not independently verified.

**Exact next action:** Owner review of pre-auth claim admission and mandatory backup/durable-commit gates. After approval, implement isolated tests with fake secret/hash and fault-injected backup/persistence adapters before changing the live claim route.
