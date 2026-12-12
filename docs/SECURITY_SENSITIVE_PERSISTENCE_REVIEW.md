# Security-Sensitive Persistence Review

**Status:** read-only source audit and test design; no production implementation.
**Source baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.
**Reviewed source blobs:**
- server/store.ts — 030aee399229c5a0a5975eac80343fec101173f3
- server.ts — 3342b3c8422bfbcc060c236d071ca68e5b3f853b
- server/security.ts — 56a6032d9ed2dad5121737139d649e19261c70ae
**Scope:** session revocation and adjacent authentication, credential, policy, channel, IP-exception and security-isolation mutations.

No live sessions, credentials, backup files, database rows, canonical roots or descendants were accessed or changed. This review assigns no new RE issue ID or 500-cycle number.

## 1. Executive findings

The reviewed code contains a high-priority durability gap in server-side session revocation and a wider class of security-sensitive mutations that publish in-memory changes or success responses without a verified persistence result.

The common root cause is the existing void-returning persistence API: callers cannot distinguish a durable commit from a caught write failure. In security paths, that can make a revocation, suspension, permission restriction, policy change or isolation appear successful while its durable state remains unchanged.

### Finding A — session revocation can be acknowledged without durable revocation

In server/store.ts, isSessionRevoked checks the persisted-state array revoked_session_ids. revokeSession appends the SID to the live array and calls persistToDisk(), but returns void and does not inspect a commit result.

In server.ts, POST /api/auth/logout calls revokeSession, clears the browser archive cookie, and always returns {ok:true}. It has no way to know whether the revocation was committed.

Authentication middleware and the project-archive browser route both check isSessionRevoked before accepting a locally signed session token. Therefore:
- During the current process, the in-memory SID is denied after revokeSession appends it, even if the disk write failed.
- If the write failed and the process restarts from the previous durable state, the SID may be absent from revoked_session_ids.
- If the same SESSION_SECRET remains configured across restart, the still-unexpired token can then verify and may be accepted again. This is a conditional failure path, not evidence that any actual session has been restored.
- If SESSION_SECRET is absent, server/security.ts uses a newly generated in-memory signing key at boot, so restart invalidates previously signed tokens. That fallback does not remove the durability defect when a stable SESSION_SECRET is configured; it is also a separate session-continuity limitation.

The session token carries uid, email, role, sid and a 12-hour exp. The verifier checks signature and expiry. The reviewed token payload has no credential/authentication version, and the reviewed store has no active-session registry; the revocation list is the server-side per-SID invalidation mechanism.

**Required resolution:** logout must not return success until the revocation has a verified durable receipt. Keep the SID denied in the current process on any failed/indeterminate attempt, report a retryable service failure rather than false success, and prevent normal authenticated service from starting if revocation-state integrity cannot be established. For the residual case where the only durable store cannot record the revocation before a crash, evaluate an independently durable revocation authority or a safe global signing-key/session-epoch invalidation procedure. Do not claim restart-safe revocation when every durable channel failed.

### Finding B — password changes do not explicitly invalidate previously issued sessions

updateUserGovernance can replace a user's password_hash. The signed token's verified fields do not include an auth_version or password-generation claim, and the reviewed update method does not revoke existing SIDs. A previously issued, otherwise-valid token can therefore remain usable until its 12-hour expiry unless it is individually revoked or the user's role is changed to suspended.

**Required resolution:** decide and document the credential-change policy. The secure default is to invalidate all sessions for the affected user on password reset/change, using a durable user auth-version/session-generation or a durable session registry. Credential change and invalidation must be one committed transaction. Do not attempt to enumerate all sessions from the current SID-only tombstone list; no such active-session index is present in the reviewed code.

### Finding C — multiple Owner-controlled security restrictions can report success before durable commit

The following methods mutate the live state, call recordAudit and/or persistToDisk, and return a success-shaped result without a verified commit result:

