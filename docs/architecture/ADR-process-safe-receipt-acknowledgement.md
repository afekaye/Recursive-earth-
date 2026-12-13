# ADR: Process-safe receipt-outbox acknowledgement persistence

- Status: Proposed; implementation and qualification required
- Scope: RecursiveEarthStore local persistence and the isolated native receipt-outbox drainer
- Parent checkpoint: PR #220 at 9a527be57b43b645c34ae7f6f83048a60fd3a9c9
- Production activation: prohibited by this ADR
- Data authority: offline_tx_receipts remains authoritative

## Context and verified constraints

The current store exports a process-wide `RecursiveEarthStore` singleton, but the class can also be instantiated with a caller-supplied `dataFile`. Its constructor loads a snapshot into process memory. Mutations are made to that in-memory state and `persistToDisk()` serializes the supplied state to the primary JSON file and `.last-good` using atomic file replacement and rollback snapshots.

The persistence helper does not currently provide an inter-process lock or compare-and-swap check against the exact state version loaded by the instance. Consequently, a lock added only around the new acknowledgement method would not protect against existing store writers in another process. A process could also hold a stale in-memory state and overwrite a newer commit unless every state writer participates in a common commit protocol.

The current persisted schema has `offline_tx_receipts` and additive `receipt_outbox`, but no durable archive-acknowledgement ledger. PR #220's `ReceiptOutboxDrainPersistence` is an injected contract only.

## Decision

Do not implement the concrete acknowledgement adapter until the shared store commit protocol is process-safe. A dedicated acknowledgement-only lock is insufficient.

The intended design is a versioned, fail-closed state commit protocol:

1. **One shared commit primitive.** Every `RecursiveEarthStore` state-file writer must use the same process-safe exclusive commit primitive, not only the archive acknowledgement path. The primitive must be backed by a qualified OS/native locking capability or another proven cross-process transaction mechanism. A JavaScript promise/mutex or PID-only lock directory is not sufficient.
2. **Compare before write.** Each store instance tracks the exact persisted generation/digest it loaded. While holding the exclusive commit primitive, a writer compares the current on-disk generation/digest to its expected base. If they differ, it returns a typed conflict and does not write either primary or `.last-good`. No implicit last-writer-wins and no automatic merge of stale state.
3. **Crash-safe commit pair.** The existing primary and `.last-good` replacement/rollback behavior must be incorporated into the same exclusive transaction. The lock is held through both replacements, directory durability operations, and rollback. A failed rollback blocks further writes pending recovery, preserving the current fail-closed policy.
4. **Acknowledgement mutation from current state.** Under the same primitive, the acknowledgement adapter reads and validates the latest committed state, verifies that the exact expected outbox entry is still pending and still matches the authoritative `offline_tx_receipts` identity, constructs a new candidate state, and commits it. It must not base the write on an old instance snapshot.
5. **Atomic durable acknowledgement.** The candidate removes exactly one pending outbox entry and adds its acknowledgement evidence in the same state commit. The adapter returns `already_committed` only if the entry is absent and a matching durable acknowledgement is present and valid. Missing or conflicting evidence returns conflict; it is never inferred from archive presence alone.

## Acknowledgement evidence format and retention

The evidence record should contain:
- schema version;
- transaction ID;
- exact archive receipt SHA-256;
- exact receipt identity fields needed to validate the receipt against `offline_tx_receipts`;
- acknowledgement creation timestamp;
- archive format/version identifier;
- evidence integrity digest over a canonical serialization.

Evidence is append-only for the lifetime of the corresponding transaction identity. Do not silently prune an acknowledgement while the transaction can be replayed or queried. Because an unbounded map is unacceptable, define and qualify an explicit capacity/compaction policy before implementation. Safe options to investigate are a bounded, separately archived acknowledgement segment with a verified manifest and retained lookup index, or a hard capacity ceiling that blocks further draining and requires Owner-controlled archival. Time-based deletion alone is not acceptable. Backup/export/import/restore must preserve and verify evidence and must not turn missing evidence into an acknowledgement.

## Locking and recovery requirements

