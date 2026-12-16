# Completion-agent durable transaction adapter contract (Agent 1)

Status: design-only. This document defines a prospective adapter boundary for task lifecycle, Owner approval, worker registry/revocation and audit outbox records. It does not implement or select a production database, alter RecursiveEarthStore, provision infrastructure, create schema, or enable routes/workers.

## 1. Design constraints

The adapter must preserve these independent authority domains:
- Owner approval authority belongs to the configured Recursive Earth Owner and its verified approval guard.
- Worker identity grants only its explicitly registered task capabilities.
- Task lifecycle state does not imply Owner approval.
- Audit evidence records decisions; it does not itself grant authority unless the approval state machine explicitly confirms the required audit anchor.
- Supabase, local filesystems, GitHub and other providers are replaceable infrastructure, not project authority.

The current completion journal is a development/test adapter, not a production authority. The current RecursiveEarthStore persistence and audit methods do not expose a transaction result suitable for high-impact approval or revocation. No adapter can be declared production-qualified from those existing interfaces alone.

## 2. Required adapter surface

A future adapter should expose narrowly typed operations rather than a generic arbitrary-state mutation API:

- `readTask(taskId)`
- `createTask(command, idempotencyKey)`
- `claimTask(taskId, expectedRevision, workerProof, leaseRequest)`
- `renewLease(taskId, expectedRevision, workerProof, leaseToken)`
- `appendCheckpoint(taskId, expectedRevision, workerProof, checkpoint)`
- `commitTaskTransition(taskId, expectedRevision, workerProof, transition)`
- `prepareOwnerApproval(scope, ownerProof, idempotencyKey)`
- `commitOwnerDecision(previewId, expectedRevision, ownerProof, decision)`
- `revokeOwnerApproval(approvalId, expectedRevision, ownerProof)`
- `readWorker(workerId)`
- `enrollWorker(enrollment, ownerProof, idempotencyKey)`
- `rotateWorkerCredential(workerId, expectedGeneration, proof, ownerProof)`
- `revokeWorker(workerId, expectedGeneration, ownerProof, idempotencyKey)`
- `readTransactionByIdempotencyKey(scope, key)`
- `readAuditOutbox(cursor, limit)`
- `recordAuditAnchor(outboxEventId, anchorReceipt)`

The concrete API may differ, but authority must remain operation-specific. Do not expose `putState`, arbitrary table writes, generic patch objects, or worker-callable approval/revocation methods.

## 3. Commit result is mandatory

Every mutating operation returns one of four explicit outcomes:
- `committed`: transaction ID, resulting revision/generation, stable event IDs and a verified read-back receipt.
- `conflict`: expected and observed revision/generation, without applying the requested mutation.
- `failed_before_commit`: proof that the authoritative transaction did not commit.
- `commit_uncertain`: outcome cannot be established; no protected side effect may proceed until read-only reconciliation.

A timeout, network exception, process termination or lost response is not proof of failure-before-commit. On uncertainty, resolve by transaction/idempotency key against the authoritative adapter; do not blindly submit a new key.

## 4. Atomic commit unit

For an Owner decision, one authoritative transaction must bind:
- task ID, type/schema, payload digest and expected/resulting task revisions;
- approval ID, decision and exact scope;
- Owner principal, verified session reference and step-up evidence reference;
- policy version and handler/side-effect scope;
- idempotency key and canonical request digest;
- lifecycle event and audit outbox event;
- transaction ID, generation and server-assigned timestamp.

For worker revocation, one authoritative transaction must bind:
- worker ID, credential key ID and expected/resulting credential generation;
- active/suspended/revoked state;
- affected leases and pending side-effect intents;
- revocation event and audit outbox event;
- idempotency record and canonical request digest;
- transaction ID and monotonic registry revision.

No success may be returned if only a subset is committed. If the chosen storage engine cannot atomically commit this set, define a recoverable generation protocol with a single fenced activation point and explicit uncertainty state.

## 5. Compare-and-swap and serialization

Every mutation uses expected revision and generation checks. Concurrent task claim, lease renewal, checkpoint, completion, approval, revocation, rotation and policy update must have deterministic serialization or return conflict.

The adapter must define:
- transaction isolation and uniqueness constraints;
- idempotency-key namespace and retention;
- ordering of events and per-aggregate revision rules;
- linearization point for approval activation and worker revocation;
- fencing token format and monotonicity;
- behavior when two independent processes or hosts contend;
- behavior after failover, replica lag, network partition or lost acknowledgement.