| Method | Security-sensitive effect | Failure consequence after restart |
|---|---|---|
| createLoveUser | Creates user identity, password hash, permissions and wallet, then records audit and starts Supabase profile sync after unchecked persistence | New identity/permissions may be reported as provisioned and synced while local state remains uncommitted |
| updateUserGovernance | Role, clearance, permissions and password hash | Role/permission restriction or credential change may revert; the method also starts profile sync after unchecked persistence |
| updateSector | Changes sector status, access policy and governance notes; ignores nullable pre-operation backup and starts Supabase sector sync after unchecked persistence | A sector restriction can revert or remote/local sector policy can diverge |
| updatePolicies | Global access, external integration, sharing, commercialization and hardware policy; hardware profile statuses are also changed | A restrictive policy may revert; the method starts Supabase policy sync regardless of local commit result |
| updateAntiRePolicy | Source/IP protection, signed-descendant, anomaly rate-limit, isolation and extraction policy | A protection setting may revert |
| updateEcosystemConfig | Owner pauses/isolates/reactivates POSITIVE or NEGATIVE face and changes quotas, autonomous-experiment and destructive-sandbox policy | An isolation/pause or restrictive sandbox policy may revert after restart despite an ok result |
| revokeIpException | Marks a time-bound IP/source inspection exception revoked | An unexpired exception may become active again |
| updateConnectionChannelStatus | Revokes, blocks or suspends a governed connection channel | A previously approved channel may become approved again |
| updateOsProfileStatus | Revokes or changes authorization/Owner approval for an OS interoperability profile | A previously authorized profile may become authorized again |
| recordSecurityIncident | Persists incident and may apply temporary actor isolation | A reported isolation may disappear after restart if its state was not committed |
| clearActorIsolation | Marks an isolation inactive | The Owner may be told it was cleared although the prior active isolation returns after restart |
| grantIpException | Grants a time-bound exception | The exception may be active in memory but absent after restart; success can be reported without durable grant |

These are source-confirmed ordering/contract risks at the cited revision. They do not establish that any production write actually failed or that any real permission was bypassed.

## 2. Additional route-level observations

- POST /api/auth/logout clears the archive cookie even though server-side revocation has no success/failure result. Cookie clearing is not equivalent to invalidating a copied bearer token.
- POST /api/owner/users returns HTTP 201 whenever createLoveUser reports ok; it does not independently verify identity, wallet and audit commit.
- PATCH /api/owner/users/:id returns the updated user whenever updateUserGovernance reports ok; it does not independently verify persistence.
- PATCH /api/owner/sectors/:id trusts updateSector's returned sector and does not verify the local commit before remote sync.
- PATCH /api/owner/policies returns the new policies and hardware profiles immediately after updatePolicies.
- PATCH /api/owner/ip-protection/policy returns the updated policy immediately.
- DELETE /api/owner/ip-protection/exceptions/:id returns HTTP 200 when revokeIpException returns true, which is currently independent of persistence success.
- The connection-channel and OS-profile routes similarly trust their store method's success result.
- PATCH /api/descendants/:id/policy returns the mutated descendant without verifying a durable commit; the store method also attempts Supabase descendant sync after the unchecked write.
- The Owner GAME-SECTOR governance route returns the updated module after the unchecked store write.
- Owner creation-registry lifecycle actions call updateCreationLifecycle; the store ignores the nullable pre-operation backup result, changes related access/governance state and returns success after an unchecked write.
- Owner RECOIN policy updates similarly ignore the pre-operation backup result and return the updated policy after unchecked persistence.
- PATCH /api/owner/creation-registry/:sourceId returns success after updateCreationLifecycle even though its pre-operation backup result and final persistence result are unchecked.
- PATCH /api/owner/recoin/policy returns the policy immediately after the unchecked backup and persistence calls.
- PATCH /api/owner/ecosystems/:face returns the updated face configuration after unchecked persistence; isolation/pause state is not verified.
- POST /api/governance/connections/:id/probe returns HTTP 200 for an allowed probe after the unchecked usage_count write.

The exact routes should be rechecked if their source revision changes; this document is anchored to the source baseline above.

## 3. Shared remediation contract

All these methods should use the same candidate-state transaction and durable-commit contract defined in the main persistence remediation design.

