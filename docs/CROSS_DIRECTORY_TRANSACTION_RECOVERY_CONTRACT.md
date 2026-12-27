# Cross-directory transaction and recovery contract

Status: implementation design / release gate (2026-12-23)

## 1. Problem statement

The current `NativeStoreTransactionCoordinator` owns one
`NativeReceiptDirectoryCapability`. Its journal, stages, target publication,
directory sync, and recovery all occur within that one directory. The store
currently creates separate coordinators for the primary store root, backup
directory, audit archive directory, and (in PR #320) displaced-checkpoint
directory.

Each coordinator can recover its own transaction. The set of coordinators does
not provide one atomic transaction across those directories. In particular,
publishing a displaced archive + manifest and then publishing the new primary
store generation can leave a durable archive with an uncommitted primary
generation, or a primary state that references an archive pair whose
publication is still uncertain.

Do not describe the per-directory journals as a cross-directory transaction.

## 2. Required consistency contract

A cross-directory operation must expose one logical committed generation to
all readers, or fail closed. It must never allow a reader to select a mixture
of generations.

Required invariants:

1. A single transaction authority serializes every writer that can affect the
   same recovery point, including store state, .last-good, backup manifests,
   audit archive index/chunks, displaced archive/manifest pairs, and Owner
   proof/receipt metadata.
2. Every participant directory is opened relative to the retained store-root
   capability. No path re-resolution is permitted after the root capability is
   acquired.
3. The journal records each participant's stable child name and exact identity
   (identity version, device, inode, mount identity, boot identity where
   available), plus every target, stage, digest, byte length and operation.
4. All stage bytes are written and synced before the root journal becomes
   durable. The root journal is the single durable recovery authority.
5. After the root journal is durable, recovery is roll-forward only. It verifies
   every participant identity and every stage/target digest, publishes all
   required targets, syncs each participant directory, and only then removes
   the root journal and syncs the root directory.
6. Any missing/replaced participant, mismatching stage/target, unsupported
   identity, failed sync, corrupt journal, or unknown outcome retains all
   evidence and blocks the affected operation. No cleanup or blind retry.
7. Every reader that can select a recovery point must acquire the same global
   read/transaction gate and complete recovery before observing state. A
   reader must not bypass the gate through direct path reads.
8. Owner proof consumption, protected effect, and durable receipt must be
   represented in the same logical transaction or have an explicit
   idempotent reconciliation protocol with `pending_unknown` preserved.

## 3. Locking and transaction shape

Use the retained store-root directory as the global transaction authority.
All participating per-directory coordinators must be migrated to use this
authority; keeping independent child-directory locks as the only serialization
mechanism is insufficient.

Proposed lock order:

1. Acquire the store-root transaction lock.
2. Resolve/open the named participant child capabilities from the retained
   root capability, in canonical bytewise child-name order.
3. Validate exact participant identities and private-directory policy.
4. Stage each participant's output with descriptor-relative exclusive create;
   fsync each staged file and its containing participant directory.
5. Publish one canonical, bounded, checksummed root journal containing all
   operations and participant identities; fsync the root directory.
6. Roll forward each participant operation using pinned descriptor-relative
   operations; fsync each participant directory after its final publication.
7. Write and fsync a completion receipt / generation record in the root
   authority. The record binds the transaction ID and all participant digests.
8. Remove the root journal by pinned identity and fsync the root directory.
9. Release participant capabilities, then release the root lock.

The precise journal-unlink ambiguity must remain recoverable: if a process
stops after unlink but before root-directory fsync, startup must reconcile the
root receipt and every participant target before permitting readers.

All single-directory transactions that can affect these recovery points must
also acquire the root authority, or be routed through this coordinator. A
separate child lock may remain as a defensive participant lock, but it cannot
replace the global authority. Lock acquisition and release must be exception
safe and idempotent.

## 4. Reader contract

The root authority is not sufficient unless readers obey it. Inventory and
migrate all readers of:
- primary state and .last-good;
- backup archive and manifest;
- audit archive index and chunks;
- displaced checkpoint archive and manifest;
- Owner proof ledger, effect receipt and archive delivery status.

Before reading, a reader acquires the root gate, checks/reconciles the root
journal, and obtains a consistent generation. Direct filesystem reads outside
the gate are prohibited in native mode. Long-lived readers must pin a
generation or revalidate it before using data.

## 5. Recovery algorithm

At startup, before any store, backup, audit, checkpoint, or Owner-proof reader:

1. Acquire root lock and read the root journal with a bounded descriptor-pinned
   read.
2. Validate canonical encoding, schema, checksum, operation count, safe
   component names, transaction ID and participant identities.
3. Open each participant through the root capability; compare its current
   exact identity with the journal. Do not follow symlinks or fall back to
   path-based access.
4. For each operation, classify target and stage as exact match, absent,
   conflicting, unsafe, or unreadable/uncertain.
5. If a target already matches the intended digest, retain it as published.
   Otherwise require a matching stage and publish it using the pinned
   descriptor-relative operation. Conflicts and uncertainty stop recovery.
6. Sync all affected participant directories.
7. Persist and sync the root completion record.
8. Remove the root journal by pinned identity, sync root, then release locks.
9. Preserve all unreferenced stages and old generations until a separate
   ownership-proven, non-destructive GC protocol is qualified.

No recovery path may silently choose an older backup or delete a displaced
archive merely because a newer participant is missing.

## 6. Crash matrix to implement

| Crash boundary | Required next-start behavior |
|---|---|
| Before any stage | No transaction visible; no target changes |
| During stage writes | No root intent; preserve ambiguous stage artifacts for audited GC |
| After all stages, before root journal durability | No committed transaction; do not infer commit from stages |
| After root journal durability, before first target | Roll forward every operation |
| After first participant publication | Verify and roll forward remaining participants |
| After one participant directory sync | Verify all participants and continue roll-forward |
| After all targets sync, before root completion record | Verify all target digests, write completion record |
| After completion record, before journal removal | Verify receipt and targets, remove journal |
| After journal unlink, before root fsync | Reconcile completion record and all targets; no blind replay |
| Participant directory replaced or mount/boot identity differs | Fail closed; preserve journal and evidence |
| Target/stage digest mismatch | Fail closed; preserve evidence |
| Concurrent writer or reader | Serialize on root gate; no mixed-generation observation |
| Process shutdown during active transaction | Drain writers, retain root lock until outcome is known, then release handles safely |

## 7. Migration sequence

1. Inventory every constructor, writer, reader, direct filesystem access and
   current per-directory coordinator call.
2. Add a root transaction authority API and native cross-directory
   descriptor-relative operations. Do not change existing coordinators yet.
3. Implement journal schema validation, exact participant identity, bounded
   stage handling, completion receipt and journal-unlink recovery in isolation.
4. Add fresh-process crash tests for every matrix row, including replaced
   participant directories, duplicate transactions, lock contention, and
   journal unlink before root fsync.
5. Route store + .last-good through the root authority.
6. Route backup archive + manifest and audit chunk + index through the same
   authority.
7. Route displaced archive + manifest + primary checkpoint metadata through
   one logical transaction.
8. Route Owner proof consume + protected effect + durable receipt through the
   same authority, or prove an explicit idempotent outbox reconciliation.
9. Convert all readers to the root gate and verify no direct bypass remains.
10. Only then consider retiring child-only journals; preserve old readers and
    recovery compatibility until independently reviewed.

## 8. Acceptance gates

- Exact-head app and native CI pass.
- Native C ABI, Node-API and TypeScript bindings agree on exact identity and
  descriptor-relative cross-directory semantics.
- Crash tests run in fresh OS processes, not mocks alone.
- Lock-order tests prove no deadlock and no reader observes mixed generations.
- Independent Agent 2 review verifies the implementation and recovery matrix.
- No production migration, directory replacement, cleanup, or deployment
  without separate Owner approval.

## 9. Explicit non-claims

This document is a design contract, not an implementation or verification
claim. PR #320 only adds a per-directory displaced archive/manifest transaction.
It does not satisfy the cross-directory contract above.


## 9. Expected-predecessor semantics and root-generation CAS (required before implementation)

The transaction intent must bind not only the desired new bytes, but also the exact state each operation is permitted to replace. A target name and desired digest alone are insufficient: another writer may change the target after intent creation or before recovery.

### 9.1 Explicit operation forms

Every journal operation MUST declare exactly one operation form:

- \`publish_new\`: target must be absent at intent validation and immediately before publication. Publication is no-replace. An existing target is a conflict, even if its bytes happen to match, unless the same transaction's durable completion receipt proves the operation already committed.
- \`replace_if_expected\`: intent carries the exact expected predecessor identity and digest. Immediately before replacement, recovery revalidates both. A mismatch is a conflict; recovery must not overwrite the changed target.
- \`move_pinned\`: source carries exact identity and digest; destination must be absent or match a separately declared expected predecessor. Source and destination parent capabilities are pinned and identity-checked.
- \`unlink_pinned\`: removal is permitted only when the named object still matches the journaled exact identity and digest. An absent target is idempotent success only when the durable receipt proves this transaction already removed that exact predecessor; otherwise absence is uncertain/conflicting.
- \`assert_only\`: no mutation; the target must match the exact expected identity and digest at validation and commit.

The operation schema rejects unknown fields, missing predecessor declarations, ambiguous nulls, unsafe names, non-integral identity components, and operation/type mismatches. A create-only operation must encode an explicit \`expected: absent\`; omission is not equivalent to absence.

### 9.2 Root journal generation and compare-and-swap

The root authority maintains a monotonically increasing safe-integer generation and a digest of the last committed root receipt. Every transaction intent binds:

1. unique transaction ID;
2. \`expected_root_generation\` and \`expected_root_receipt_sha256\`;
3. \`next_root_generation = expected_root_generation + 1\`;
4. complete participant identities and operation predecessor states;
5. canonical journal digest and bounded operation/byte totals.

Under the root lock, intent publication performs compare-and-swap against the currently durable root generation and receipt digest. A stale writer is rejected before any target publication. Only one unresolved root journal may exist per authority. Reuse of a transaction ID is idempotent only when the complete canonical intent is byte-identical; same ID with different claims is a hard conflict.

Recovery rechecks the root predecessor generation and receipt before rolling forward. If the root receipt already proves the next generation committed, recovery verifies every participant target against the receipt and completes journal cleanup. If the receipt proves the predecessor generation, recovery may roll forward only while every target still matches its declared predecessor or this transaction's intended new state. Any third state is a conflict and must retain all evidence. Recovery never treats an unrelated target with matching bytes as proof of ownership.

### 9.3 Publication and recovery decision table

| Journal operation | Current target state | Permitted action |
|---|---|---|
| \`publish_new\` | absent, matching stage exists | publish no-replace |
| \`publish_new\` | exact new target and durable transaction receipt exists | verify as already committed |
| \`publish_new\` | any other existing target | conflict; preserve journal/stage |
| \`replace_if_expected\` | exact predecessor identity + digest | replace using pinned operation |
| \`replace_if_expected\` | exact intended new target + matching receipt | verify as already committed |
| \`replace_if_expected\` | absent, replaced, or digest differs | conflict/uncertain; preserve evidence |
| \`move_pinned\` | exact source and permitted destination state | move pinned object, then sync both parents |
| \`move_pinned\` | source absent without matching completion receipt | uncertain; preserve tombstones/evidence |
| \`unlink_pinned\` | exact predecessor object | tombstone/remove pinned object |
| \`unlink_pinned\` | absent with receipt binding exact predecessor | verify already removed |
| \`unlink_pinned\` | absent without receipt or a different object present | uncertain/conflict |
| \`assert_only\` | exact expected identity + digest | continue without mutation |
| \`assert_only\` | any mismatch | abort before publication |

### 9.4 Required race and crash tests

Before the design is accepted for implementation, add deterministic tests for:

- two writers with the same expected root generation: exactly one may publish intent; the loser must fail before touching participant targets;
- two writers with distinct transaction IDs but the same target predecessor: no lost update and no last-writer-wins behavior;
- a target changed after intent durability but before publication: recovery detects the predecessor mismatch and preserves evidence;
- a target replaced by an object with identical bytes but different identity: identity mismatch is not silently accepted;
- duplicate transaction ID with identical intent: idempotent recovery; duplicate ID with altered digest, predecessor, participant or operation: hard conflict;
- reader racing each publication boundary: reader sees only the prior or committed root generation, never a mixed participant set;
- crash after all participant syncs, after completion receipt sync, after journal unlink and before root-directory sync;
- participant directory replacement, mount identity change, and a stale participant capability;
- retry after uncertain move/unlink with the source basename absent but a tombstone still present.

The test harness must use fresh OS processes for crash/restart cases and deterministic barriers for writer/reader races. In-process unit tests alone are insufficient for the crash contract.

### 9.5 Acceptance rule

This addendum is a design constraint, not implementation evidence. PR #320's per-directory archive/manifest transaction remains scoped to one directory. PR #321 and this addendum do not establish cross-directory atomicity until the root authority, predecessor CAS, reader gate, recovery protocol, and fresh-process tests are implemented and independently reviewed.
