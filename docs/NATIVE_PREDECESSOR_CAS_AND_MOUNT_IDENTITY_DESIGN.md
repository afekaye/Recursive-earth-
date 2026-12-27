# Native predecessor compare-and-swap and mount identity — design gate

**Status:** design-only continuation; not a kernel implementation and not production approval.  
**Parent:** PR #334 exact head `e35690aca07f12bc35bd115013fd5cff66217041`.  
**Scope:** close the predecessor check-to-rename race, add mount-unique participant identity to the C/Node-API/TypeScript contract, and define complete root-gate adoption.

## 1. Finding: current Linux rename interfaces do not provide inode-conditional rename

The current primitive pins the predecessor, checks the directory entry against the pinned identity, performs descriptor-relative rename, then verifies the tombstone. The verification detects a replacement that wins the interval, but only after the replacement may have been moved. This is evidence-preserving recovery, not no-displacement CAS.

The generic Linux interfaces reviewed expose:
- `renameat2(..., RENAME_NOREPLACE)`: atomically requires the destination name not to exist; it does not require an existing source name to still refer to a caller-supplied inode.
- `renameat2(..., RENAME_EXCHANGE)`: atomically exchanges two named entries; it has no expected-inode operand and does not solve the check-to-exchange race.
- `linkat(AT_EMPTY_PATH)`: can create a hard link to a pinned file descriptor on supported filesystems, but unlinking the old name remains a separate name-based operation and can unlink a replacement.

Therefore, do not label a sequence of `fstatat`, `renameat2`, and post-rename `fstat` as kernel-atomic predecessor CAS. The standard generic syscall surface does not expose a compare-directory-entry-identity-and-rename operation. See the Linux `renameat2` and `statx` interfaces in the references below.

## 2. Safe decision boundary

There are two distinct threat models. The implementation must state which one it provides.

### A. Cooperating-writer namespace (implementable without a new kernel ABI)

All namespace mutations are mediated by the Recursive Earth storage broker and acquire the same root transaction gate before participant locks. The storage root and participant directories are private to the service identity; untrusted processes cannot write them. A single service process (or a broker with exclusive ownership) serializes every mutation. Under this model, expected-predecessor validation followed by pinned move is protected by the broker's namespace-ownership invariant, not by a magical syscall CAS.

Required controls:
1. Make the service/broker the only principal with write permission to the storage namespace; do not treat mode 0700 as protection from another process running as the same UID.
2. Route every mutator through the root gate and reject direct path/native mutation outside a transaction context.
3. Validate the pinned predecessor identity and digest while the root gate and target participant lock are held.
4. Move to a unique no-replace tombstone, fsync the participant directory, re-open and verify the tombstone identity/digest, then publish the stage create-only.
5. On any mismatch or uncertain syscall result, stop, retain journal/tombstones, and fail closed. Never attempt automatic cleanup of an ambiguous object.

This gives a defensible serialized-writer contract only while exclusive namespace ownership is maintained. It does not protect against a malicious process that can bypass the broker and mutate the same directory.

### B. Adversarial same-namespace writers (strict no-displacement requirement)

If arbitrary processes can mutate the target directory concurrently, the above sequence is insufficient. A strict guarantee requires one of:
- a kernel/filesystem primitive whose operation accepts the expected directory-entry identity and performs the conditional rename/unlink under the VFS directory lock; or
- an enforceable namespace boundary in which only a broker with exclusive authority can mutate the directory (separate service UID/permissions or an isolated mount namespace with no writable handle exposed to the adversary).

Do not ship a userspace fallback that silently weakens the requested guarantee. If neither primitive nor enforceable namespace boundary is available, return `ENOTSUP`/a typed unsupported result for strict CAS operations and preserve all evidence.

A kernel patch or filesystem-specific ioctl would be a separately scoped portability/security project: define its ABI, filesystem support matrix, crash semantics, and upstream maintenance before relying on it. Do not invent a syscall number or claim generic Linux support.

## 3. Deterministic syscall-race qualification

The current tests cover process crashes at durability boundaries, but they do not yet deterministically schedule an attacker between the predecessor check and the rename. Add a native test-only syscall seam; do not use sleeps or probabilistic stress as the primary race proof.

### Required seam

Under a test-only compile flag, route the critical operations through injectable wrappers:
- pinned predecessor `fstat`;
- target `fstatat(AT_SYMLINK_NOFOLLOW)`;
- predecessor `renameat2` to tombstone;
- tombstone `fstatat`;
- participant `fsync`.

Expose named barriers/failpoints immediately after the final name/identity check and immediately before the actual rename syscall. The production build must compile out the hooks and must not read environment variables for test control.

### Deterministic adversarial schedule

