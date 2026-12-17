# Completion-agent durable uncertainty marker contract (Agent 1)

Status: design-only. No marker, receipt store, external anchor, writer gate, journal schema, backup format, production route, or recovery endpoint is implemented by this document.

Target reviewed source revision: 4111354e95d339342316bfe1cc9e426f9f66eb40. Re-fetch PR #230 before implementation.

## 1. Purpose

The development journal currently retains its exclusive-create lock when a live transaction reports COMMIT_UNCERTAIN. That is a useful in-process fail-closed behavior, but it is not a durable post-crash fence: process termination can release operating-system resources. A fresh process must not interpret the absence of a live lock as proof that the previous uncertain transaction is safe to retry.

This contract defines the persistent state required to block all writers after an uncertain activation or durability outcome, independently of the process-held lock.

## 2. Safety invariants

1. The uncertainty marker is written before an operation can return COMMIT_UNCERTAIN, whenever the failure window permits.
2. If marker publication itself is uncertain, the store is unavailable for mutation; absence of a readable marker is not proof of safety.
3. Every process checks the marker and its independent monotonic anchor before any mutation, after acquiring the qualified transaction lock and before reading mutable state for a write.
4. A present, malformed, stale, mismatched, unverifiable, or unavailable marker means RECOVERY_REQUIRED.
5. A process-held lock and a durable uncertainty marker are separate controls. Releasing/crashing out of the lock never clears the marker.
6. Only a verified recovery receipt bound to the exact uncertain generation can clear the fence.
7. Marker clearing is a single compare-and-swap activation against the expected marker revision/digest and independent anchor generation. Concurrent or replayed recovery attempts conflict.
8. The marker and its evidence are never auto-deleted, pruned, overwritten in place, or inferred stale from PID/age.
9. A marker stored only inside the replaceable journal snapshot is insufficient. The marker/anchor must be outside the rollback domain it protects, or use an equivalent independently verifiable mechanism.
10. No worker, task, approval, RECOIN, backup, restore, or other protected side effect may proceed while recovery is required.

## 3. Proposed immutable marker record

Each uncertainty event creates a new immutable record with at least:

- protocol version and marker schema version;
- installation/journal identity and trusted storage identity;
- monotonic marker sequence and previous-marker digest;
- transaction/idempotency key and operation class;
- expected prior journal revision and generation digest;
- candidate resulting revision and generation digest, if known;
- snapshot path/generation identity and file/object identity evidence;
- commit phase reached: before rename, rename attempted, rename observed, directory durability attempted, read-back attempted;
- exact failure category and sanitized diagnostic evidence;
- timestamp for audit only (never a staleness authority);
- process/runtime identity for diagnosis only (never a liveness authority);
- hashes and identities of preserved pre/post evidence;
- status: OPEN, UNDER_REVIEW, RECOVERY_PREPARED, or CLEARED;
- previous marker digest and authenticated integrity metadata.

The marker is append-only. Status changes are new records linked by digest, not in-place edits.

## 4. Independent monotonic anchor

The marker chain requires an anchor outside the journal's replaceable/restoreable payload domain. It must provide:

- monotonic sequence/high-water enforcement;
- compare-and-swap or equivalent serialized append;
- authenticated integrity and access control;
- durable acknowledgement with explicit success/failure/uncertain result;
- read-after-write verification;
- backup/export and Owner-controlled portability;
- recovery if the anchor is unavailable, corrupted, or rolled back.

No provider is selected here. A local file stored beside the journal is not independent merely because it has a different filename. A second local file can be a useful crash-recovery witness only if its atomicity, directory protection, anti-rollback properties and failure ordering are separately proven; it is not automatically an external anti-rollback anchor.

If the independent anchor cannot be reached or its generation cannot be reconciled, mutation remains blocked. Do not silently degrade to an unanchored marker.

## 5. Write ordering and crash windows

The implementation must document and test an exact ordering. The following is a required logical sequence, not a claim that current filesystem primitives provide it:

1. Acquire the qualified stable-object transaction lock.
2. Read and validate the marker chain and independent high-water anchor.
3. If any unresolved marker exists, return RECOVERY_REQUIRED without mutation.
4. Construct the candidate journal generation and immutable evidence.
5. Persist a PREPARED intent record and obtain its durable/verified anchor acknowledgement before crossing the journal activation point.
6. Publish the candidate generation and activation record using a separately qualified atomic generation protocol.
7. Verify the active generation by identity, revision and digest.
8. Persist a COMMITTED resolution receipt referencing the exact PREPARED intent and active generation; obtain anchor acknowledgement.
9. Only then report committed and release the transaction lock.

If any step after PREPARED has an ambiguous outcome, persist or retain an OPEN uncertainty state and return COMMIT_UNCERTAIN. If the marker/anchor write response is lost, query by the same idempotency key and digest; never create a new transaction key to guess whether the prior write committed.

If the process terminates between any steps, startup performs read-only reconciliation first. It must not accept a generation solely because its filename, timestamp, or local revision appears newest.

## 6. Recovery protocol

