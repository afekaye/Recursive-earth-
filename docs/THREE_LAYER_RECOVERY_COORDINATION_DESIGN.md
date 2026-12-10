# Three-Layer Recovery Coordination Design

**Cycle 284 — architecture proposal only.** Baseline: `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`. No production, database/Supabase, backup, permission, authentication, deployment, external service, canonical root or protected descendant changes are authorized.

## Finding

The current application has a primary local JSON state file, a `.last-good` shadow, local backup bundles, corruption quarantine and atomic file replacement. These are useful local recovery controls, but they are not three independent operational layers. The primary, shadow and backups may share the same process, host, storage, credentials and failure domain. Main has no unified RecoveryCoordinator, three-layer health/role state machine, replicated task/activity journal, quorum-authorized writer handover, or repair/rejoin workflow.

Related draft prototypes are separate research artefacts:
- PR #59 / Cycle 234: quorum witness, split-brain and leader failover model.
- PR #60 / Cycle 235: certified snapshot replica catch-up.
- PR #61 / Cycle 236: staged crash-safe snapshot installation.
- PR #62 / Cycle 237: filesystem durability.
- PR #63 / Cycle 238: cross-process writer fencing.
- PR #64 / Cycle 239: independent anti-rollback anchor.
- PR #65 / Cycle 240: fenced snapshot commit protocol.
- PR #66 / Cycle 241: atomic fenced-commit authority reference model.

All are Draft/unmerged. Several tests were reconstructed locally rather than run against exact committed blobs; some prototypes are in-memory or test doubles. None establishes production high availability.

## Three operational layers

### Layer 1 — primary execution
Runs normal requests under a valid writer lease. Authenticates and authorizes every operation, appends durable task/event intents, writes versioned checkpoints, and commits through the shared fenced commit authority. On local corruption, torn writes, storage failure or uncertain commit, isolates itself and stops unsafe writes.

Failure domain: primary process, host and storage volume.

### Layer 2 — independent standby and replica
Runs on a separate process and independently recoverable host/volume. Receives ordered journal events, verifies hashes/sequences, stores checkpoints and receipts, and can take over eligible tasks only after a quorum-authorized fencing/epoch transition. Divergent replicas remain quarantined and non-voting.

Failure domain: separate host and storage; preferably a separate availability zone.

### Layer 3 — independent recovery executor, witness and protected archive
Stores durable task/event history and certified checkpoints; maintains an independent monotonic epoch/high-water mark; validates quorum and anti-rollback; retains immutable recovery evidence; and provides a recovery execution environment for eligible work.

Failure domain: separately administered account/trust domain, preferably a separate region or provider. A second folder under the same credentials is not independent.

All three layers must carry the same operational context and be able to recover eligible work. They must not be treated as three copies of a file.

## Shared operational context

Use a versioned, authenticated envelope containing:
- ecosystem ID and schema version;
- event ID, task ID, parent task ID and stable idempotency-key hash;
- authenticated actor ID, authorization/policy version, Owner approval and consent references where required;
- operation class and permitted scope;
- canonical payload hash and previous-event hash;
- monotonic sequence, commit index, writer epoch and lease/fencing reference;
- checkpoint ID, source/target layer and replication receipts;
- lifecycle state, timestamps and recovery correlation ID.

Never replicate passwords, bearer tokens, signing secrets or private keys. Store references and hashes, not credentials.

Required append-only journals:
1. **Task journal:** intent, dependencies, eligibility, owner, lease, attempts, result and recovery state.
2. **Activity/event journal:** monotonic sequence, hash-linked events, actor and authorization provenance.
3. **Transaction receipt journal:** actor + operation + stable ID + payload hash + durable outcome.
4. **Checkpoint journal:** signed manifest, schema, sequence, head hash, state digest, generation, replica acknowledgements and anti-rollback reference.
5. **Recovery journal:** health, isolation, fencing, promotion, reconciliation, repair, test and rejoin events.

Do not silently truncate authoritative journals. Archival must preserve identifiers, cryptographic continuity and replay protection.

## Commit and failover protocol

Start with fixed three-member membership and a majority of two for authoritative writer transition and state advancement. Membership changes require a separately reviewed joint-consensus/reconfiguration process.

1. Authenticate and authorize the request; re-check Owner approval and consent where required.
2. Create a stable task/event ID, idempotency hash, payload hash and journal intent.
3. Durably write and replicate the candidate event.
4. The commit authority validates current lease/fencing epoch, expected sequence/generation, candidate durability receipts and a proposal-bound majority certificate.
5. Atomically advance epoch, commit index, checkpoint/head pointer and idempotency receipt at the authoritative commit boundary.
6. Acknowledge success only after the configured durable quorum condition. RECOIN cannot be represented as settled before durable commit.
7. On ambiguous outcomes, preserve the event and resolve by receipt lookup; never blindly repeat non-idempotent side effects.

On failure, detect and isolate the suspect layer, fence its writer epoch, promote only a healthy layer with the highest quorum-certified checkpoint, reconcile contiguous journal events and receipts, then resume eligible work.