1. Validate the actor, target, patch and current policy exactly as today. Do not weaken Owner authorization, role constraints, scope checks, or security controls.
2. Construct a detached candidate state; do not mutate the currently published state before commit.
3. Include the security event/audit record and required outbox item in the candidate transaction.
4. If the operation requires a pre-operation backup, require a verified persisted backup receipt. Null, malformed, mismatched or unverified backup means no mutation.
5. Commit the candidate through the common generation/commit-pointer protocol and verify the durable receipt.
6. Only after verified commit publish the candidate and dependent derived state (session revocation index, descendant seals, policy caches or channel evaluation state).
7. Only after commit may remote profile/policy/audit effects be enqueued or delivered.
8. Return success only after the required commit is verified. Return a structured retryable persistence-unavailable result for not_committed or indeterminate outcomes.
9. For a security restriction, apply an immediate in-process deny overlay while persistence is unresolved; do not convert an uncertain durable state into an allow decision.
10. Startup must verify security-state integrity before accepting authenticated traffic. If the revocation/policy generation is missing, corrupt, inconsistent or indeterminate, enter recovery-required/read-only or authentication-deny mode rather than trusting a possibly stale allow state.

### Session-specific design requirements

- Store revocation tombstones with an expiry boundary or another bounded lifecycle so expired SIDs can be safely retired only after their tokens can no longer verify. The current string-array representation contains no expiry metadata; do not prune it by arbitrary count.
- Treat duplicate revoke requests idempotently.
- Logout success requires durable revocation; browser cookie clearing alone is not proof.
- Credential change/reset should advance a durable per-user auth generation or invalidate every active session through a durable registry. Every verifier must enforce that generation.
- Define the behavior for stable SESSION_SECRET, ephemeral fallback key, multi-instance deployment and key rotation. A process-local in-memory deny list is not a cross-process revocation authority.
- Never store raw bearer tokens in the revocation ledger; use the existing opaque SID or a keyed digest with a documented rotation strategy.

## 4. Targeted failure-injection test matrix

These tests must use synthetic identities/tokens and isolated temporary storage. No real Owner credentials, sessions, production backups or Supabase rows.

| Test | Injected boundary | Required assertion |
|---|---|---|
| S-01 | Revoke succeeds and verified commit completes | Logout returns success; the same SID is rejected by normal auth and archive auth after a fresh store instance starts |
| S-02 | Primary generation write fails | Logout does not return success; SID is denied in the current process; persistence outcome is explicit |
| S-03 | Last-good/previous-generation write fails after primary write | Outcome is not falsely reported as committed; recovery behavior is deterministic; no 200 logout response |
| S-04 | Commit pointer flush/verification is indeterminate | SID remains denied in-process; store enters recovery-required; no authenticated writable startup until reconciliation |
| S-05 | Process restart after successful revoke | Fresh store rejects the old token while a different unrevoked token remains valid |
| S-06 | Duplicate logout/revoke request | Idempotent result; exactly one durable tombstone/audit identity |
| S-07 | Stable signing secret across restart | Test specifically proves that durable SID revocation, not incidental signing-key rotation, rejects the old token |
| S-08 | Missing SESSION_SECRET fallback | Confirm restart invalidates old tokens; do not mistake this for proof of durable revocation |
| S-09 | Password reset while a token is active | The documented auth-generation/session policy invalidates old tokens after commit and across restart |
| S-10 | Password reset commit fails | Old credential/session generation remains authoritative; no profile sync or success response |
| S-11 | Role suspension or permission removal fails to commit | No success response or remote profile sync; previous durable state remains authoritative; security routes fail closed during uncertainty |
| S-12 | Connection channel revoke/block fails to commit | No success response; channel cannot be treated as safely revoked until durable commit; startup does not silently restore stale allow state |
| S-13 | IP exception revoke fails to commit | No success response; exception remains denied in-process; restart cannot silently treat an uncommitted revocation as successful |
| S-14 | OS interoperability profile revoke fails to commit | No success response; profile is not represented as durably revoked |
| S-15 | Anti-RE policy tightening fails to commit | Immediate in-process enforcement plus recovery-required; no claim of durable protection until verified |
| S-16 | Temporary isolation incident commit fails | Caller does not report durable isolation; current process denies; recovery/startup behavior is explicit |
| S-17 | Clear-isolation commit fails | Caller does not report successful clearing; existing restriction remains in force |
| S-18 | Outbound profile/policy/audit adapter observes calls | Zero remote calls before local verified commit; post-commit delivery is retryable and idempotent |
| S-19 | Descendant access/export/share policy update fails to commit | No success response or Supabase sync; prior durable policy remains authoritative; descendant seal is not published from an uncommitted candidate |
| S-20 | GAME-SECTOR module pause/lock fails to commit | No success response; module remains denied in-process while unresolved; restart does not silently publish an old allow state |
| S-21 | Creation-registry quarantine/retire or OS-profile revoke fails mandatory pre-operation backup | No related mutation; previous state remains unchanged; no success response |
| S-22 | RECOIN policy tightening or disablement fails mandatory pre-operation backup or commit | No policy mutation or success response; previous durable policy remains authoritative; no reward/issuance side effect is enabled by an uncommitted candidate |
| S-23 | Governed channel usage counter commit fails after an allowed probe | Probe result must not claim a durable quota increment; counter and audit receipt must be committed together; retries must not double-count or lose the usage event |
| S-24 | New user identity/wallet commit fails | No HTTP 201 or Supabase profile sync; no partial local identity, wallet or audit record |
| S-25 | Sector access-policy restriction fails pre-operation backup or state commit | No success response or Supabase sector sync; previous durable access policy remains authoritative |
| S-26 | Ecosystem face isolation/pause or destructive-sandbox restriction fails to commit | No success response; apply a deny overlay while unresolved; restart must not silently reactivate a face or destructive capability from stale state |

