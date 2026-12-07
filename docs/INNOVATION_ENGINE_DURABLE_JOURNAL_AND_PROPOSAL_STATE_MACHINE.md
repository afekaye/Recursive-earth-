# Recursive Earth — Innovation Engine Durable Journal and Proposal State Machine

**Design cycle:** 218  
**Date:** 7 December 2026  
**Repository:** `afekaye/Recursive-earth-`  
**Application baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Canonical ledger branch checkpoint before this design:** `1a344c777bcfe9e23f5f9ff8440270b959977306`  
**Status:** design-only; not implemented; no database, scheduler, source, permissions, infrastructure or production changes.

## 1. Purpose and design boundary

This specification defines the durable task/event journal and proposal lifecycle for RE-357, the missing central Recursive Earth innovation and improvement engine.

It is a domain-level contract that must plug into the existing Owner-approved three-layer consistency and resilience architecture. It does **not** create a second consensus protocol, a competing leader-election system or a separate authoritative journal. The existing three-layer design supplies independent failure domains, quorum, fencing epochs, checkpoint replication, failover and verified rejoin. The innovation engine supplies research-task identity, evidence, experiments, proposals, approval and outcome semantics.

The system must preserve the distinction between:

- a discovery and a verified finding;
- a prototype and production code;
- a proposal and Owner approval;
- Owner approval and production deployment authorization;
- a submitted task and a durably committed task;
- an attempted experiment and a reproducible verified result;
- a paused/blocked task and a completed task.

## 2. Reuse existing architecture rather than duplicate it

The existing design already specifies:

- three independent failure-domain nodes;
- one elected writer per authoritative data domain;
- proposed 2-of-3 durable quorum for strongly consistent commits;
- monotonically increasing fencing epochs;
- read-only/degraded behavior without quorum;
- workload consistency classes;
- versioned checkpoints, append-only event journals and idempotent operation IDs;
- controlled role rotation and verified rejoin.

The innovation journal should be a namespaced domain stream in that shared journal. It must inherit the same membership, lease, quorum, fencing, commit-receipt and recovery rules. It must not invent its own quorum acknowledgements or allow each layer to independently commit the same task transition.

**Consistency mapping:**

| Innovation data | Existing consistency class | Required behavior |
|---|---|---|
| Owner approval, permission decision, deployment authorization, financial or destructive-action gate | A — authoritative security/financial | Quorum-durable, immutable receipt; fail closed without quorum |
| Task state, accepted research result, proposal state, artifact references and checkpoints | B — core application/task state | Durable journal and quorum acknowledgement before reporting accepted/committed |
| Sector research artefacts and collaboration drafts | C — sector artefacts/collaboration | Durable local outbox and replicated checkpoint according to existing class-C policy; explicitly pending until accepted |
| Search indexes, dashboards, recommendation summaries | D — derived/cache | Rebuild from authoritative events; stale state labelled |
| Low-priority telemetry and scheduler metrics | E — telemetry | May buffer locally; never used as proof of a committed task or approval |

Do not change the existing candidate RTO/RPO values or mark them approved through this specification.

## 3. Logical record model

These are logical records and storage-adapter contracts, not an approved SQL schema or migration.

### 3.1 Innovation task

Minimum fields:

- `task_id`: stable, globally unique identifier;
- `schema_version`: task-contract version;
- `task_type`: discovery, audit, research, experiment, prototype, validation, proposal or follow-up;
- `sector_id` and `capability_id`: stable references to the sector/capability registry;
- `created_by`, `owner_scope` and authorized actor context;
- `priority`, `risk_class`, `data_classification` and consistency class;
- `input_refs` and `input_hash`: immutable references/hashes for the exact inputs;
- `idempotency_key`: stable logical operation key;
- `status`, `created_at`, `updated_at` and `next_action`;
- `attempt_count`, bounded retry policy and `last_error_class`;
- `lease`: layer ID, fencing epoch, lease expiry and quorum certificate reference;
- `checkpoint_ref`, `latest_event_seq` and `latest_event_hash`;
- `approval_receipt_refs`, `artifact_refs` and `proposal_ref`.

