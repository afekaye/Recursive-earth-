# Cross-directory transaction coordinator v2 — implementation candidate

**Base:** PR #321 exact head `e41e2a0cd8948b742a39675f47ff3597e05bef60`.

This isolated branch adds a TypeScript root-journal coordinator using the existing native C/Node-API descriptor capabilities. It is a prototype/release-gate candidate, not a production rollout.

## Transaction shape

- The retained store-root directory capability is the single exclusive transaction/read gate.
- Every participant is opened as a child of that root; participant names are canonicalized and participant device/inode/mode identities are recorded in the root journal. Lock order is root first, then participant directories in sorted-name order; release is reverse participant order, then root.
- Staged bytes are written and synced in their staging participant before the root journal is published and the root directory synced.
- The root journal records all participants and operations, exact target component names, stage/tombstone names, content digest/length, and expected predecessor identity plus digest.
- Cross-participant publication uses the existing Node-API `publishFileBetween` binding to the C descriptor-relative `re_dir_publish_file_between` primitive with no-replace semantics.
- Replace-if-expected first verifies exact v3 file identity and content digest, pins the predecessor, and moves it to a retained tombstone. The new stage is then published create-only. Tombstones are retained; this coordinator does not garbage-collect or delete old recovery points.
- A monotonic root generation is embedded in each journal and completion receipt. Receipts are retained in sequence; historical receipts validate predecessor tombstones, while only the latest receipt for each target validates the current target bytes. This permits successive commits to update the same participant without treating valid older receipts as stale corruption.
- A root completion receipt binds the journal digest and all participant operations. The receipt is synced before root-journal unlink.
- `recover()` and `withConsistentRead()` take the same root lock, complete recovery, and validate retained receipts before readers can proceed.

## Crash boundaries exercised

The new native integration suite runs each interrupted transaction in one OS process and recovery in a fresh OS process:

1. After root intent durability.
2. Native C crash hook immediately after predecessor tombstone rename and before its parent-directory fsync.
3. Native C crash hook immediately after the tombstone parent-directory fsync.
4. After the native tombstone operation returns (its parent fsync has completed).
5. After target publication but before target participant-directory sync.
6. After completion receipt durability but before journal unlink.
7. After journal unlink but before root-directory sync.

It also injects a foreign target replacement after durable intent and requires recovery to fail closed while preserving the foreign bytes and root journal. A successful replace must retain the predecessor tombstone and its original bytes.

## Important remaining gates

- The existing native pinned-move primitive performs an identity check followed by descriptor-relative rename and validates the moved tombstone afterward. A hostile replacement in the narrow check-to-rename interval can be displaced into the tombstone before the mismatch is detected. The coordinator preserves it and refuses publication, but this is not yet a kernel-atomic compare-and-swap of the directory entry. A stronger native CAS primitive and deterministic syscall-race test are still required before claiming strict no-displacement semantics.
- Stage and target participants are required to share the same device before a cross-directory rename is attempted. The current TypeScript metadata surface exposes device/inode and timestamps but not a mount-unique identity field; bind mounts with the same device may still be distinct mount points, in which case the native rename fails closed with `EXDEV`. Participant mount identity therefore remains an explicit native ABI qualification gap.
- All readers and single-directory writers must actually route through the root gate. This PR exposes `withConsistentRead`; it does not yet migrate every production store/backup/audit/Owner-proof reader and writer.
- Native C/Node-API methods are existing primitives; this PR adds no new native syscall ABI. The new tests qualify their composition, not a new C implementation.
- No independent Agent 2 review is included. CI success is not acceptance.

No existing PR head is rewritten. No merge, deployment, production database/Supabase operation, backup deletion, protected-data change or RECOIN transaction is performed.
