# Session-Store Loss and HMAC Key-Rotation Recovery Verification Audit

**Cycle:** 142  
**Scope:** disposable recovery sequence for missing/corrupt local SessionRepository state and application-session HMAC key rotation.  
**Method:** read-only inspection of PR #33 tests, key-rotation runbook and actual GitHub Actions workflow results. No live secret, session file, backup or deployment was accessed or changed.

## Executive result

The component safeguards are present and the relevant CI workflows passed on the source/test head. The repository has tests for (a) refusing unknown sessions after session-file loss when legacy adoption is disabled, and (b) verifying a previous HMAC key only during an explicit rotation overlap. The runbook describes the safe combined recovery sequence.

However, no inspected test composes these steps into one session-store-loss recovery drill. The runbook itself correctly says that production recovery drills have not been executed. This leaves the documented disaster-recovery procedure design-ready but not end-to-end verified.

## Finding RE-229 — session-store-loss recovery procedure lacks an integrated executable regression drill

### Evidence

- `tests/sessionRepository.test.ts` blob `e919e9d6fc7bc3c9cd1c453c45cde21b239965b1`, lines 163–181: the test issues and revokes a session, deletes the temporary session file, creates a new repository and confirms that the old session cannot be authorized. It deletes the file only inside a temporary test directory and leaves legacy adoption disabled.
- `tests/sessionTokenSecurity.test.ts` blob `9f2e59780c9bbf48f6c7e1008e4f73b420725363`, lines 101–133: the key-rotation test checks old-key verification during overlap, new-key signing, rejection after retirement and duplicate-key fail-closed behavior.
- `docs/SESSION_SIGNING_KEY_ROTATION.md` describes the safe loss/corruption recovery: fail closed, create an empty repository, rotate the active key, remove previous verification keys and require reauthentication. It explicitly states production backup/restore drills and multi-instance recovery have not been executed.
- The test suite and CI do include the component tests. GitHub Actions for source/test head `0004c4b71c6f7902df9d005b6d423b2e5a8dbf14` returned completed/success for:
  - Recursive Earth verification — run 549
  - Recursive Earth verification hardening regression — run 982
  - Identity and session PostgreSQL integration — run 81
  - Supabase Auth GoTrue integration — run 55
- PR #33 current head `10257a9be088905968bbc89062aea0d87f4677ce` remains open, Draft and unmerged. The source/test head above was the recorded verification head; later PR changes were documentation-only. These CI results do not prove the missing combined recovery drill.

### Root cause

The loss-of-session-store and HMAC key-rotation protections are tested independently, but the operational recovery procedure is a multi-step security transition. There is no single automated test proving the sequence cannot accidentally preserve or re-enable an old session during a missing/corrupt store event, key overlap, key retirement or restart.

### Impact

A future operator or implementation change could follow the documented steps in the wrong order, retain an old verification key, accidentally enable legacy session adoption, or start a server before every instance has consistent key/store state. The existing components fail closed in their individual tests, but the combined recovery behavior is not independently proven. No recovery incident or session resurrection was observed.

## Preferred remediation

Add a disposable integration test that composes the actual SessionRepository and security functions:

1. In a temporary directory, configure an old test-only HMAC key and create an application session with a unique ID/token.
2. Confirm the token signature and SessionRepository authorization both succeed.
3. Simulate session-store loss only inside the temporary directory; preserve the removed test artifact separately for assertions.
4. Start a fresh SessionRepository with legacy adoption disabled. Confirm the old token is rejected because its session record is absent, even while the old signing key is still configured.
5. Rotate to a new test-only SESSION_SECRET, remove SESSION_SECRET_PREVIOUS, and confirm the old token fails signature verification.
6. Issue a new session under the new key; confirm it is signed with the new key, persisted, and authorizes after repository restart.
7. Assert the old token cannot be adopted, the old key cannot be used to sign new tokens, duplicate current/previous keys fail closed, and no raw token or key appears in session storage or logs.
8. Inject failures at repository creation, key configuration validation and restart. The server must remain unavailable for authentication until key and repository state are consistent.
9. Add a negative test proving a stale session-file snapshot is not restored by the ordinary application-state backup path.
10. Document that the local file adapter is single-host only; do not infer multi-instance recovery from this test.

The test must use generated test secrets and a temporary repository only. It must not read, rotate, or overwrite deployment secrets or live session files.

### Alternative

If a combined test cannot be added immediately, keep the existing component tests and explicitly classify the complete recovery procedure as “designed, not end-to-end verified.” Require a manual disposable-environment drill before any production deployment or recovery approval. This is a temporary control, not full acceptance.

## Dependencies and verification

Dependencies: temporary filesystem fixture; deterministic environment-variable isolation; SessionRepository and token-signing test helpers; failure injection for restart and key validation; CI inclusion in the existing test suite; and a runbook that matches the executable sequence.

Acceptance: full recovery sequence passes from a valid old session to lost store, empty repository, rotated key, retired previous key, rejected old token, successful new session and restart. Tests prove that no stale record is restored, no raw credentials are persisted, legacy adoption remains disabled, and failures remain fail-closed. All four current CI workflow classes must remain green after implementation.

## Approval and status

**Owner approval required:** source/test changes, recovery procedure changes, secret-management/deployment configuration, key rotation, production session invalidation, multi-instance design and any live recovery action.

**Status:** inspected; component tests and CI results confirmed; integration coverage gap identified; solution designed; awaiting approval; not implemented; not runtime-tested by this session; not independently verified as a complete recovery drill. No live secret, session file, backup or deployment changed.

**Exact next action:** obtain Owner approval for the disposable integration regression test; add it to the existing verification suite, run all relevant CI workflows, then update the runbook only after actual evidence supports the stated recovery guarantee.
