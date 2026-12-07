# Recursive Earth — Authentication, Session Revocation and Governance Persistence Audit

**Cycle:** 74  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source audit; no authentication or governance actions executed.

## 1. Evidence inspected
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`:
  - `claimOwnerPassword()` around line 2622.
  - `revokeSession()` around line 2832.
  - `updateUserGovernance()` around line 2902.
  - `createPreOperationBackup()` helper around line 1880.
  - `persistToDisk()` around line 2570.
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`:
  - POST `/api/auth/logout` around line 558.
  - POST `/api/auth/claim-owner` around line 425.

## 2. RE-081 — Logout reports success even when durable session revocation may fail

### Root cause and evidence
`revokeSession(sid)` appends the session ID to `revoked_session_ids` and calls the void `persistToDisk()`, returning no outcome. The logout route calls it and then always clears the cookie and returns `{ ok: true }`. Because persistToDisk catches errors, the API cannot distinguish durable revocation from an in-memory-only revocation.

### Impact
If the state write fails, the current process may reject the token because the ID is in memory, but after restart the revocation may be lost and the old signed token may become valid again until expiry. The client has been told logout succeeded even though durable revocation was not proven. This is a security-sensitive instance of RE-073.

### Solution
Make session revocation a durable security transaction. Persist the revocation record with a failure-propagating commit; return success only after the authoritative revocation state is durable and verified. If persistence fails, keep the cookie cleared locally but return a clear server-side revocation-pending/failure result and alert; use a short token lifetime/independent revocation store only as an explicitly designed fallback, not as an assumed success.

### Alternative
Use a dedicated durable session/revocation store with unique session ID and transactional revoke semantics, subject to approved architecture and migration.

### Dependencies/security/data
RE-060/RE-073 typed persistence outcome; durable revocation index; session token verification path; fault injection and restart test. Never log bearer tokens or session secrets.

### Verification
Inject primary write failure during logout; assert route never returns durable-success. Restart server with failed revocation and prove token behavior matches documented pending/failure policy. Verify successful revocation remains rejected after restart, duplicate logout is idempotent, and unrelated sessions remain valid.

**Approval:** production auth/persistence changes require explicit Owner approval. No change made.  
**Exact next action:** add logout/revocation to Tier 0 persistence migration and build an isolated restart/failure test.

## 3. RE-082 — Owner claim and user-governance changes proceed when pre-operation backup fails

### Root cause and evidence
- `claimOwnerPassword()` calls `createPreOperationBackup('pre_owner_claim', ...)` but does not check whether it returned a manifest; it then changes password_hash/owner_claimed, records audit, calls persistToDisk and returns `ok: true`.
- `updateUserGovernance()` similarly calls `createPreOperationBackup('pre_user_governance', ...)` without checking the result, then changes role/permissions/password and persists.
- `createPreOperationBackup()` catches backup errors and returns null, so callers can continue after backup failure.
- This compounds RE-067 automatic pruning and RE-060/RE-073 persistence-result gaps.

### Impact
A critical Owner credential or permission change can proceed without the expected pre-operation backup. If the subsequent persistence also fails, the caller may receive success while the change is not durable. If the change is persisted but later requires rollback, the pre-change recovery point may be missing.

### Solution
For Owner claim, role/permission/password governance and other Tier 0 security mutations, require a successfully created and independently verified pre-operation backup before mutating persisted state. If backup fails, abort without changing the authoritative state. Then commit via typed durable persistence and return success only after verified primary commit.

### Alternative
Use a durable security-change journal that stores exact prior credential/permission state with integrity protection, but it must provide equivalent recovery guarantees and cannot replace the required backup without Owner approval.

### Dependencies/security/data
RE-067 backup preservation, RE-068 immutable verification, RE-070 migration backup gate, RE-060/RE-073 durable persistence, secret-safe audit. Never expose password hashes, claim secret or session tokens.

### Verification
Inject backup archive, manifest, verification and primary state-write failures. Assert Owner claim/governance changes are not applied or reported successful; verify exact original state bytes remain recoverable. On success, verify pre-operation backup before mutation and check the committed role/permission/password behavior after restart.

**Approval:** source changes to authentication/governance and backup gating require explicit Owner approval. No change made.  
**Exact next action:** add mandatory pre-op backup verification to Tier 0 security mutation proposal and test with isolated fixtures.

## 4. Positive controls observed
- Owner claim requires a configured 32+ character claim secret, timing-safe comparison, original Owner email and one-time unclaimed state.
- Owner governance route is protected by requireAuth and requireOwner.
- Logout route requires authentication.
These controls are valuable but do not compensate for a missing durable commit result.

## 5. Cycle acceptance and preservation

Read-only source inspection only. No login, logout, Owner claim, permission change, session revocation, backup or live state mutation was executed. No tests run. No source, database, backup, permissions, secrets, canonical roots or protected descendants changed.

RE-081 and RE-082 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action.

**Next cycle:** Cycle 75 — inspect the actual session token verification and revocation lookup path, including token expiry, signature, revoked-ID retention and restart behavior; refine the session security remediation without using production tokens.