### Minimum independent verification

- Fresh RecursiveEarthStore instance after each simulated restart.
- Read back the committed state from disk; do not inspect only the original object's memory.
- Run both normal API authentication and the project-archive cookie/bearer authentication path.
- Assert exact HTTP status/body for logout and Owner mutation routes.
- Assert no outbound adapter invocation before verified local commit.
- Verify a successful revoke survives restart with the same stable signing key.
- Include split primary/last-good writes and pointer-flush uncertainty.
- Run existing persistence/security tests, TypeScript checks and production build on the exact tested head.
- Report skipped cases and why; an in-memory fake alone does not prove power-loss durability.

## 5. Resolution outcomes and blockers

| Finding | Root cause | Remedy | Current status |
|---|---|---|---|
| Session revocation false success | Void persistence API; logout route always returns success | Structured commit result, durable SID tombstone, retryable error, startup integrity gate and targeted restart tests | Source-confirmed; no production fix |
| Existing sessions survive password change | No auth-version claim or active-session registry; no revocation in updateUserGovernance | Durable per-user auth generation or session registry; commit with credential change | Source-confirmed behavior; policy/remediation design required |
| Owner security mutations can report success before persistence | Live-state mutation plus unchecked persist; some ignored backup receipts and remote sync | Shared candidate transaction, verified backup receipt and post-commit outbox | Source-confirmed; no production fix |
| Security restriction rollback after restart | Revocation/restriction state stored only in main state snapshot with unchecked commit | Shared durable generation plus fail-closed recovery | Source-confirmed conditional failure path; no live failure proven |
| Descendant and GAME-SECTOR policy persistence | Access policy/seal and module governance mutate live state before unchecked persistence; descendant sync follows unchecked commit | Candidate transaction for policy/module, seal, audit and outbox | Source-confirmed; no production fix |

**Dependencies:** the real-store adapter and transaction contract are not yet implemented. PR #147 is synthetic protocol coverage only; PR #148 is a plan. A production-safe fix requires separate Owner approval after the isolated tests and exact source diff are reviewed.

**No numeric archive limit, database change, production code change, credential rotation, session invalidation, policy change, backup mutation, merge or deployment was performed.**