Task records are materialized views of the event journal. They are not the sole source of truth.

### 3.2 Append-only task event

Every accepted transition is an immutable event containing:

- `event_id`, `task_id`, monotonically increasing `task_seq`;
- `event_type`, `from_state`, `to_state`;
- `operation_id`, `idempotency_key`, `attempt_id`;
- `actor_type`, `actor_id`, authority/permission snapshot reference;
- `layer_id`, `fencing_epoch`, lease/commit receipt reference;
- `occurred_at`, `committed_at`, `schema_version`;
- `previous_event_hash`, `payload_hash` and `event_hash`;
- evidence/artifact references and structured, redacted reason.

Events must not contain API keys, bearer tokens, passwords, service-role credentials or unnecessary raw personal data. Sensitive artifacts are encrypted and stored separately; the journal records stable references and hashes.

### 3.3 Checkpoint

A checkpoint binds:

- task ID and last committed event sequence;
- event-chain head hash;
- materialized task-state hash;
- schema and pipeline version;
- referenced artifact hashes;
- quorum/commit receipt and checkpoint time;
- layer and fencing epoch that created it.

A checkpoint is valid only if its event chain, state hash, schema and required artifact references verify. A checkpoint never authorizes a state transition by itself.

### 3.4 Research artifact and evidence source

Each source/artifact records stable ID, version, content hash, source URI or internal reference, capture timestamp, publisher/creator, trust classification, data classification, license/usage constraints, transformation history, tool/model/provider version, environment manifest, reviewer and validation results.

External content and model outputs are untrusted data. Store provenance and claims separately; never execute instructions embedded in retrieved content.

### 3.5 Proposal and Owner approval receipt

A proposal contains the exact target scope, problem/evidence, alternatives, dependency graph, security/data implications, expected outcomes, implementation plan, tests, rollback plan, artifact/change-set hash, risk classification and independent review.

An approval receipt binds the exact proposal hash and version to:

- verified Owner identity;
- allowed action and environment;
- explicitly included/excluded resources;
- approval timestamp and expiry;
- any conditions, budget and limits;
- revocation state and immutable audit reference.

If the proposal or artifact hash changes, the old approval is invalid. The engine cannot create, approve or broaden its own approval receipt.

## 4. Task state machine

| State | Meaning | Allowed next states / guards |
|---|---|---|
| `CREATED` | Task request received but not accepted | `QUEUED` only after schema, identity, policy and idempotency validation; otherwise `BLOCKED` or `REJECTED` |
| `QUEUED` | Durably accepted and awaiting capacity | `TRIAGED`, `BLOCKED`, `CANCELLED` |
| `TRIAGED` | Scope, risk, sector and evidence needs classified | `RESEARCHING`, `BLOCKED`, `REJECTED` |
| `RESEARCHING` | Approved read-only discovery/research underway | `EVIDENCE_REVIEW`, `FAILED_RETRYABLE`, `BLOCKED` |
| `EVIDENCE_REVIEW` | Source provenance, reliability and contradictions reviewed | `HYPOTHESIS`, `RESEARCHING`, `BLOCKED`, `REJECTED` |
| `HYPOTHESIS` | Testable opportunity or defect formulated | `EXPERIMENT_READY`, `PROPOSED`, `BLOCKED` |
| `EXPERIMENT_READY` | Isolated test plan, fixtures and resource budget approved | `SANDBOX_RUNNING` only when sandbox policy and resource checks pass |
| `SANDBOX_RUNNING` | Prototype/experiment executing in isolation | `VALIDATING`, `FAILED_RETRYABLE`, `QUARANTINED`, `BLOCKED` |
| `VALIDATING` | Independent technical/security/data checks underway | `PROPOSED`, `EXPERIMENT_READY`, `BLOCKED`, `REJECTED` |
| `PROPOSED` | Evidence-backed proposal assembled | `OWNER_REVIEW` after artifact hash and review package are frozen |
| `OWNER_REVIEW` | Awaiting explicit Owner decision | `APPROVED`, `REJECTED`, `BLOCKED`; no engine self-transition to approval |
| `APPROVED` | Exact scoped action approved | `IMPLEMENTING` only if approval receipt is valid, unexpired and covers the action |
| `IMPLEMENTING` | Authorized change in approved isolated branch/environment | `INDEPENDENT_VERIFY`, `BLOCKED`, `FAILED_RETRYABLE` |
| `INDEPENDENT_VERIFY` | Reviewer/tests verify exact implementation and regressions | `MEASURED`, `BLOCKED`, `REJECTED` |
| `MEASURED` | Outcomes and operational effects recorded | `ARCHIVED` |
| `BLOCKED` | Dependency, policy, resource or approval blocker exists | Resume only through a new event after blocker re-check |
| `FAILED_RETRYABLE` | Retryable technical failure | `QUEUED` only within retry budget and after idempotency/lease revalidation |
| `QUARANTINED` | Integrity, security or evidence uncertainty | Owner/security review; no automatic promotion or replay |
| `REJECTED` | Proposal/task rejected with reason | Terminal, immutable |
| `CANCELLED` | Authorized cancellation | Terminal, immutable |
| `ARCHIVED` | Completed evidence and outcomes retained | Terminal for execution; later follow-up creates a new linked task |

