# Recursive Earth — Three-Layer Failover Simulator Validation Audit

**Cycle:** 105  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Working branch:** docs/recursive-earth-500-cycle-ledger-2026-12-06  
**Status:** Read-only design/simulator review. No production failover, infrastructure, data, database, secrets or deployment changes.

## 1. Evidence inspected

- `docs/THREE_LAYER_CONSISTENCY_STATE_MACHINE_RTO_RPO.md`, blob `fdfdb8f6092e12911605b0fd3706b3217412ba18`: specifies independent failure domains, quorum, fencing epochs, workload consistency classes, durable journal/checkpoints, pending outbox, state machine, recovery, rejoin and fault-injection requirements. RTO/RPO figures are explicitly candidate targets, not approved guarantees.
- `docs/THREE_LAYER_RESILIENCE_UNIVERSAL_RUNTIME_STANDBY_SPEC.md`, blob `b62bf4d9f23b22ec932cbd21352a7914b53a7ec8`: architecture-only design; existing application remains a single Express process and singleton local state store.
- `docs/prototypes/three_layer_failover_simulator.py`, blob `cd06a8cc5f6aba38db21b91a5ad46d7842b77aa6`: deterministic in-memory simulator with 11 unittest methods. The file explicitly says it is not production consensus or a distributed database.
- `.github/workflows/ci.yml`, blob `4dbac2b40e01ab6639ba6c7f0529cc894531a61c`, and `.github/workflows/recursive-earth-verify.yml`, blob `5026d7d86d7627207921060e0cdc8c2b5625595f`: existing workflows run Bun install/test/typecheck/build. Neither runs the Python simulator.
- No simulator test execution was available in this cycle. No CI run or passing test result is claimed.

## 2. RE-148 — Shared global leader state masks independent split-brain behaviour

### Root cause and evidence

The simulator stores one cluster-wide `self.leader` and `self.epoch`. `commit_as` rejects any actor whose name differs from the single global leader. During a partition, `elect('L2')` changes this shared pointer, but the isolated L1 node is not independently fenced and its state can remain `ACTIVE_LEADER`. The existing minority-leader test passes because the global pointer rejects L1, not because a distributed fencing proof is independently enforced at L1.

### Impact

The test can pass while the model still represents the minority node as active. It cannot model two isolated processes that each believe they hold leadership, stale lease renewal, delayed fencing messages or a partitioned old leader attempting a write.

### Solution

Give each node its own observed leadership epoch, lease/term, local leader belief and fencing state. Model a quorum-issued lease/fencing certificate bound to cluster configuration and expiry. A node must reject writes unless it can prove its own current lease and a quorum-backed commit receipt; a new leader must not assume that changing one global Python variable fences an isolated process.

### Alternative

Model an independent fencing service/lease authority and require every write to carry a monotonically increasing fencing token validated at the durable storage boundary. Explicitly model the fencing service as a separate failure domain.

### Dependencies and security/data implications

Requires a precise failure model, node-local state, quorum membership, lease expiry/clock assumptions and a storage-side fencing contract. Do not translate simulator success into production guarantees.

### Verification

Run 1-vs-2, 2-vs-1, delayed-message and network-heal scenarios with independent node views. Assert that the minority node can still believe it is leader but cannot commit after its lease/epoch is fenced; assert exactly one current writer and no conflicting committed payloads. Test lease expiry, clock skew and delayed stale writes.

**Approval:** architecture direction is approved; production consensus/fencing implementation requires separate Owner approval.  
**Exact next action:** redesign simulator leadership as node-local state and add a partition test that checks node states and write rejection independently.

## 3. RE-149 — Quorum certificate model does not bind votes to exact cluster membership or authenticated acknowledgements

### Root cause and evidence

`commit_as` sets `voters` to every configured node even when only a two-node connected component participates. `_has_quorum_certificate` checks that there are three unique voter strings, at least two unique acknowledgements, and that acknowledgements are a subset of the listed voter strings. It does not compare the voter set to the configured membership, bind the certificate to a membership/configuration epoch, or validate per-node acknowledgement proofs. The source comment correctly says this is model-level validation, not cryptographic authentication.

### Impact

