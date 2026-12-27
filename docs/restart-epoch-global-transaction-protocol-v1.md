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

1. Add the trusted-root participant resolver and restart-epoch registration path. Reopen only allowlisted roots, compare the exact durable participant ID/ABI v5 identity/policy, then capture ABI v4 mount identity for the current epoch.
2. Wire the coordinator to the startup recovery barrier before store reads, HTTP routes, workers or protected effects become available.
3. Prove the deterministic coordinator lock and per-participant transaction-lock ordering under concurrent processes; retain exact predecessor CAS at each participant.
4. Expand fresh-process SIGKILL coverage across prepared payload publication, global intent, each participant-local transaction phase, applied journal, participant receipts and terminal global receipt. Preserve evidence on missing, replaced or ambiguous participants.
5. Add evidence-preserving cleanup only after terminal global receipt readback; cleanup is not implemented and must remain disabled.


## Current integration restrictions

- Existing NativeStoreTransactionCoordinator is single-directory. It is not a substitute for the global coordinator.
- ABI v5 is a durable filesystem-object identity locator, not a cryptographic authenticator. The participant record's stable random ID, trusted-root policy and journal digest must also match.
- Device/inode identity mismatch after restart is rejection, never permission to adopt a replacement directory.
- Protected backup/checkpoint operations, production activation and destructive cleanup remain fail-closed.
- No merge, deployment, Supabase write/migration, permission/secret change, protected-record mutation, backup deletion or RECOIN transaction is authorized by this implementation branch.