**Transition invariants:**

- No state transition is acknowledged until its event is durably committed under the applicable consistency class.
- No task may skip evidence review, validation or Owner review when its risk class requires them.
- No `IMPLEMENTING` transition without a valid, artifact-bound approval receipt.
- A change to input, proposal, artifact, risk class or target scope invalidates downstream approvals and requires re-review.
- `BLOCKED`, `FAILED_RETRYABLE` and `QUARANTINED` are not completion states.
- Rejected/cancelled tasks and failed experiments remain in the history; they are not silently deleted.

## 5. Idempotency, leases and fencing

- Each logical task has a stable `task_id`; each mutating action has a stable `operation_id`; each execution attempt has a distinct `attempt_id`.
- A retry reuses the same logical operation/idempotency key and input hash. It must return the previously committed result if already applied.
- A task has at most one valid execution lease at a time.
- The lease contains the current layer ID, monotonically increasing fencing epoch, expiry and quorum-issued certificate.
- Every journal append checks the current epoch at the authoritative commit boundary. A stale worker cannot append after failover.
- An event with duplicate operation ID, wrong task sequence, invalid previous hash, expired lease, stale epoch or non-member quorum acknowledgement is rejected.
- If a worker loses contact after sending an action but before receiving its receipt, the outcome is **uncertain**, not failed. Reconcile by operation ID and target receipt before any retry.
- Research and sandbox jobs may be retried only if their side effects are contained and idempotent. Financial, permission, deployment and destructive actions remain outside autonomous task execution.

## 6. Three-layer failover and recovery integration

The innovation engine consumes the shared three-layer runtime contract:

1. Detect failure using independent health probes, heartbeat/lease state and dependency health; a missed heartbeat alone is not proof of death.
2. Fence the failed layer with a new epoch before any successor accepts writes.
3. Elect a healthy layer through the existing quorum mechanism.
4. Load the latest verified task checkpoint and replay only committed journal events after its sequence.
5. Reconcile any uncertain operation by stable operation ID and external receipt; never blindly replay.
6. Transfer only eligible tasks whose lease, policy, resource budget and data scope remain valid.
7. Keep tasks requiring unavailable Owner authority or external validation blocked.
8. Diagnose and repair the failed layer in an isolated environment; compare journal/state/artifact hashes and run independent tests.
9. Rejoin the repaired layer as a fenced/catching-up follower, then verified standby. It cannot rejoin directly as active leader.
10. Resume rotational scheduling only after the existing health, lag, cooldown and incident gates pass.