The simulator cannot demonstrate that acknowledgements came from the actual configured quorum or that membership changes, forged records and stale certificates are rejected. This is a model-validation limitation, not a claim that production cryptographic consensus exists.

### Solution

Represent the exact configured voter set and configuration epoch. A commit certificate must bind operation ID, payload hash, term/fencing epoch, configuration epoch, commit index and a distinct acknowledgement from each required voter. The simulator can use deterministic test signatures/MACs to test membership and certificate binding, while clearly leaving real cryptographic verification to a production consensus implementation.

### Alternative

Use a well-reviewed consensus library in a later isolated integration prototype; keep this simulator as a state-machine model and do not invent a custom production consensus protocol.

### Dependencies and security/data implications

Membership lifecycle, node identity, key rotation, quorum rules and deterministic test identities. No signing keys or live credentials should enter the simulator.

### Verification

Test missing, duplicate, outsider, stale-epoch and wrong-configuration acknowledgements; modified operation ID/payload hash; membership change; and replay of a prior-term certificate. Every invalid certificate must be rejected.

**Approval:** simulator-only changes may be proposed additively; production cryptographic/consensus choices require Owner approval.  
**Exact next action:** define a versioned cluster membership/configuration object and certificate schema for the simulator.

## 4. RE-150 — Crash tests do not test durable storage or restart recovery

### Root cause and evidence

Each node stores its log in an in-memory Python dictionary. `crash()` only changes `online` and `state`; it does not stop/recreate a process, close/reopen a journal, simulate filesystem loss or reload state. The test named `test_quorum_commit_survives_leader_crash` therefore demonstrates survival of an in-memory record on the same Python object, not durable commit survival across process restart.

### Impact

The simulator cannot validate the design's RPO=0 target for acknowledged authoritative commits, write/fsync ordering, crash after quorum acknowledgement before response, partial replica persistence or disk corruption.

### Solution

Add a deterministic per-node durable-journal adapter with explicit append, flush/fsync, read-back, restart/reload and corruption operations. Separate volatile memory from durable storage. A commit receipt must be returned only after the required replicas have durably acknowledged the same operation and payload hash.

### Alternative

Use a small append-only test journal with checksummed records and restart reconstruction; keep storage failures injectable behind an interface.

### Dependencies and security/data implications

A test-only storage adapter, deterministic crash hooks and explicit commit-acknowledgement semantics. Do not connect to production storage or real Recursive Earth state.

### Verification

Inject crashes before append, during partial write, after local fsync, after one replica fsync, after quorum fsync and after quorum acknowledgement but before client response. Restart nodes from disk images; verify only quorum-durable operations recover as committed, retries are idempotent and no false success is emitted. Add disk-full, read-only, fsync error and corruption cases.

**Approval:** isolated simulator/test harness changes may be proposed; production storage changes require separate Owner approval.  
**Exact next action:** separate volatile node memory from per-node durable journal state and add restart reconstruction tests.

## 5. RE-151 — Rejoin heals the network automatically and overwrites local pending work

### Root cause and evidence

`rejoin(name)` calls `heal_network()` before recovery, marks the node online, and replaces its entire local `node.log` with certified records copied from the current leader. This discards any uncommitted/pending local records. The model has no durable outbox, conflict archive, checkpoint hash, schema version or independent verification gate.

### Impact

A rejoining node can lose pending work without preserving it for reconciliation. Network healing is assumed rather than tested. Divergent or corrupted local state is silently replaced by the leader's view, so the simulator cannot demonstrate safe recovery or preserve ambiguous outcomes.

### Solution

Keep connectivity topology under test control; rejoin must not heal the network. Quarantine the node, capture and preserve its local journal/outbox, verify node identity and software/schema version, compare checkpoint and journal hashes, fetch missing certified events, and reconcile pending operations by stable operation ID and payload hash. Conflicts and uncertain outcomes must be preserved for review, never silently discarded. Rejoin through CATCHING_UP → VERIFYING → READY_STANDBY; do not promote directly.

### Alternative

Rebuild a fresh node from a verified snapshot plus quorum journal, but preserve the old node's disk image and pending outbox as immutable recovery evidence until Owner-approved disposition.

### Dependencies and security/data implications

Durable outbox, versioned checkpoint manifest, journal sequence/hash chain, conflict store, schema compatibility rules and quarantine policy. No backup/journal deletion during recovery.

