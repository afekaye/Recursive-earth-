# Completion-agent identity, lifecycle and recovery remediation (Agent 1)

Status: design contract and regression coverage plan. This document does not add a worker, production route, database schema, external anchor, native lock adapter, recovery endpoint, or production integration.

Reviewed PR #230 base: 334de7caccfa906218dd23c9cd58f4ea2849d126
Reviewed PR #230 head: 26428b287f120d2907afbd98c1091a69d01d5a0c

## 1. Identifier identity policy (JA-13 / JA-14)

### Decision

Identifiers are opaque, case-sensitive strings. Identity is exact string equality over the supplied JavaScript string value. The system MUST NOT silently trim, lowercase, case-fold, Unicode-normalize (NFC/NFD/NFKC/NFKD), transliterate, or apply confusable-character substitution when comparing or persisting identifiers.

Consequences:
- A composed identifier such as `caf\u00e9` and a decomposed identifier such as `cafe\u0301` are distinct identities.
- `Worker-A` and `worker-a` are distinct identities.
- Visually confusable characters from different scripts remain distinct identities.
- Reusing the exact same event ID is a conflict, even if the event belongs to another task.
- Canonical JSON serialization and snapshot hashing preserve the exact identifier representation; they do not define a user-facing normalization policy.
- Randomly generated ASCII identifiers are recommended for task IDs, idempotency keys, lease tokens and event IDs. Human names/labels must be stored separately from identity keys.

No normalization is performed at lookup, insertion, idempotency comparison, event uniqueness validation, import, export, backup, or restore. A future schema or API that proposes a different policy requires a versioned migration and explicit compatibility review; it must not reinterpret existing keys.

### Validation requirements before broader integration

All identifier fields need one shared, field-specific validator with:
- explicit maximum UTF-16/code-point/UTF-8 byte bounds, chosen and documented consistently;
- rejection of empty values, leading/trailing whitespace and prohibited control characters (without silently trimming);
- rejection of unpaired UTF-16 surrogates so distinct malformed JS strings cannot collapse during downstream UTF-8 encoding;
- exact equality for uniqueness and lookup;
- explicit reserved-key handling for object-backed indexes;
- field-specific character rules where a protocol requires ASCII (for example generated machine IDs), rather than a global Unicode rewrite.

The shared `assertCompletionIdentifier` validator is now used by task invariants and journal event validation. It rejects empty/oversized values, boundary whitespace, C0/DEL controls and unpaired UTF-16 surrogates without normalizing valid identifiers. This closes the identified validator mismatch within the inspected development adapter. It does not establish that every API ingress or historical persisted record has been migrated and audited; legacy compatibility review remains required before production use.

### Required regression cases

1. NFC and NFD spellings remain distinct for task IDs, idempotency keys and event IDs.
2. Case variants remain distinct.
3. Confusable cross-script characters remain distinct.
4. Exact duplicate task IDs, idempotency keys and event IDs conflict in their respective global scopes.
5. An event ID already used by another task is rejected.
6. Whitespace/control and unpaired-surrogate inputs are rejected by the shared validator, without silently changing accepted identifiers.
7. Canonical serialization, digest, reopen, lookup and export preserve the exact accepted identifier.
8. A duplicate idempotency request with a changed task policy still conflicts; identity policy must not weaken task-policy comparison.

## 2. Lifecycle event contract

The task status union is not an audit log. Every persisted transition must have exactly one event describing the transition, and task update plus event append must be one atomic compare-and-swap commit.

### Proposed transition table

| Event | Allowed prior state | Resulting state | Required evidence |
|---|---|---|---|
| created | absent | queued | immutable task identity, payload digest, retry policy |
| leased | queued, or leased with expired lease | leased | worker identity, new lease generation/token digest, attempt, expiry |
| lease_renewed | leased with active matching lease | leased | prior/new expiry, same lease generation, actor |
| checkpoint_saved | leased with active matching lease | leased | strictly increasing checkpoint sequence and state digest |
| blocked | queued or leased with valid authority to stop | blocked | reason code, evidence digest, responsible actor; clear lease |
| retry_scheduled | leased | queued | classified transient failure, next-attempt time, bounded retry policy; clear lease |
| failed | leased | failed | terminal failure classification and evidence; clear lease |
| cancelled | queued, leased or blocked, with required authority | cancelled | cancellation actor/authority and reason; clear lease |
| succeeded | leased with active matching lease | succeeded | final checkpoint digest and any separately verified required Owner approval |