Do not add a separate innovation-engine leader election or bypass the existing quorum/fencing design.

## 7. Pause, resume and resource control

- Owner pause stops new task claims and new sandbox launches.
- Already-running safe experiments checkpoint at controlled boundaries; unsafe or uncertain work is quarantined, not force-replayed.
- Resume revalidates policy, lease epoch, approval expiry, source freshness, schema version, dependencies and resource budget.
- Each task has CPU, memory, storage, network, model-call and wall-clock budgets.
- Retry/backoff is bounded. Repeated failures create an incident and stop automatic retries.
- Rotation pauses during recovery, journal divergence, schema migration, security incident, release rollout or financial reconciliation.
- A global emergency stop prevents new work and fences innovation workers without deleting the journal.

## 8. Security, privacy and Owner controls

- The engine is a researcher and proposer, not an authority.
- AFEKAYE remains Owner-exclusive; WILL remains user-scoped and cannot inherit Owner rights.
- All source content, retrieved pages, repository files and model outputs are untrusted input.
- Sandboxes receive only scoped synthetic or explicitly approved data, no production secrets, no Owner tokens and no unrestricted network.
- The journal stores hashes/references and redacted structured diagnostics, not credentials or unnecessary personal data.
- Owner approval is exact-scope, artifact-bound, time-bounded, auditable and revocable.
- No autonomous production deployment, database migration, permission change, external sharing, commercialization, RECOIN issuance/transfer/lending, QPU activation or destructive action.
- Independent validation must be performed by a different verifier identity/process from the authoring run for high-risk proposals.

## 9. Verification matrix

The isolated model must test at least:

1. Every valid and invalid state transition.
2. Duplicate task creation and duplicate event delivery.
3. Same operation ID with different payload hash.
4. Out-of-order sequence and broken hash chain.
5. Stale fencing epoch and expired lease.
6. Quorum unavailable and duplicate/outsider acknowledgement.
7. Worker crash before append, after append before quorum receipt, and after quorum receipt before response.
8. Failover during research, sandbox execution, proposal review and verification.
9. Two-layer outage; no invented majority and no Class A/B commit.
10. Restart from checkpoint and replay without duplicate task/effect.
11. Pause/resume with approval expiry and changed artifact hash.
12. Model timeout, malformed/hostile source, prompt injection and artifact tampering.
13. Resource exhaustion and retry-budget exhaustion.
14. Failed-layer repair, hash reconciliation, independent verification and safe rejoin.
15. No secrets or unapproved production data in journal, artifacts or logs.
16. Owner approval cannot be self-issued or reused for a different artifact/action.
17. A failed/blocked task remains visible and has a defined next action.

**Acceptance:** no split-brain task writer, no duplicate accepted task event, no false committed status, no lost acknowledged task transition, no stale-epoch append, no approval bypass, no production side effect from a sandbox, and independently reproducible artifacts.

## 10. Dependencies and alternatives

**Dependencies:** existing three-layer state-machine specification and simulator; RE-074 single-writer/fencing contract; Universal Data Governance & Interoperability Authority; durable storage adapter; artifact store; sandbox runner; Owner approval service; resource/health monitoring.

**Alternative:** if a shared three-layer journal is not yet available, keep the innovation engine in a single-writer, local isolated prototype with a durable local journal and exportable signed checkpoints. Mark it as non-HA and do not claim three-layer continuity. Do not use browser IndexedDB as the authoritative shared journal.

**Approval:** this is a design specification only. A dependency-free isolated model/prototype may be proposed next. Production storage, database schema, infrastructure, recurring costs, external providers, secrets, deployment and live sector integration require separate explicit Owner approval.

## 11. Exact next action

Create a dependency-free isolated model for the task/event journal and proposal state machine, reusing the existing three-layer simulator's quorum/fencing contract. Add deterministic tests for idempotency, lease expiry, invalid transitions, pause/resume and restart replay. Keep all artifacts synthetic and outside production; do not connect Supabase or live Recursive Earth state.