If fewer than two independent members can establish authority, enter read-only/degraded mode. Preserve safe reads and isolated analysis, but do not accept authoritative writes, financial settlement or permission changes. One surviving layer is not proof of authoritative state. Do not select state by timestamp or overwrite divergent evidence.

## Repair, verification and rejoin

1. Keep the failed layer isolated and non-voting.
2. Diagnose process, host, storage, software, key, clock, journal and checkpoint state.
3. Preserve forensic evidence and pre-repair state.
4. Rebuild from the highest valid quorum-certified checkpoint.
5. Install through staged, digest-verified, crash-safe snapshot installation.
6. Replay contiguous journal tail and reconcile idempotency receipts.
7. Verify schema, digest, hash-chain head, sequence, generation, epoch, Owner policy version and security invariants.
8. Run health, authorization, persistence, replay, recovery and failover tests.
9. Rejoin as a non-voting learner; verify exact catch-up.
10. Admit as voting member only after quorum approval and recorded verification.

Any ambiguous or failed step leaves the layer quarantined and non-voting.

## Orderly rotation

Maintain one active writer, one warm synchronized standby and one independent recovery/witness member. Rotate roles only after a certified checkpoint, caught-up journal head, health checks, quorum, new fencing epoch and confirmed lease transfer. Do not rotate during degraded operation, journal gaps, pending financial transactions, incomplete restore or governance transitions. The scheduler cannot change Owner authority, permissions, financial policy, sharing or deployment.

## Security and data preservation

- Server-side authorization remains authoritative on every layer; replication grants no permission.
- Quorum certificates bind exact proposal, sequence, epoch, digest, membership and validity.
- Signing keys require protected custody, rotation, revocation and recovery.
- Use least-privilege service identities, encrypted transport/storage and auditable access.
- Never prune, overwrite, reset or discard uncertain journal/checkpoint evidence.
- RECOIN requires durable actor/operation/payload-bound receipts and atomic accounting before failover replay.
- Provider, region, KMS/HSM, immutable storage and recurring cost choices require Owner approval.

## Alternatives and interim containment

**Preferred:** reviewed consensus/commit authority across three independent failure domains, authenticated quorum, durable journals, immutable checkpoints and separately administered anti-rollback.

**Alternative:** serializable database compare-and-swap plus immutable object storage and a separate recovery executor, only if epoch, generation, idempotency receipt and active checkpoint pointer advance in one serializable transaction.

**If infrastructure/approval is unavailable:** retain current local recovery, label it single-node recovery (not high availability), preserve all copies and fail closed/read-only when commit integrity is uncertain. Do not simulate failover by copying files or promoting stale replicas.

## Implementation and acceptance plan

**Phase A — contract:** map mutations, side effects, audit, backup and sync to one commit protocol; version event/task/receipt/checkpoint/membership schemas.

**Phase B — isolated prototype:** implement deterministic coordinator and durable adapter interfaces in a separate branch with synthetic state and temporary directories. Inject process kill, partition, delayed/duplicate/out-of-order messages, torn writes, disk full, fsync/rename failure, stale lease, anchor outage, malformed certificate, key rotation and ambiguous commit.

**Phase C — staging qualification:** only after Owner approval, provision three independent domains and test failover, recovery, repair, learner rejoin, rotation and restore across intended OS/filesystem topologies.

**Phase D — controlled integration:** present providers/costs, data-flow/privacy, threat model, migration/rollback, test evidence and runbooks for explicit Owner approval before credentials, schema, deployment or production cutover.

Acceptance criteria:
- No two layers can commit under conflicting writer epochs, including partition and pause/resume.
- No acknowledged commit is lost after any single-layer failure.
- Same actor/operation/key/payload returns original receipt; changed-payload reuse is rejected.
- Failover starts only from the highest quorum-certified checkpoint and contiguous journal.
- Repaired layers rejoin non-voting, catch up exactly, pass tests, then regain voting status.
- No Owner permission, financial, sharing or deployment action is promoted by failover.
- No original backup, journal, checkpoint, canonical root or protected descendant is overwritten or discarded.

## Cycle 284 resolution register

- **Finding:** three-layer coordination is absent from main; local recovery exists and separate prototypes cover parts of the design.
- **Root cause:** individual recovery primitives were prototyped without one versioned cross-layer contract and authoritative commit/failover coordinator.
- **Solution:** this design defines independent failure domains, shared context/journals, quorum commit, failover, repair/rejoin, rotation, approvals and measurable acceptance.
- **Alternative:** current local recovery with explicit single-node limitations and read-only containment when uncertain.
- **Dependencies:** three independently administered execution/storage domains, durable journal, authenticated quorum/commit authority, protected keys, immutable checkpoint storage, monitoring and platform qualification.
- **Approval:** Owner approval required for provider selection, credentials, infrastructure spend, database/schema, deployment, permissions and production integration.
- **Status:** design only; no production changes or runtime tests. The exact next action is Owner review of failure-domain/resource choices while safe read-only audits continue.