The table is a proposed v2 contract, not current implementation. In particular, `blocked`, `cancelled`, and `retry_scheduled` must not be added as event strings until their transition authority, evidence schema, state invariants, replay rules and tests are implemented together.

### Event and replay invariants

- Event revision equals the resulting task revision; creation is revision zero.
- Event timestamp equals the task transition timestamp; task timestamps never move backwards.
- Each event ID is globally unique and immutable.
- Event type must agree with the actual before/after task state; a caller cannot label an arbitrary state mutation with a plausible event name.
- A replay is idempotent only when its stable operation identity and immutable payload match. A conflicting replay is rejected, not silently treated as success.
- Lease renewal does not increment attempt. A new claim/reclaim increments attempt exactly once after a durable claim.
- Retry scheduling is explicit and persisted. No implicit immediate retry, unbounded retry, or retry based only on worker restart.
- Terminal states cannot transition without a separately authorized, auditable replay/reopen operation.
- Snapshot validation must replay the complete event stream (or verify an equivalent authenticated transition chain) and prove the final task state, revision, lease, attempt and checkpoint agree with that history. Shape checks and timestamp monotonicity alone are insufficient.
- Owner approval is a separate authenticated authority record. A worker-supplied event or task field cannot manufacture approval.

### Sensitive-operation boundary

Automatic retries and replay must remain disabled for RECOIN movements, deployment, permissions, migrations, external sharing, protected roots, descendants and other irreversible or privileged side effects. Such work requires a separate idempotency contract, explicit authorization and reconciliation of ambiguous provider outcomes before resubmission.

## 3. Durable uncertainty fencing

The current file journal's live-process lock retention is not a post-crash fence. A process crash can release operating-system resources while leaving the commit outcome uncertain.

Required architecture:
1. Before the journal activation point, persist a PREPARED intent to a separately qualified anti-rollback anchor.
2. Bind it to installation identity, journal identity, operation/idempotency key, expected prior generation, candidate generation, sequence and digests.
3. Publish the journal generation using a separately qualified atomic activation protocol.
4. Read back and verify the exact active generation.
5. Append a COMMITTED receipt to the independent anchor.
6. If any outcome after PREPARED is ambiguous, preserve an unresolved marker and block every writer and protected side effect.
7. On restart, perform read-only reconciliation first. Missing/unavailable/malformed/stale/forked anchor state means RECOVERY_REQUIRED, not permission to proceed.
8. Clear the fence only through a serialized, one-time Owner-approved recovery receipt bound to the exact marker, anchor high-water, evidence bundle and target generation.

### Prototype boundary

A useful next prototype is a pure state-machine/reference model with injected anchor outcomes (accepted, rejected, timeout-after-accept, stale read, fork, unavailable, rollback) and crash points between every protocol step. It can verify state transitions and fail-closed decisions without touching the live journal or selecting a provider.

This prototype must not be described as durable storage, anti-rollback protection, or production fencing. A real anchor implementation cannot be selected until its independent failure/rollback domain, CAS semantics, durability acknowledgement, portability, Owner control and recovery are reviewed.

## 4. Lock-race disposition

The current pathname-based lock release and failed-acquisition cleanup races remain open. Inode-check-then-unlink is not an adequate repair.

No native primitive is selected until the Owner confirms the intended deployment OS/version, runtime, filesystem/mount type, storage location, service identity and threat boundary. The prototype must hold a persistent lock object through a handle-bound OS primitive, never unlink the lock object during normal release, and prove directory ownership/ACL protection. Independent-process and permission-boundary tests are mandatory.

Linux, macOS, Windows, network filesystems, synced folders, containers and removable media remain unqualified until separately tested. No stale-lock reclamation or automatic takeover is permitted.

## 5. Current verified disposition

Historical baseline at reviewed head 26428b287f120d2907afbd98c1091a69d01d5a0c (superseded in part by the follow-up evidence below):
- Exact-head CI was observed passing 5/5 jobs.
- Task/event identifiers are not yet governed by a single complete validator.
- Unicode canonical-equivalent strings are currently distinct under exact string comparison; this document makes that behavior an explicit proposed contract, not a claim of complete validation.
- Current event types still omit blocked, cancelled and retry-scheduled transitions.
- Full lifecycle replay validation is not established by the inspected source.
- No independent anti-rollback anchor, durable uncertainty marker, recovery operation or production writer gate is implemented.
- Pathname lock races remain unresolved; no OS/filesystem is qualified.
- No independent security review has been completed.

