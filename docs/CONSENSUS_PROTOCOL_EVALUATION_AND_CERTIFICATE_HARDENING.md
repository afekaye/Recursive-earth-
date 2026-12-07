# Recursive Earth — Consensus Protocol Evaluation and Quorum-Certificate Hardening

**Cycle:** 51  
**Recorded:** 7 December 2026  
**Status:** Design evaluation and isolated simulator hardening on the documentation branch only. No production consensus, infrastructure or database changes.

## 1. Decision summary

Do not implement a new consensus algorithm inside Recursive Earth. The three application layers should use a mature, independently reviewed coordination/storage service for leader election, fencing and durable authoritative commits. The application must treat its own simulator as a teaching/acceptance model only.

The three execution layers and the authoritative data quorum are related but distinct:
- The execution scheduler decides which application layer runs a workload.
- The authoritative data service decides which writes are committed.
- An application process becoming active must not automatically grant it write authority.
- Financial/security commits require a durable, auditable commit receipt from the authoritative data layer.

## 2. Options evaluated

| Option | Strengths | Limitations / risks | Suitable role |
|---|---|---|---|
| Mature Raft-backed coordination service (for example etcd or Consul) | Established quorum/lease primitives, leader election, fencing metadata, operational tooling | Requires an odd-sized independent control-plane cluster, secure membership, backup/restore and operational expertise; not itself a general RECOIN ledger | Coordination, leases and leader/fencing metadata |
| PostgreSQL synchronous replication with a supported HA manager | Transactional SQL, constraints, atomic ledger updates, familiar audit/reporting model; synchronous standby can protect acknowledged commits when correctly configured | Failover orchestration, synchronous commit policy, fencing and backup/restore must be configured and tested; synchronous replication adds latency and may reduce availability | Authoritative application state and RECOIN double-entry journal |
| Managed PostgreSQL HA service | Reduces custom infrastructure and operational burden; provider handles supported failover mechanisms | Provider-specific guarantees, topology, cost, region/data-residency, restore and failover semantics must be reviewed; service availability is not automatically zero RPO | Preferred initial production candidate if Owner approves provider/cost and verified guarantees |
| NATS JetStream or another replicated event broker | Durable replicated streams, consumer replay and asynchronous distribution | A broker is not a substitute for transactional financial ledger constraints; dual-write/commit coordination creates complexity | Event distribution and derived work queues, not sole financial authority |
| Custom Raft/consensus implementation | Full control and tailored model | High correctness/security burden; subtle split-brain, membership-change, disk-fsync and timing bugs; difficult independent assurance | Rejected for production |

## 3. Recommended deployment direction

**Preferred path:** keep the existing app as the first compatible runtime, then introduce independently placed execution instances only after a separate deployment approval. Use a managed, strongly consistent PostgreSQL HA service as the authoritative state/RECOIN persistence candidate, subject to provider capability, cost, data-residency and failover review. Use the provider-supported leader/failover mechanism rather than writing a custom consensus service.

**Self-managed alternative:** PostgreSQL with synchronous replication and a mature HA manager, plus an independent quorum-backed DCS (such as etcd or Consul) where required by the chosen manager. This option requires at least three independently placed coordination members, tested fencing, safe synchronous-standby policy, WAL/archive retention, PITR, backup restore drills, secret rotation and on-call operations. Do not combine multiple lease/election systems without a documented authority hierarchy.

**Important:** do not assume three application layers imply three database replicas, or that three copies automatically make a quorum. Define the authoritative commit boundary and ensure the application receives an explicit durable commit result.

## 4. Simulator security finding — RE-059

### Issue
The Cycle 50 simulator's _has_quorum_certificate() originally accepted any committed record with len(quorum_acks) >= 2. It did not prove that acknowledgements were distinct, that acknowledgers belonged to the configured voter set, that the certificate was bound to the operation ID, or that it contained a valid fencing epoch.

### Root cause and evidence
The teaching model used a list length as a shortcut for a 2-of-3 certificate. A duplicate acknowledgement such as ["L1", "L1"] could therefore satisfy the count. An outsider acknowledgement could also be counted. This is a simulator/model weakness, not evidence of a production vulnerability.

### Correction implemented
The isolated simulator now requires:
- exactly three distinct voter identities in its model voter set;
- at least two distinct acknowledgement identities;
- every acknowledgement to be a member of that voter set;
- certificate operation ID to match the journal key being recovered;
- a positive integer epoch;
- commit records to carry operation ID, payload hash, epoch, voter set and acknowledgement identities.

Added regression tests for duplicate acknowledgements, outsider acknowledgements, operation-ID substitution and invalid epochs.

### Limits
This remains model-level validation. The simulator does not cryptographically authenticate acknowledgements, prove independent durable writes, implement Raft, handle Byzantine members, or establish real network/storage safety. A production implementation must use authenticated protocol messages and a mature consensus/data service; it must not trust fields supplied by an application caller.

### Alternative
If the model grows beyond a small acceptance aid, replace it with protocol-specific integration tests against the selected mature consensus/HA stack rather than adding custom consensus semantics to the simulator.

### Dependencies and security/data implications
A real implementation requires a fixed membership model, authenticated node identities, key rotation, durable acknowledgement semantics, fencing tokens enforced at the storage boundary, network partition tests, WAL/journal durability, backup/PITR and independent monitoring. Never acknowledge a RECOIN transaction based only on application-level replication metadata.

### Verification criteria
Run the exact updated simulator test suite in CI; require duplicate/outsider/forged/stale-epoch/mismatched-operation certificates to be rejected. Later integration testing must demonstrate actual quorum durability, fencing at the storage boundary, process restart, power loss, partition, replay and no duplicate financial effect.

### Approval and next action
The isolated simulator hardening and test automation are within the approved design/prototype scope. Production protocol selection, provider, infrastructure, cost, database/schema, secrets and deployment require separate explicit Owner approval. Next: run CI against the exact committed simulator, inspect job logs, and expand the fault matrix. Do not connect production data or credentials.

## 5. Cycle acceptance

The simulator's overly permissive certificate predicate was corrected in the isolated prototype and regression cases were added. CI evidence must be inspected before marking the tests verified. The design explicitly rejects a bespoke production consensus implementation and provides managed and self-managed alternatives with implementation and verification paths.
