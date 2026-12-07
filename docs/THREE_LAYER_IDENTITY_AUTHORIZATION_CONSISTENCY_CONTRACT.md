# Recursive Earth — Three-Layer Identity, Authorization and State-Consistency Contract

**Cycle:** 113  
**Status:** Architecture design only. No runtime, identity provider, database, permissions or session settings changed.
**Related:** RE-052–054, RE-138–140, RE-143–148, RE-158, RE-163–165.

## 1. Governing principle

Recursive Earth decentralizes execution, storage replicas, recovery and sector services without decentralizing or fragmenting Owner authority. The ecosystem has one logical identity/governance authority and multiple independently supervised execution layers.

**Decentralized execution; unified governance.**

No layer may independently redefine the Owner, grant itself permissions, bypass consent, settle RECOIN or accept stale security state.

## 2. State consistency classes

### Class A — Strongly consistent / quorum-committed
These records must be committed through a fenced leader and quorum (or an equivalent strongly consistent authoritative service):
- Owner identity, owner_claimed and immutable project identity;
- user identity, account status, roles and permissions;
- session issuance/revocation epochs and step-up approvals;
- consent, sharing and commercialization approvals;
- sector access policies and allowlists;
- RECOIN transaction headers, postings, idempotency keys, balances and treasury/reserve records;
- financial reward verification and issuance policy versions;
- canonical root/protected descendant authority references;
- audit sequence numbers, security incidents and restore approvals;
- signing-key IDs, key rotation epochs and policy revisions.

Sensitive writes fail closed without quorum. A single node must never accept an isolated write that can later conflict with another layer.

### Class B — Replicated with bounded staleness
- application state snapshots;
- task journals and non-financial sector data;
- descendant application working state (excluding protected authority records);
- user preferences, drafts and non-sensitive activity history;
- AI research notes and innovation proposals;
- cached sector catalogues and search indexes.

Each record needs source, revision, timestamp, provenance and reconciliation rules. Stale reads must be labelled; stale writes must not overwrite newer versions.

### Class C — Recomputable / eventually consistent
- analytics dashboards;
- search indexes and derived summaries;
- non-authoritative metrics;
- AI-generated suggestions and standby digests;
- performance telemetry and cache entries.

These may be rebuilt from authoritative records and must never be used as the source of financial, identity or permission truth.

## 3. Three-layer leadership and fencing

Use one logical leader for each strongly consistent write domain:
- Layer 1 may lead normal operation;
- Layer 2 maintains warm continuity and can take over after valid election;
- Layer 3 maintains independent recovery/verification capability.
- Roles rotate only after controlled handover and health checks.

Every leadership change increments a monotonic fencing epoch. Each write carries the current epoch; the authoritative store rejects stale epochs. Lease expiration alone is insufficient because a partitioned former leader may continue running.

For a three-node quorum, a majority (2 of 3) is required to elect a leader and commit strong-consistency writes. If no majority exists, all Class A writes stop. Do not allow two isolated layers to become independent leaders.

Use a consensus implementation (e.g. Raft-backed service) or a managed strongly consistent datastore with equivalent fencing/transaction guarantees. Do not invent a custom consensus protocol for production.

## 4. Identity and session model

- One immutable project ID and Owner ID are anchored in a protected identity registry.
- All layers resolve users and current permissions from the same authoritative identity service.
- Use a KMS/HSM-backed signing service or central token issuer with key IDs and public-key verification (JWKS) so every layer can validate the same tokens without copying private signing keys into each runtime.
- Every session has a unique session ID, user ID, issue time, expiry, key ID and revocation epoch.
- Revocation is strongly consistent and monotonic; a revoked session cannot be re-enabled by restoring an older backup.
- High-risk Owner actions require a one-use step-up token bound to the exact action and canonical payload hash.
- Role/permission changes increment a security policy revision; layers reject stale revisions for sensitive actions.
- If the identity service or revocation state is unavailable, sensitive actions fail closed; non-sensitive reads may continue from clearly labelled cached state.

## 5. RECOIN and transaction consistency

- All RECOIN transactions use a single authoritative transaction ID and permanent idempotency key.
- A transaction commits only when debit/credit postings, balance projection, policy version, approvals and audit record commit atomically.
- Offline financial actions remain pending; they are not spendable or reported as settled until quorum commit and receipt verification.
- A duplicate retry returns the original receipt; changed payload with same key conflicts.
- No layer may independently mint/credit or locally settle value while partitioned.
- Balance projections are rebuildable from immutable postings; each projection records the committed journal sequence.

## 6. Backup, restore and replication

- Journal entries are replicated with sequence numbers and integrity hashes.
- Acknowledged Class A commits require durable quorum confirmation.
- Checkpoints reference the last committed sequence and hash chain.
- Restore must preserve monotonic security state (Owner identity, claim status, session revocations, roles/permissions, credential epochs) and protected descendants.
- A restore from stale backup cannot roll back security or financial events.
- Repaired layers catch up from verified journal/checkpoint before rejoining rotation.

## 7. Failure behavior

| Failure | Required behavior |
|---|---|
| One layer process crash | Remaining quorum continues; fenced replacement takes over |
| One host loss | 2/3 quorum continues, with degraded redundancy warning |
| Network partition 2+1 | Majority side may commit; minority side is read-only and fenced |
| Two layers unavailable | No quorum; Class A writes stop, read-only mode where safe |
| Revocation registry unavailable | Sensitive/Owner actions fail closed |
| Stale leader resumes | Storage rejects stale fencing epoch |
| Replication lag exceeds threshold | Remove lagging layer from rotation; no promotion |
| Key rotation in progress | Validate by key ID/overlap policy; reject unknown/retired keys |
| Backup restore requested | Stage and diff; preserve monotonic security state; require Owner step-up |
| RECOIN commit receipt missing | Keep pending/needs_review; never assume settled |

## 8. Verification plan

1. Partition 2+1 and prove only majority side commits.
2. Resume stale leader and prove old fencing epoch is rejected.
3. Revoke a session on one layer and prove all layers reject it.
4. Change a role/permission and prove stale cache cannot authorize sensitive action.
5. Fail over during RECOIN debit/credit commit and prove exactly one balanced transaction.
6. Retry same idempotency key across layers and prove one effect.
7. Restore stale backup and prove owner_claimed, password/permission revocations and session epochs do not roll back.
8. Rotate signing key and prove old/new key overlap and revocation behavior.
9. Lose two layers and prove no Class A writes are accepted.
10. Repaired layer rejoins only after journal/hash catch-up and independent verification.

RTO/RPO targets must be set per workload after measuring deployment and quorum performance. For acknowledged financial/identity commits, target RPO is zero by design; this requires durable quorum acknowledgment, not asynchronous best-effort replication. Exact RTO targets remain an Owner-approved service objective.

## 9. Approval and next action

This contract is architecture-only. It does not authorize infrastructure procurement, key provisioning, database/schema changes, production runtime changes, permission changes or deployment.

**Exact next action:** build an isolated consensus/fencing simulator with three independent state replicas and fault injection, then define measurable RTO/RPO targets before proposing production infrastructure.
