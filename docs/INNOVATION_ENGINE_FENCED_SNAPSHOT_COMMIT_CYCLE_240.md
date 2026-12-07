# Cycle 240 — fenced snapshot commit protocol

**Status:** protocol model only; no production adapter or deployment.

## Finding
Cycles237–239 produced separate filesystem, writer-fence, and anti-rollback-anchor prototypes. Separate modules alone do not guarantee safe ordering across all three. A stale writer could otherwise stage or publish after losing its lock; a crash after advancing the independent anchor but before local manifest publication could leave the trusted anchor ahead of the visible snapshot.

## Resolution prototype
Added:
- docs/prototypes/fenced_snapshot_commit_protocol.py
- docs/prototypes/test_fenced_snapshot_commit_protocol.py

The coordinator models this order:
1. Assert current writer fence.
2. Validate local epoch and state digest against the independent anchor.
3. Stage the next immutable candidate.
4. Reassert the writer fence and verify the staged candidate digest.
5. Advance the independent anchor with compare-and-advance.
6. Reassert the writer fence.
7. Publish the local manifest.
8. If publication fails after anchor advancement, preserve the candidate and require recovery; recovery finalizes only a candidate matching the anchor exactly.

## Verification
- **8/8 protocol-level tests passed** (0 failures, 0 errors) in a reconstructed local harness.
- Tests cover normal commit, stale writer denial before staging, anchor outage, unverified candidate denial, anchor-advanced/publish-failed recovery, missing candidate quarantine path, writer-fence loss after anchor advancement, and non-bytes payload rejection.
- Execution qualification: tests were reconstructed from the committed design and are not byte-for-byte execution of GitHub blobs. No independent CI run or production adapter validation was available.

## Mandatory resolution register
| Finding | Resolution status | Remaining dependency | Acceptance criteria | Next action |
|---|---|---|---|---|
| Separate components can be incorrectly ordered | Protocol model supplies explicit ordering | Durable adapter integration and independent review | Exact production adapter enforces the same order with crash injection at every boundary | Keep isolated until Owner-authorized integration |
| Stale writer can lose lock during commit | Fence asserted before staging, before anchor advance, and before publish | Fence must be enforced atomically at actual storage commit; lock can be lost between assertion and operation | Consensus/storage layer validates fencing epoch in same atomic commit as manifest publication | Design storage-level fencing primitive |
| Anchor advances but manifest publication fails | Staged candidate retained; recovery requires exact epoch+digest match | Durable candidate verification and power-loss qualification | Every crash boundary recovers exact old/new commit or quarantines; no ambiguous state | Expand crash matrix and adapter tests |
| Anchor unavailable | Writer admission denied; old committed state remains | Owner-approved availability/read-only policy and independent anchor SLA | No writer commit without anchor; read-only operation is isolated from writes | Prepare availability policy for Owner review |
| Callback boundaries are not transactional | Explicitly disclosed; this is a protocol model | Concrete adapter must provide fsync/atomic replacement and lock enforcement | Atomic publication with durable candidate and fenced epoch; fault injection proves invariants | No production integration until proven |

## Security, data preservation, and alternatives
The coordinator does not make callbacks atomic and is not a distributed transaction. An assert-current check followed by a separate publish callback has a time-of-check/time-of-use window unless the storage layer itself enforces the fencing epoch atomically. The test fence and memory anchor are simulations. No real independent anchor, filesystem store, or distributed consensus system is connected.

Credible production paths:
1. Preferred: one storage/consensus commit service validates writer fencing token and anchor generation, verifies staged immutable object, and publishes the manifest atomically under a durable transaction/consensus commit.
2. Alternative: a durable transactional database with serializable compare-and-swap on (epoch, digest, generation) and object-store immutable staging, where object durability is confirmed before database pointer commit.
3. If neither is available, keep writes disabled/read-only; preserve both prior commit and candidate evidence, and require Owner-supervised trusted restore.

Before production: independent architecture/security review; authenticated quorum anchor; cross-process fencing enforced at commit point; exact filesystem/object-store semantics; disk-full, permission, torn-write, process-kill, power-loss and repeated-restart tests; anti-rollback restore tests; independent verification.

## Scope and governance
Draft branch only. No production runtime/data, SQL/Supabase, deployment, permissions, keys, external services, backups, protected roots/descendants, or canonical ledger changed. No merge requested. Canonical accepted progress remains **162/500**.