### Verification

Rejoin during an active partition, with pending local operations, duplicate/reordered events, a stale checkpoint, corrupted hash, schema mismatch and no healthy source. Assert network topology is unchanged; pending work remains available; no conflicting operation is silently overwritten; only verified committed entries are applied; the node returns as standby only after independent checks.

**Approval:** design-only simulator changes may be proposed; production data recovery changes require Owner approval.  
**Exact next action:** add a preserved pending-outbox and checkpoint-validation model before implementing rejoin logic.

## 6. RE-152 — Rotation and recovery lifecycle are materially under-modeled

### Root cause and evidence

`rotate(candidate)` checks only that a quorum-sized component exists and the candidate is connected and not already the global leader. It does not require candidate state READY_STANDBY, healthy replication lag, compatible software/schema, cooldown completion or absence of an active incident. The simulator has no repair sandbox, signed candidate, independent verification, canary or recovery incident state. The architecture specification requires these controls.

### Impact

The current tests cannot establish safe health-aware rotation or a complete repair/rejoin lifecycle. RTO/RPO values are not measured by this simulator.

### Solution

Add explicit health/lag/version/incident/rotation-cooldown attributes and guarded transitions. Model QUARANTINED, DIAGNOSING, REPAIR_SANDBOX, CANDIDATE, VERIFYING, REJOINING and READY_STANDBY states. Require independent verification and a stable soak period before a repaired node becomes rotation-eligible.

### Alternative

Split the simulator into a consensus/fencing model and a separate repair/rotation state-machine model, joined by versioned events and shared invariants.

### Dependencies/security/data implications

State-machine transition table, health thresholds, version policy, test artifact signatures and recovery evidence retention. All RTO/RPO values remain candidate targets until measured.

### Verification

Attempt rotation to offline, degraded, stale, quarantined, schema-incompatible and cooldown nodes; all must be rejected. Inject repair-signature failure, regression failure and state-hash mismatch; no node may rejoin. Measure detection/election/replay/rejoin timings only after the model has a realistic clock and event schedule.

**Approval:** architecture direction approved; production role scheduler, deployment and infrastructure require separate approval.  
**Exact next action:** add a formal transition guard table and negative rotation/recovery tests.

## 7. RE-153 — Simulator regression suite is not part of existing CI

### Root cause and evidence

The simulator contains unittest methods, but both inspected GitHub Actions workflows run Bun install/test/typecheck/build only. `package.json` has no Python test command and the workflow does not install or invoke Python for this prototype. This cycle did not execute the Python tests.

### Impact

A change can break the design simulator without the repository's existing CI detecting it. The presence of tests in a file is not evidence that they are routinely executed.

### Solution

Add a separate, pinned Python CI job that runs `python -m unittest` on the simulator with no production credentials or external services. Keep it isolated from the application runtime. Record interpreter version and exact test count. Require it on pull requests that touch the simulator or its design specification.

### Alternative

Keep a manually invoked isolated test command with a signed result artifact, but this provides weaker regression protection and must not be described as automatic CI.

### Dependencies/security/data implications

Supported Python version, CI job permissions limited to read-only contents, deterministic tests and no secret access. Do not add production credentials or external network dependencies.

### Verification

Open a documentation/prototype-only pull request and confirm the Python job runs; deliberately introduce a failing assertion in a temporary test branch to verify CI fails; restore the correct assertion and confirm green. Preserve the existing Bun tests and workflows.

**Approval:** CI-only test workflow changes require review; no workflow changed in this cycle.  
**Exact next action:** propose a minimal read-only Python CI job and run it on a review branch after approval.

## 8. Cycle acceptance and preservation

Read-only design and source review. No production code, database, storage, secrets, permissions, infrastructure, deployment, live data, backups, canonical roots or protected descendants changed. No simulator tests or CI jobs were run; no test success is claimed.

RE-148–RE-153 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. The simulator remains a useful early deterministic prototype, but its current tests do not establish production failover, durable quorum or independent recovery.

**Next cycle:** Cycle 106 — inspect offline mutation queue semantics and the existing browser persistence tests against the three-layer outbox/replay requirements; identify lost-work, duplicate-replay and conflict-resolution gaps. No live user data or production sync changes.
