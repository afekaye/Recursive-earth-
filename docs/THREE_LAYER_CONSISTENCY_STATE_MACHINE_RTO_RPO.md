# Recursive Earth — Three-Layer Workload Consistency, Failover State Machine and Recovery Objectives

**Recorded:** 7 December 2026  
**Status:** Architecture design only; proposed targets require isolated feasibility testing and Owner review before production adoption.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Working branch:** `docs/recursive-earth-500-cycle-ledger-2026-12-06`

## 1. Safety model

The three layers are independent failure-domain nodes in one coordinated cluster. For each authoritative data domain, there is only one elected writer at a time. All three nodes can host the same versioned services and share the same task/event contracts, but they must not independently commit conflicting authoritative writes.

Use a quorum-backed consensus/lease mechanism with monotonically increasing fencing epochs. A proposed 2-of-3 durable quorum is the minimum to acknowledge strongly consistent commits. The old leader must be fenced before a successor accepts writes. A minority partition must not continue financial or authorization writes.

If fewer than two nodes can safely establish quorum, enter degraded/read-only mode for strong-consistency domains. Devices may continue collecting local work in a durable pending outbox, but must not represent unconfirmed transfers, rewards, permissions or other authoritative changes as committed. This preserves availability for safe read/prepare tasks without sacrificing accounting integrity.

## 2. Workload consistency classes

| Class | Examples | Commit/replication contract | Offline/failure behavior |
|---|---|---|---|
| A — Authoritative security and financial | Owner identity, authentication/revocation, permissions, consent, RECOIN ledger, treasury/reserves | Strong consistency; quorum-durable append-only journal; stable operation ID; actor-bound payload hash; atomic receipt | No confirmed mutation without quorum. Queue only as pending; no duplicate replay; fail closed on uncertainty |
| B — Core user work and application state | User workspaces, app state, task lifecycle, sector operations, accepted user changes | Durable journal plus quorum acknowledgement for accepted shared state; schema-versioned checkpoints | Local outbox can preserve pending work; replay idempotently; divergent edits enter conflict review |
| C — Sector artefacts and collaboration | Research notes, prototypes, documents, approved sector artefacts | Versioned events, provenance, content hashes; policy-based replication and explicit conflict resolution | Local durable drafts remain recoverable; no silent last-write-wins for conflicting authoritative content |
| D — Derived/cache data | Search indexes, dashboard summaries, analytics projections, cached views | Rebuildable, eventually consistent projections from authoritative events | Rebuild from journal/checkpoints; stale status displayed explicitly |
| E — Telemetry and low-priority intelligence | Health metrics, non-sensitive diagnostics, AFEKAYE/WILL standby suggestions and joke drafts | Buffered, bounded, privacy-minimized, low priority; no authority to mutate Class A/B state | Drop only explicitly classified disposable telemetry; preserve queued user-visible drafts where promised; pause under resource pressure |

The classification is per operation, not merely per table or service. A single sector may generate both authoritative and derived records. AFEKAYE/WILL may analyse permitted context and prepare suggestions, but a suggestion is not an authorized command.

## 3. Proposed node/role state machine

Each physical/virtual node has a health state; the cluster scheduler assigns one of the active, continuity, or recovery roles. A role is not a security privilege.

States:
- `BOOTSTRAPPING`: verify identity, signed software, configuration and data provenance.
- `CATCHING_UP`: replay verified journal entries and fetch missing checkpoints.
- `READY_STANDBY`: healthy, current enough for its assigned replication policy, fenced from authoritative writes.
- `ACTIVE_LEADER`: holds the current quorum-issued lease/epoch and may commit only within its authorized scope.
- `DEGRADED`: health or replication lag exceeds threshold; do not assign new critical work.
- `FENCED`: old leadership epoch invalidated; reject all stale writes.
- `QUARANTINED`: suspected data/runtime compromise; isolate and preserve evidence.
- `DIAGNOSING`: classify fault and collect bounded, privacy-minimized diagnostics.
- `REPAIR_SANDBOX`: rebuild or patch candidate in isolation; no production credentials/data writes.
- `CANDIDATE`: signed repair/update artifact ready for verification.
- `VERIFYING`: run integrity, compatibility, security and regression suites.
- `REJOINING`: catch up from authoritative journal; verify schema and state hashes.
- `ROTATION_COOLDOWN`: stable observation period before a node is eligible for role rotation.