1. Create target inode A and retain an open descriptor to A.
2. Start the transaction and pause at the barrier after it has verified that target name maps to A.
3. In a second OS process, atomically replace target name with foreign inode B; fsync the parent directory.
4. Release the transaction so the rename syscall executes.
5. Assert the required contract:
   - Under a true kernel-CAS primitive, the operation must return conflict/stale and B must remain at the target name; no tombstone may contain B.
   - Under the cooperating-writer model, the adversarial process must be unable to modify the namespace at all; test the broker boundary/permission denial rather than pretending a syscall race is closed.
   - The current check-then-rename implementation is expected to demonstrate the defect if run against an unrestricted writer. Keep this as a regression reproducer until the selected threat model has a passing proof.
6. Repeat with A unlinked/recreated, A renamed away and a hard link introduced, symlink substitution, directory replacement, and target removal/recreation.
7. For every failure, verify target inode and bytes, tombstone inventory, root journal bytes, completion receipt state, and fsync ordering. Any uncertain state must retain evidence.

### Test matrix

| Race / boundary | Expected result |
|---|---|
| B replaces A after check, before rename | B never displaced under strict CAS; otherwise operation is unsupported or adversary excluded by namespace boundary |
| Target removed after check | Conflict; no foreign/new object displaced |
| Target replaced with symlink | No symlink traversal; conflict; symlink remains untouched |
| Target replaced with directory | Type conflict; no directory move |
| Target recreated with same bytes but different inode | Identity conflict; bytes alone do not satisfy CAS |
| Rename succeeds, parent fsync fails | Journal and both possible names retained; recovery required |
| Tombstone verification mismatch | Stop before stage publication; retain all objects and journal |
| Crash after tombstone rename / before parent fsync | Fresh-process recovery reconciles only from journal + descriptor-relative evidence |
| Crash after receipt durability / before journal unlink | Receipt wins only after exact participant validation |
| Crash after journal unlink / before root fsync | Recovery validates durable receipt generation and all participant state |

The race tests must run in a separate native workflow job with test hooks compiled in, then run the production native build without hooks to verify that the test seam is absent.

## 4. Mount-unique participant identity ABI

The current participant identity carries device/inode/mode metadata. Device equality is necessary for rename compatibility but is not sufficient to distinguish two mount instances exposing the same underlying device (for example, bind mounts).

### Native C contract

Add an explicitly versioned identity ABI (proposed `RE_ENTRY_IDENTITY_V4`) with:
- `uint64_t dev64`;
- `uint64_t ino64`;
- `uint64_t mnt_id_unique`;
- existing exact size/mode/timestamp fields;
- `uint32_t identity_flags` with a `MNT_ID_UNIQUE_VALID` bit;
- reserved fields required to be zero.

Obtain mount identity from `statx(fd, "", AT_EMPTY_PATH, STATX_MNT_ID_UNIQUE, ...)` on the already-open directory descriptor. Require the returned `stx_mask` to include `STATX_MNT_ID_UNIQUE`; do not substitute `st_dev`, legacy `STATX_MNT_ID`, `/proc/self/mountinfo` parsing, or a pathname lookup. If unavailable, return a typed unsupported error for operations requiring mount identity. Do not downgrade silently.

The unique mount ID is meaningful within the running kernel/mount namespace context; it is not a persistent identifier across reboot. Persisted journal records must bind the ABI version and use the mount ID only for the live operation/recovery epoch. Recovery after restart must re-open participants and validate their current mount identity against a recorded, explicitly defined epoch policy; it must not compare a stale numeric mount ID across reboot as if globally persistent.

### Node-API and TypeScript contract

- Export `mntIdUnique` as a JavaScript `bigint`, never `number`.
- Export `identityAbiVersion: 4` and an explicit `mntIdUniqueValid` boolean (or flags) on every participant identity.
- Reject unsafe Number conversion, absent mask, zero/unknown identity flags, and unsupported ABI versions.
- Update all C structs, static size/offset assertions, Node-API serialization/deserialization, TS validators, journal schema, receipt schema, fixtures, and golden ABI tests in one versioned change.
- Keep v3 readers for historical journals only if a migration policy can prove safe handling; otherwise v3 records requiring cross-mount guarantees must fail closed and remain preserved.
- Add compile-time assertions for field offsets/alignment and runtime round-trip tests for values above `Number.MAX_SAFE_INTEGER`.

### Mount identity tests

1. Same directory descriptor queried twice returns the same valid mount ID.
2. Two ordinary directories on the same mount return the same mount ID.
3. Two bind-mounted views of the same filesystem/device return distinct unique mount IDs when the kernel exposes them.
4. Missing `STATX_MNT_ID_UNIQUE` support returns unsupported; never silently fall back.
5. A participant moved/re-mounted between open and transaction validation is rejected.
6. Node-API round-trips 64-bit IDs as BigInt without precision loss.
7. Fresh-process recovery follows the documented reboot/epoch rule rather than comparing stale mount IDs blindly.