- Lock acquisition must be atomic across processes and supported platforms, with a documented ownership token and fencing semantics.
- Kernel/process death should release an OS-held lock where possible. A stale metadata file must never be treated as proof that a lock is free.
- Ambiguous lock ownership, PID reuse, host restart, partial lock initialization, or unsupported filesystem semantics must fail closed. No unsafe timeout-only lock stealing.
- The locking primitive must be descriptor/capability based where supported and must not introduce a mutable-path fallback that weakens the existing native archive boundary.
- Define behavior for network filesystems and unsupported platforms; do not claim cross-process safety there unless tested.

## Required qualification before production wiring

1. Exact-head tests with two independent store instances sharing one data path: simultaneous unrelated commits must produce one serialized commit and one stale-base conflict, never silent lost updates.
2. Two independent drainer instances/processes racing the same outbox entry: exactly one durable acknowledgement; the other returns `already_committed` only after validating identical evidence.
3. Failure injection after lock acquisition, after primary replacement, after last-good replacement, during directory sync, during rollback, and before/after acknowledgement response.
4. Process termination at each commit boundary and restart/recovery verification against primary, `.last-good`, outbox, and acknowledgement evidence.
5. Malformed, truncated, duplicate, conflicting, oversized, and unsupported-version acknowledgement evidence must fail closed.
6. Capacity ceiling and compaction/archive restoration tests must prove that exact duplicate acknowledgement remains verifiable.
7. Backup, restore, import preview/commit, and corruption recovery regression suites must pass with the new state fields.
8. Exact-head application TypeScript, test suite, production build, native capability and supported-OS qualification must pass.

## Non-goals and safety boundaries

This ADR does not load the native addon, create a service, enable a background drainer, mutate production data, alter Supabase, change permissions, merge PR #219/#220, or authorize deployment. No RECOIN transaction behavior is changed. `offline_tx_receipts` remains the authoritative receipt ledger. Hard-power-loss qualification remains open until the failure-injection and restart tests above are independently demonstrated.

## Current status

Design only. No implementation, runtime integration, or verification-cycle credit is claimed.

## Source reconnaissance update (2026-12-13)

A targeted read of the PR #220 source branch confirms the following implementation constraints:

- `server/store.ts` is 10,243 lines and contains **70 call sites** of `persistToDisk()` plus one implementation. The call sites cover ordinary domain mutations, offline reconciliation, startup migration/repair, and staged restore paths. The startup loader can persist repaired or migrated state before the store is returned.
- `persistToDisk()` is synchronous. It captures primary and `.last-good` file snapshots, serializes a caller-supplied or in-memory state object, replaces the primary and then `.last-good`, and attempts exact-file rollback after an error. It has no shared lock, expected-generation/digest comparison, or inter-process stale-writer check. Adding a lock only to the drainer would leave the other 70 call sites able to overwrite a newer commit.
- The store constructor accepts a caller-supplied `dataFile`, so two independent `RecursiveEarthStore` instances can target the same state path. Each constructor loads its own in-memory snapshot. This makes independent-instance stale-base behavior a required test, not a theoretical edge case.
- The archive implementation already has `withNativeWriterLock()`, but it is scoped to the native archive root and is not a store commit primitive. Its owner identity reads Linux `/proc/sys/kernel/random/boot_id` and `/proc/<pid>/stat`; it uses a descriptor-relative lock directory and a separate recovery marker. If the recovery marker itself is abandoned, the code deliberately fails closed for manual review. The archive lock protects archive operations only; it does not coordinate with `RecursiveEarthStore` writes or primary/`.last-good` replacement.
- The existing test helper `tests/helpers/receiptWriterLock.mjs` is explicitly Linux-only, test-only, and not imported by production. Its independent-process test verifies basic serialization and fail-closed timeout, but does not qualify the complete store commit pair, stale-base CAS, crash recovery, or all supported operating systems.

### Consequence for implementation sequencing

Do not copy or widen the archive lock into the store as a quick patch. First qualify an isolated, synthetic state-commit primitive with independent processes and an explicit supported-platform contract. The test matrix must include stale-base conflict (no primary or `.last-good` overwrite), concurrent unrelated writers, process termination at every replacement/durability boundary, recovery-marker interruption, rollback failure, and restart validation of both files. If the selected lock mechanism cannot safely recover or is unavailable on a supported platform, that platform must fail closed until a separately qualified implementation exists.

Only after that qualification should the project refactor all 70 persistence call sites and startup/restore writers behind one shared commit protocol. The receipt acknowledgement adapter remains injected and inactive until that broader refactor and its backup/restore qualification are complete.