Permitted high-level transitions:
`BOOTSTRAPPING → CATCHING_UP → READY_STANDBY → ACTIVE_LEADER`
`ACTIVE_LEADER → DEGRADED → FENCED`
`DEGRADED → QUARANTINED → DIAGNOSING → REPAIR_SANDBOX → CANDIDATE → VERIFYING → REJOINING → READY_STANDBY`
A healthy follower can be elected only after quorum confirms a new epoch. A repaired node cannot rejoin directly as leader. It must catch up, pass independent checks and enter standby first.

## 4. Failover decision rules

- Heartbeats alone do not prove a node is dead; combine independent probes, quorum/lease expiry and dependency health.
- A suspected old leader is fenced before the new leader commits.
- If the active node fails and the other two establish quorum, elect one successor and keep the third as follower/recovery.
- If only one node remains, prohibit Class A commits and any other operation requiring quorum. Allow safe reads, local drafts and pending outbox capture only.
- If two nodes fail, the survivor preserves evidence and pending work, enters constrained mode, and waits for quorum restoration; it must not invent a majority.
- If state hashes, journal sequence or schema versions disagree, stop automatic promotion and open a recovery incident.
- Rotation requires planned handoff: pause new writes briefly if necessary, commit a checkpoint, transfer lease/epoch, verify the new leader, then resume. Do not rotate during an incident or while lag/health is outside policy.
- Never auto-delete old backups or journals as part of repair.

## 5. Candidate recovery objectives (not yet approved or benchmarked)

These are engineering targets for feasibility analysis, not service guarantees:

| Workload | Candidate RTO | Candidate RPO |
|---|---:|---:|
| Class A acknowledged RECOIN/security commit | 30 seconds for service restoration | 0 acknowledged commits, requiring durable quorum commit |
| Class B accepted core application state | 60 seconds | 0 acknowledged journal commits; pending offline work remains visibly pending |
| Class C sector artefacts | 5 minutes | 30 seconds of remote replication lag at most; local acknowledged drafts protected by local durable storage |
| Class D projections/caches | 15 minutes | Rebuildable from authoritative journal; up to 5 minutes stale projection |
| Class E standby suggestions/telemetry | 5 minutes to resume optional jobs | Up to 5 minutes for disposable telemetry; preserve promised user-visible drafts |

Feasibility depends on deployment topology, distance/latency, storage durability, platform limits, encryption and operating costs. Measure p50/p95/p99 detection, election, replay and restoration times. Owner must approve final targets and cost/security trade-offs.

## 6. Rotational scheduling contract

- Maintain one active writer per authoritative consistency domain, backed by quorum and fencing.
- Rotate eligible nodes after a configurable stable interval or capacity threshold; never rotate merely to satisfy a timer.
- Use health, lag, version compatibility, capacity, fault history and security status to choose the next candidate.
- Keep one node capable of independent recovery/verification; do not assign all nodes identical critical workloads if this exhausts recovery capacity.
- Pause rotation during degraded state, active recovery, migration, financial reconciliation or release rollout.
- Log role transitions, epochs, reasons, checkpoints and verification results.
- A role rotation is not a data migration and must not alter identity, permissions, ownership or business policy.

## 7. Required fault-injection acceptance matrix

1. Active process crash before journal append.
2. Crash after append but before quorum acknowledgement.
3. Crash after quorum acknowledgement but before client response.
4. Network partition with 1-vs-2 split.
5. Stale leader resumes after lease expiry.
6. One follower has delayed or corrupted journal entries.
7. Two nodes fail simultaneously.
8. Storage full, read-only filesystem, fsync error and disk replacement.
9. Duplicate and reordered offline replay; same idempotency key with different payload.
10. Schema/version mismatch during staged update.
11. Repair artifact signature invalid or dependency compromised.
12. Repaired node rejoins with stale checkpoint.
13. Rotation request during financial transaction or degraded health.
14. AFEKAYE/WILL standby jobs under CPU, memory, bandwidth and battery pressure.

Acceptance requires no split-brain authoritative writes, no false success, no duplicate RECOIN effect, no lost acknowledged Class A/B commit, correct pending-vs-committed UI, preserved audit evidence, and independently verified rejoin. Test evidence must include exact topology, fault injection, logs, hashes, timings and software versions.

## 8. Approval and next action

- **Architecture direction:** Owner-approved.
- **Consistency classes and state machine:** proposed design; requires feasibility review.
- **RTO/RPO values:** candidate targets only; not approved service commitments.
- **Implementation/infrastructure/database/cost/deployment:** separate explicit Owner approval required.
- **Next action:** create an isolated deterministic simulator for the 3-node state machine and fault matrix; do not connect production credentials, live data or Supabase.