The bind-mount test may be capability-gated where CI cannot create mounts, but a privileged Linux integration runner must execute it before production acceptance. A skipped capability test is not a pass.

## 5. Root-gate integration contract and migration sequence

PR #334 currently exposes `withConsistentRead`; this is not proof that all store readers/writers participate. Root-gate adoption must be complete before the coordinator is used for production state.

### Lock and transaction rules

1. Root lock is always acquired before participant locks.
2. Participant locks are acquired in sorted canonical participant-name order and released in reverse order.
3. No code path may acquire root while already holding a participant lock.
4. No network call, external plugin call, or user interaction occurs while the root gate is held.
5. Transaction context is passed explicitly to nested storage helpers. Do not reacquire the root lock recursively; reject accidental nested entry or use a single transaction context.
6. Until shared-lock lifecycle and reader/writer fairness are separately proven, readers may use the conservative exclusive root gate. Do not introduce a shared-read optimization in the same change.
7. A process crash leaves journal/receipts/tombstones for fresh-process recovery. No cleanup is permitted while the transaction outcome is ambiguous.

### Required call-site inventory

Every item below must be inventoried by concrete symbol and migrated or explicitly proven read-only/non-mutating:

- `RecursiveEarthStore`: startup hydration, state reads, `persistToDisk`, all mutation methods, import/export, and close/drain lifecycle.
- Backup/restore: manual backup, pre-operation backup, archive/manifest publication, bounded extraction/import, restore validation, restore publication, rollback/recovery.
- Receipt/archive subsystem: append, compaction, pruning, displaced archive handling, manifest update, archive acknowledgement/drainer, and recovery enumeration.
- Audit/security: audit append, security event persistence, Supabase projection enqueue/ack (local durable state only; no Supabase operation is authorized here), and replay.
- Owner proof: reservation, consumption, effect receipt, client acknowledgement, recovery and audit read paths.
- Migration/bootstrap: schema/version metadata, migration source/candidate reads, dual-read, migration publication, bootstrap metadata.
- HTTP/API boundary: every route that reads a coherent multi-file state or mutates any participant; middleware must not be the only gate if code can call the store directly.
- Native boundary: every exposed method that creates, renames, unlinks, moves, or syncs entries; direct native mutations must require an explicit locked transaction capability.

### Migration phases and release gates

**Phase 0 — inventory only:** produce a symbol-to-participant matrix, identify every direct path/native filesystem call, and prove there are no unclassified mutators.

**Phase 1 — API seam:** add explicit `withRootTransaction(context => ...)` and `withConsistentRead(context => ...)` APIs; add tests that fail if a storage operation runs without the context. Preserve existing public API behavior until all call sites are migrated.

**Phase 2 — writer migration:** migrate all store, backup, archive, audit, Owner-proof, migration and route writers. Each writer declares its participant set before acquiring locks. No dynamic lock acquisition after participant lock order begins.

**Phase 3 — reader migration:** migrate all coherent readers and exports. Prove no reader can observe a partially published cross-directory generation.

**Phase 4 — recovery and lifecycle:** startup must acquire root gate, recover journal/receipts, verify participants and retained tombstones, then allow listeners/readers. Shutdown must stop accepting work, drain in-flight transactions, sync durable participants, release locks, and close descriptors with surfaced errors.

**Phase 5 — adversarial proof:** run deterministic syscall races, crash-boundary fresh-process tests, mount identity tests, and a static inventory that rejects direct mutation bypasses. Agent 2 independently reviews the exact final head and test evidence.

No phase is accepted solely because TypeScript tests or CI are green.

## 6. Explicit non-goals and safety

- This document does not implement a kernel syscall, filesystem ioctl, privilege separation, production root-gate migration, or ABI change.
- No existing PR branch/head is rewritten.
- No merge, deployment, production DB/Supabase operation, backup deletion, protected-data change, permission/secret change, or RECOIN transaction is authorized.
- No ledger append or cycle acceptance is implied.
- Tombstones, journals, receipts, and ambiguous recovery evidence remain preservation-first.

## References

- Linux `renameat2(2)`: `RENAME_NOREPLACE` protects create-only publication; `RENAME_EXCHANGE` exchanges names but neither accepts an expected inode identity: https://man7.org/linux/man-pages/man2/rename.2.html
- Linux `statx(2)`: `STATX_MNT_ID_UNIQUE` reports the unique mount ID and is distinct from the older mount ID: https://man7.org/linux/man-pages/man2/statx.2.html