All production, database, permission, deployment, RECOIN, protected-root and descendant boundaries remain unchanged.

## 6. Follow-up implementation evidence (Agent 1 branch)

At subsequent branch head `af9e584402804718e745a4c4943ceab537019ca1`:
- `assertCompletionIdentifier` is shared by task invariants and journal event validation.
- It rejects empty/oversized values, boundary whitespace, C0/DEL controls and unpaired UTF-16 surrogates. It preserves valid Unicode exactly and performs no normalization or case-folding.
- Task and event malformed-input regression tests were added. The exact-identity tests remain in the journal suite.
- This validator is a development adapter contract, not a claim that every API ingress or historical persisted record has been migrated and audited.

An isolated pure uncertainty decision model and tests were added:
- It permits the modeled write decision only when a COMMITTED anchor matches installation, journal, generation and snapshot digest, and its sequence meets a separately supplied trusted minimum.
- Missing, unavailable, PREPARED, malformed, stale, mismatched or rolled-back observations fail closed.
- The model has no I/O, persistence, independent anchor, trusted witness, Owner approval or production writer integration. It is not anti-rollback protection and cannot authorize real writes.

The project archive path was partially hardened:
- File inventory now records device/inode/size.
- Archive generation opens each inventoried file once, compares descriptor identity and size, reads through that descriptor, then checks identity/size/mtime/ctime and byte count again.
- A basic archive regression test was added to the test command.
- This does not eliminate directory traversal races where an ancestor directory is replaced between path-based traversal operations, nor does it provide an atomic filesystem snapshot against privileged concurrent in-place mutation. Those remain open; no claim of complete archive-path confinement is made.

Lifecycle event replay, authenticated Owner approval persistence, real independent anchor selection, durable writer fencing, and platform-qualified lock ownership remain unimplemented.


## 7. Latest implementation evidence and remaining limits (PR #230)

At exact PR head `7aa91edc1410b73c8f4aa63ee63babf7d95625bc`:

### Journal lifecycle consistency checks

- Snapshot validation now tracks the latest event type per task and enforces the implemented event-order matrix: `created` first; then `leased`, `lease_renewed`, `checkpoint_saved`, and terminal `succeeded` or `failed` events according to the implemented allowed-next-event rules.
- Event revisions must remain contiguous, and the final task status must agree with the last event type (created/queued, active lease/leased, succeeded/succeeded, failed/failed).
- A regression test rewrites a checksummed snapshot so a task claims `blocked` while its only event is `created`; journal read rejects it as corrupt.
- This is event-order and final-status consistency validation, **not complete lifecycle replay**. The existing event payloads do not reconstruct every immutable transition input, lease expiry/token generation, attempt, checkpoint sequence/digest, authority decision or timestamp relationship. Full replay, transition evidence schemas, and blocked/cancelled/retry-scheduled event types remain open.

### Uncertainty reference model

- Tests cover exact committed-anchor match, unavailable/missing anchor, PREPARED state, stale sequence, identity mismatch, journal rollback, generation/digest mismatch, malformed records and missing trusted high-water.
- This remains a pure decision model. It has no independent witness, persistence, crash-step protocol harness, authenticated Owner recovery receipt or production writer integration. It is not anti-rollback protection.

### Archive traversal boundary

- The descriptor-based regular-file read checks remain as described above.
- The traversal still uses path-based `readdirSync`, `lstatSync`, recursion and later `openSync`. An ancestor directory can be replaced between these operations. The current checks detect a changed final file object against the inventory but do not bind traversal and open to a stable directory handle.
- Do not describe this as complete path confinement or race-free traversal. A future fix requires a platform-qualified handle-relative traversal strategy and adversarial race tests; do not select a native primitive before Owner environment confirmation.

### Exact-head verification and governance

- At `7aa91edc1410b73c8f4aa63ee63babf7d95625bc`, PR workflows `49981677798` (4/4 jobs) and `49981677803` (1/1 job) completed successfully: 5/5 jobs total.
- PR #230 remained OPEN / DRAFT / UNMERGED at verification. No production, database, permission, deployment, RECOIN, protected-root or descendant changes were made.
- Authenticated Owner approval persistence, full event replay, an independent anti-rollback anchor, a durable production writer fence, platform-qualified lock ownership, archive ancestor-directory race remediation and independent security review remain open.