Do not claim multi-host safety from a local exclusive lock or filesystem rename. Do not claim immediate revocation while positive authorization caches can outlive the revocation commit.

## 6. Audit outbox and activation

The audit outbox record is committed atomically with the authoritative decision. Delivery to an independent audit anchor is retryable and idempotent. The anchor receipt must identify the exact event ID and digest.

For high-impact Owner approval:
1. Commit decision and outbox as non-active/pending.
2. Deliver and verify independent anchor receipt.
3. Activate through a second compare-and-swap transaction that references the exact anchor receipt.
4. Worker rechecks active approval and current task revision at the side-effect boundary.

For worker revocation, local authoritative denial must take effect at its commit linearization point. Independent audit anchoring may be retried, but audit delivery failure must not reactivate or continue accepting the revoked credential. The revocation record and outbox must remain durable and recoverable.

## 7. Anti-rollback, backup and restore

Backups must preserve task revisions, approval decisions, credential generations, revocation tombstones, idempotency records, outbox events, audit receipts and monotonic high-water marks.

Restore must not:
- resurrect revoked worker credentials;
- reactivate expired/revoked Owner approvals;
- reset task or registry revisions;
- replay a previously consumed idempotency key as a new operation;
- silently omit an outbox event or audit anchor.

The recovery design needs a monotonic anti-rollback anchor outside the rollback domain or an equivalent independently verifiable mechanism. A restored snapshot that cannot prove its generation is not eligible to authorize workers or side effects.

## 8. Adapter qualification suite

The adapter is not production-qualified until it passes:
1. Same-key/same-digest idempotent replay and same-key/different-digest conflict.
2. CAS races across two independent processes and, if claimed, two independent hosts.
3. Crash injection before commit, during commit, after commit before response, and during read-back.
4. Explicit verification of every `commit_uncertain` outcome by transaction ID.
5. Atomic task + event + idempotency + outbox commit.
6. Atomic approval + task revision + event + idempotency + outbox commit.
7. Atomic worker generation increment + revocation + lease invalidation + event + outbox commit.
8. Audit sink outage, duplicate delivery, delayed delivery, invalid receipt and anchor recovery.
9. Revocation racing with lease renewal, checkpoint, task completion and external side-effect dispatch.
10. Stale replica/cache and network partition fail-closed tests.
11. Backup/restore and anti-rollback tests with revoked credentials and expired approvals.
12. Corrupt snapshot/record, missing event, mismatched digest and partial-generation recovery tests.
13. Permission tests proving worker cannot call Owner operations or alter approval/audit records.
14. Export/import portability with exact digest and revision preservation.
15. Linux, macOS and Windows qualification for any local durable adapter.
16. Independent review of storage isolation, transaction guarantees, cryptographic key custody, audit anchor independence and operational recovery.

## 9. Provider selection gates

### Transactional relational store
Require proof of transaction isolation, constraints, durable commit acknowledgement, read-after-write consistency, RLS/privilege review, backup restore, key custody, export portability, project ownership and replaceability. No schema or cloud changes are authorized here.

### Local generation store
Require proven OS-specific locking/fencing, atomic activation, file and directory durability, recovery after process/system crash, bounded resource use, immutable evidence and cross-platform qualification. Existing development journal semantics are not automatically sufficient.

### Existing RecursiveEarthStore
Not acceptable as-is. Any extension requires an independently reviewed transaction API, explicit commit outcomes, coordinated generation of primary and recovery snapshots, locking/fencing, audit outbox, anti-rollback, failure injection and backward compatibility. Do not retrofit this into unrelated persistence callsites as incidental work.

No provider is selected by this design.

## 10. Implementation gates

1. Independently review this contract and the approval/worker threat models.
2. Select a provider only after documenting ownership, failure model, key custody, portability and recovery.
3. Implement an isolated adapter prototype and deterministic failure-injection suite, not wired to production.
4. Obtain explicit Owner authorization for any production schema, store, credentials, routes, secrets, host provisioning or deployment.
5. Run security review and Linux/macOS/Windows qualification.
6. Only then consider a disabled-by-default integration and staged acceptance.

Current status: design contract only. No durable production adapter, registry, approval ledger, audit anchor, worker runtime, endpoint or migration has been implemented.
