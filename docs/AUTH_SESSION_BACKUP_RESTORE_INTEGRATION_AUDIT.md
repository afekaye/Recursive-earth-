# Authentication Session Backup/Restore Integration Verification Audit

**Cycle:** 141  
**Scope:** separation between the PR #33 SessionRepository and RecursiveEarthStore application-state backup/restore.  
**Exact inspected PR head:** `10257a9be088905968bbc89062aea0d87f4677ce`.  
**Method:** read-only inspection of backup manager, store restore path, SessionRepository, regression test and key-rotation/recovery runbook. No backup, session file, signing key or live state was created, copied, restored or changed.

## Executive result

The architecture deliberately excludes the separate authentication-session file from general application-state archives. This is the correct security direction: restoring an older session file could erase revocation tombstones and re-authorize an unexpired stolen token. The runbook also gives a safe default for session-store loss: fail closed, require reauthentication, and do not reconstruct sessions from an application-state archive.

However, the regression test described as an application-state restore isolation test does not invoke the actual live restore method. It calls the lower-level `readVerifiedBackupState()` helper. Therefore the design is documented, but end-to-end restore isolation is not yet proven by that test.

## Finding RE-228 — session-isolation regression test does not exercise the actual live restore path

### Evidence

- `docs/SESSION_SIGNING_KEY_ROTATION.md` in PR #33 states that an application-state restore test asserts the auth-session file remains unchanged.
- `tests/backupManager.test.ts` blob `3efbff033498be76f595d21a0c7ab3692bf405a0`, lines 140–181, creates a SessionRepository file and revoked session, creates an application-state archive, then calls `readVerifiedBackupState()`. It asserts the session file bytes remain unchanged and the revoked session remains revoked.
- `readVerifiedBackupState()` in `server/backupManager.ts` blob `be580f01ee954a2a05209dbc21abf296e9124b72`, lines 662–675, verifies and reads an archive into memory. It does not perform the store's live-state replacement.
- The actual Owner-confirmed live restore path is `RecursiveEarthStore.confirmEncryptedBackupRestore()` in `server/store.ts` blob `030aee399229c5a0a5975eac80343fec101173f3`, approximately lines 8870–9050. It stages and validates an encrypted import, creates a pre-restore application-state backup, writes the application primary state and `.last-good`, and updates the in-memory application state.
- The actual restore method does not import or call `SessionRepository`; this is a positive architectural separation. But the existing test does not instantiate a `RecursiveEarthStore` and does not execute `confirmEncryptedBackupRestore()`.
- The key-rotation runbook explicitly says production backup/restore drills and multi-instance recovery have not been executed.

### Root cause

The test verifies archive reading and separation of two independent files, but its name and runbook description imply that the live restore operation itself was exercised. The lower-level helper test is not equivalent to an integration test of the Owner-confirmed restore transaction, including pre-restore backup, persistence, verification, rollback and post-restore state.

### Impact

The actual code path appears architecturally separated because application-state restore writes only the store's configured primary and `.last-good` files. Nevertheless, a future refactor could accidentally couple session state into backup/restore without the current test detecting it. The current test therefore provides weaker evidence than the runbook wording suggests. No session resurrection or restore corruption was observed.

## Existing positive controls to preserve

1. `SessionRepository` stores sessions separately from `RecursiveEarthStore`.
2. The application-state backup API serializes the supplied application-state object, not arbitrary files in the runtime directory.
3. `.gitignore` excludes `.recursive-earth-sessions.json` and temporary session files.
4. The restore method's persistence path writes application-state files and does not call the session repository.
5. The runbook correctly warns against restoring an older session snapshot over a newer repository.
6. The safe default for session-store loss/corruption is to fail closed, create a fresh empty session repository, rotate/invalidate the signing key as required, and require users to authenticate again.
7. If separate session-store disaster-recovery copies are ever required, they must use a separately managed encryption key, restricted recovery operators and revocation reconciliation; they must not enter ordinary application backups or user-downloadable exports.

## Preferred remediation

Add a true integration regression test in an isolated temporary directory:

1. Instantiate `RecursiveEarthStore` with explicit temporary `dataFile` and `backupRoot` paths.
2. Instantiate a separate `SessionRepository` with a distinct temporary session-file path.
3. Issue at least one session and revoke another; record exact session-file bytes and hashes.
4. Create an encrypted application-state backup containing a valid alternative state. Do not include the session file or signing key in the bundle.
5. Call the actual `previewEncryptedBackupImport()` and Owner-confirmed `confirmEncryptedBackupRestore()` path using the isolated store and an Owner fixture.
6. Assert the application-state restore succeeds and the store primary/`.last-good` match the verified candidate.
7. Assert the session file remains byte-for-byte unchanged, the revoked session remains unauthorized after repository restart, and an active unexpired session remains governed by the separate session repository.
8. Inject failures before primary write, after primary replacement, during read-back verification, and during rollback. Assert session bytes remain unchanged in every path.
9. Inspect the generated archive contents/manifest to prove no session records, raw bearer tokens, signing keys or secret configuration are included.
10. Reconcile the runbook wording with the exact test scope; do not describe helper-level archive reading as a full restore drill.

### Alternative

If a full store integration fixture is too costly immediately, rename the existing test to state exactly that it verifies archive-read isolation, correct the runbook wording, and mark end-to-end restore isolation as unverified. This is an interim documentation correction, not acceptance for production restore readiness.

## Session-store disaster recovery design

- Do not place SessionRepository files in application-state backup archives or project ZIP exports.
- Default recovery from missing/corrupt session storage: stop authentication, preserve the damaged file and marker, require Owner/operator review, create a fresh empty repository only through controlled recovery, rotate the active signing key and remove previous verification keys so old tokens are rejected, then require reauthentication.
- Never restore an older session snapshot unless all later revocations can be reconciled from a separately authoritative source or every token is invalidated by key rotation.
- If the Owner later authorizes encrypted session backups, keep them in a separate security-recovery system with an independent key, restricted access, tamper-evident audit and a tested revocation reconciliation protocol.
- Multi-instance recovery requires one shared authoritative session store; a local file lock is not sufficient.

## Dependencies and verification

Dependencies: a disposable integration fixture for RecursiveEarthStore, SessionRepository and encrypted backup staging; test Owner identity; failure-injection hooks around primary write/read-back/rollback; archive-content inspection; and the supported filesystem test matrix.

Acceptance: actual Owner-confirmed restore path runs in the test; session file and signing-key artifacts are absent from archive; exact session bytes remain unchanged on success and every injected failure; revoked session remains revoked after restart; old session tokens are rejected after controlled session-store-loss/key-rotation simulation; runbook statements match actual test coverage.

## Approval and status

**Owner approval required:** any change to session backup policy, separate session-store backup, encryption/recovery keys, key rotation, session migration, or production recovery procedure.

**Status:** inspected; root cause and test-scope discrepancy confirmed; remediation designed; awaiting approval for test/code and recovery-policy changes; not implemented; not runtime-tested; not independently verified. The existing helper-level test is not counted as full restore integration verification. No backup, session, key, database, production state or deployment changed.

**Exact next action:** prepare the integration test on an isolated branch after Owner approval; until it passes, keep end-to-end authentication-session backup/restore isolation classified as unverified.