Recovery is a distinct Owner-controlled maintenance workflow, not ordinary journal startup.

Required steps:
1. Keep all writers and protected side effects fenced.
2. Capture original marker chain, anchor state, active-generation record, candidate snapshots and all related evidence byte-for-byte; hash and inventory them.
3. Verify installation identity, trusted directory/object identities, marker chain, anchor high-water, journal generation digests, revision continuity, event continuity and idempotency coverage.
4. Produce a read-only recovery preview with exact candidate generation, proposed outcome, evidence hashes, uncertainty explanation and rejected alternatives.
5. Require fresh, one-time Owner approval bound to the installation, marker digest/sequence, anchor digest/sequence, target generation digest/revision, evidence bundle digest and recovery action.
6. Serialize recovery through a separate qualified maintenance fence; two operators cannot both activate.
7. Reconcile the exact candidate. If it is complete and valid, append a RECOVERED receipt; if not, preserve evidence and remain blocked. Do not guess or auto-roll back.
8. Append the recovery receipt to the independent anchor using compare-and-swap.
9. Verify the receipt and marker-chain head from a fresh read.
10. Clear the active fence only through a single activation/CAS transition referencing that exact verified receipt.
11. Run read-only post-recovery validation and then a separately authorized minimal writer qualification test.
12. Preserve all displaced generations and receipts under an Owner-controlled retention policy. No automatic pruning.

A recovery approval cannot authorize a different marker, installation, path, generation, or digest. Expired, replayed, revoked, or mismatched approval fails closed.

## 7. Required crash and adversarial tests

- UM-01: crash before PREPARED intent; verify no mutation can be mistaken for committed.
- UM-02: anchor accepts PREPARED but client loses response; restart resolves the same idempotency key and does not duplicate.
- UM-03: crash after PREPARED and before generation publication; writers remain blocked.
- UM-04: crash during activation; startup identifies one complete generation or remains blocked.
- UM-05: crash after activation but before COMMITTED receipt; exact generation is reconciled, no blind retry.
- UM-06: anchor accepts COMMITTED receipt but response is lost; retry is idempotent and verifies same digest.
- UM-07: marker write fails or is uncertain; store remains mutation-disabled even if marker read returns absent.
- UM-08: marker chain is truncated, reordered, duplicated, corrupted or rolled back; high-water mismatch blocks.
- UM-09: anchor unavailable, stale, forked or rolled back; all writers remain blocked.
- UM-10: two recovery operators race; one CAS wins and the other changes no evidence.
- UM-11: approval replayed against another generation/path/installation; reject.
- UM-12: marker clearing attempted without verified recovery receipt; reject.
- UM-13: backup restore replays an older journal while marker/anchor is newer; reject.
- UM-14: lock process dies while marker remains OPEN; a new process may inspect but cannot mutate.
- UM-15: recovery receipt is durable but fence-clear activation is uncertain; remain blocked until exact CAS reconciliation.
- UM-16: power-loss/storage-failure testing on each declared target; process-kill tests alone are insufficient.

Every test records marker/anchor/generation digests and machine-readable outcome. Injected exceptions and process termination do not establish power-loss durability.

## 8. Typed outcomes

At minimum:
- COMMITTED: exact generation and resolution receipt verified.
- NOT_COMMITTED: proof no activation occurred and no side effect committed.
- COMMIT_UNCERTAIN: activation or durable resolution cannot be established.
- RECOVERY_REQUIRED: unresolved marker/anchor or integrity issue blocks mutation.
- RECOVERY_PREVIEW: read-only candidate analysis; no state changed.
- RECOVERED: exact Owner-authorized recovery receipt verified and fence-clear CAS completed.
- ANCHOR_UNAVAILABLE: independent high-water cannot be established.
- ANCHOR_CONFLICT: compare-and-swap lost or sequence/digest mismatched.

These are contract labels, not implemented API values.

## 9. Qualification gates

Before implementation or integration:
- establish OS/version, filesystem/mount options, local/network/virtualized storage, runtime/version, service identity and backup/restore model;
- select and independently review an anchor provider or equivalent anti-rollback mechanism;
- prove durable append/CAS semantics and failure behavior;
- prove the anchor is outside the protected rollback domain and remains Owner-portable;
- prototype in isolation with no production routes, workers, stores, Supabase, backup or restore integration;
- pass UM-01 through UM-16 on the exact declared target;
- run existing journal and backup regression suites;
- obtain independent security review;
- obtain explicit Owner approval before any protected integration.

## 10. Current status

- Current journal has no independent durable uncertainty marker/anchor implementation.
- Current live-process lock retention is not a post-crash recovery fence.
- The existing durable adapter and backup coordination documents describe related requirements but do not implement this marker protocol.
- No anchor provider, marker schema, recovery endpoint, Owner approval ledger or fence-clear operation is selected or implemented.
- No production, database, deployment, permission, backup, restore or RECOIN action is authorized by this document.
- PR #230 must remain draft and unmerged pending implementation evidence, exact-head CI, platform qualification and independent review.
