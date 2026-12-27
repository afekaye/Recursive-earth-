# Restart-epoch participant and global transaction protocol v1

## Implemented in this branch

- server/globalTransactionProtocol.ts defines content-addressed v1 records for durable participant identity, participant journals, global intent, participant receipts and terminal global receipts.
- Participant identity stores ABI v5 dev64/ino64 as decimal strings, directory mode/UID/GID, trusted-root locator and policy digest. ABI v4 mount IDs are intentionally absent because they are live-epoch-only.
- Journal and intent validators enforce bounded operation/participant counts, safe single-component target names, digest shape, transaction/epoch IDs and deterministic participant ordering.
- assertPredecessorOrResult admits only exact predecessor CAS or exact desired-result replay; unexpected generations fail closed.
- StartupRecoveryGate remains closed until the supplied recovery routine completes and becomes permanently failed for the process after uncertainty.
- The new protocol test is registered in the normal test script.

## Deliberate boundary — schema milestone, not a production coordinator

This commit is the canonical record and state-gate foundation only. It does not yet persist these records through native descriptors, atomically publish participant journals, reopen participants across process restart, coordinate native locks across directories, execute roll-forward, wire the gate into server startup, or provide a fresh-process crash matrix. No caller may infer that those capabilities are available from these types or pure helpers.

The next implementation steps are mandatory before any cross-directory protected operation can be enabled:

1. Extend the operation manifest with immutable staged-payload names and add descriptor-relative staged-payload verification and readback; retain the current no-replace immutable participant record/journal publication.
2. Implement restart epoch creation and participant reopening through an allowlisted trusted-root resolver; compare participant UUID, ABI v5 identity and policy digest, then capture ABI v4 mount identity anew for that epoch.
3. Implement deterministic all-participant lock acquisition and a single global-intent protocol. Persist global intent before participant mutation; require each participant journal to CAS from its exact prior digest.
4. Roll forward only. Treat exact result state as idempotent success, exact predecessor as eligible for apply, and any other state as conflict/uncertain. Preserve all evidence on missing, replaced or ambiguous participants.
5. Publish and read back one receipt per participant, then a terminal global receipt covering the exact participant set. Never retire intent/stages before the terminal receipt is durable and verified.
6. Add fresh-process termination tests at every file-sync, directory-sync, participant publish, participant receipt, global receipt and cleanup boundary. Verify replay idempotence and preservation of uncertain artifacts.
7. Wire a mandatory startup recovery barrier before the store, HTTP routes, background workers or protected effects become available. Recovery failure must keep the process unavailable.

## Current integration restrictions

- Existing NativeStoreTransactionCoordinator is single-directory. It is not a substitute for the global coordinator.
- ABI v5 is a durable filesystem-object identity locator, not a cryptographic authenticator. The participant record's stable random ID, trusted-root policy and journal digest must also match.
- Device/inode identity mismatch after restart is rejection, never permission to adopt a replacement directory.
- Protected backup/checkpoint operations, production activation and destructive cleanup remain fail-closed.
- No merge, deployment, Supabase write/migration, permission/secret change, protected-record mutation, backup deletion or RECOIN transaction is authorized by this implementation branch.