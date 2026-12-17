# LOCK-06 production supervisor-to-writer-gate contract

Date: 2026-12-17  
Status: **design proposal only — no production integration or deployment**  
Repository: `afekaye/Recursive-earth-`, PR #233  
Design checkpoint: `d52ac6789ffa3b58f96cfad991c4d82369f06d02`

## 1. Purpose and current evidence boundary

LOCK-06 concerns ambiguous native lock release, descriptor-close, holder-control-channel, or holder-exit outcomes. A caller must not infer that ownership ended merely because a release function returned, a pipe closed, a PID exited, or a close syscall reported an error.

The current PR qualifies test-only components:

- `tests/native/native_state_commit_lock.c` implements a Linux stable-inode `flock` lock and a two-slot fencing ledger.
- `tests/native/native_state_commit_lock_holder.c` holds that lock in a child process and validates it on control requests.
- `tests/native/native_state_lock_supervisor_test.c` models a process-group/subreaper supervisor and a closed writer gate.
- `tests/native/native_state_lock_systemd_test.c` and `tests/native/qualify_archive_service_systemd.sh` exercise a disposable real-systemd cgroup containment case.
- Exact-head CI at the design checkpoint passed native core (44 steps), systemd isolation (10 steps), and all four application workflow jobs.

These are not a production supervisor, production writer gate, production state-store adapter, or proof that every production write path is mediated. The current supervisor C test uses a local integer to model the gate; it does not call the application store. The systemd harness proves containment of its disposable test holder and its descendants, not the live Recursive Earth application.

This document defines a reviewable contract and qualification plan. It does not authorize implementation, production caller migration, service installation, deployment, merge, release, data migration, or destructive cleanup.

## 2. Non-negotiable invariants

1. **Fail closed on uncertainty.** Any validation, unlock, lock-fd close, directory-fd close, holder IPC, unexpected holder exit, supervisor API, or process-containment error transitions the affected writer authority to `OWNERSHIP_UNKNOWN`.
2. **Close admission before containment.** No new state mutation or commit may be admitted once ownership becomes unknown. Closing a route/UI flag alone is insufficient; the enforcement point must be below every state-writing caller.
3. **No successor during uncertainty.** No process may acquire a replacement lock, recreate the lock inode, or write canonical state while any prior holder or permitted descendant may still retain the lock open-file-description.
4. **Do not unlink the lock inode.** The persistent lock inode is a coordination object. Recovery must not remove/recreate it as a way to clear uncertainty.
5. **Contain the complete authority domain.** Every process that can inherit, duplicate, receive, or use the lock capability must be inside the enforceable supervisor boundary. A process-group check is not a production substitute for a service-manager/cgroup boundary.
6. **Prove termination, not just intent.** Sending SIGTERM/SIGKILL or receiving a successful stop request is not proof that all lock-capable processes are gone.
7. **Reconcile before reopening.** A successor must validate lock identity and fencing ledger, then reconcile the durable state generation and digest against the last committed receipt/journal before writes resume.
8. **Keep epochs distinct.** `fencingEpoch` orders lock-holder authority; `stateGeneration` identifies committed application state. Neither may be substituted for the other.
9. **No hidden bypass.** Direct `persistToDisk()`, background jobs, hydration, offline replay, audit writes, backup/restore, RECOIN and descendant mutations must not bypass the same commit-admission boundary.
10. **No production claims from test-only evidence.** A passing harness is evidence only for the exact fixture, platform, kernel, filesystem and configuration exercised.

## 3. Required authority topology

### 3.1 Preferred target: one supervised state-commit authority

The preferred architecture is a single supervised commit authority that owns the canonical state directory capability and native lock. Application request handlers, background workers, plugins and UI processes submit bounded domain commit requests; they do not open the canonical state files or receive the lock descriptor.

The authority must:
- run under a dedicated, non-login OS identity distinct from application/plugin identities;
- own the trusted state directory and lock inode;
- accept only bounded, versioned, authenticated/authorized domain operations (not arbitrary paths, file names, syscalls or executable commands);
- validate the native lock before and after the critical commit protocol;
- durably commit state, audit evidence and any outbox record under one transaction contract;
- expose readiness only after startup recovery and reconciliation succeed;
- be supervised as a systemd service with all authority-bearing descendants in its service cgroup;
- reject descriptor passing unless a separately reviewed protocol requires it; no lock descriptor may be sent to another cgroup or untrusted process.

This is an architectural target, not an existing implementation. It would require explicit review of all current store writers and a separately approved migration plan. Until that migration is complete, a broker must not be treated as the sole writer.

### 3.2 Transitional alternative: application-owned commit coordinator

A transitional design may retain the application as the state owner only if all state writes are serialized through one coordinator and all processes that can write or retain the lock are under one enforceable service boundary.

This alternative is not acceptable if:
- multiple Node processes can write independently without a shared coordinator;
- plugin or worker code can call persistence helpers directly;
- a broker owns the lock while application processes can still write state outside the broker;
- a process can pass the lock descriptor to a process outside the supervised cgroup;
- the writer gate is only an in-memory boolean in one process.

Before choosing this alternative, inventory and classify every state mutation and persistence callsite, including the known `persistToDisk()` callers, nested audit persistence, hydration, offline replay, backup/restore, startup migration and background synchronization. Prove complete mediation before enabling a gate.

## 4. Contract interfaces (language-neutral)

These names describe required semantics, not existing exported functions.

### 4.1 Writer admission

`CommitAdmission` is an unforgeable, short-lived capability issued only by the authoritative coordinator after it confirms:
- service readiness is `READY`;
- holder identity and lock inode are validated;
- current `fencingEpoch` is valid;
- current `stateGeneration` and digest are reconciled;
- no containment/recovery transition is pending.

A mutation must present the capability at the actual commit boundary. It must not be possible to obtain a capability from a client-provided epoch, a cached UI state, or a route-level authorization check alone.

The coordinator must reject new admissions synchronously after any ambiguous outcome. Already-admitted work must either reach a proven durable commit boundary or be classified as `INDETERMINATE`; it must never be silently retried as a fresh mutation.

### 4.2 Holder control protocol

The holder/supervisor channel must be framed, bounded and fail-closed. The minimum semantic messages are:

- `READY(holderInstance, fencingEpoch, stateGeneration, stateDigest)`
- `VALIDATE(requestId, expectedEpoch)`
- `VALID(requestId, fencingEpoch, stateGeneration, stateDigest)`
- `RELEASE_REQUEST(holderInstance)`
- `RELEASED(holderInstance, fencingEpoch, stateGeneration, stateDigest)`
- `OWNERSHIP_UNKNOWN(holderInstance, failureClass)`
- `RECONCILE_REQUEST(previousEpoch, lastKnownGeneration, lastKnownDigest)`
- `RECONCILED(newEpoch, stateGeneration, stateDigest, recoveryReceipt)`

Reject malformed, truncated, duplicate, out-of-order, oversized, stale-instance and unknown messages. EOF, timeout, partial frame, unexpected exit, invalid response, or request/response identity mismatch means `OWNERSHIP_UNKNOWN`. A control-channel close is not itself a release acknowledgement.

A `RELEASED` response is accepted only if it is emitted after the native release path completed without error and the supervisor independently confirms the holder and all permitted descendants are gone. The message alone is not sufficient.

### 4.3 Supervisor operations

The supervisor adapter must expose semantics equivalent to:

- `closeAdmission(reason)`: synchronously block new commits at the central enforcement point.
- `requestGracefulStop(unit, deadline)`: request orderly holder shutdown.
- `forceStopUnit(unit)`: request service-manager escalation after deadline.
- `awaitAuthorityDomainEmpty(unit, deadline)`: independently verify the service cgroup has no populated processes and that the unit is stopped; retain the exact cgroup identity captured while it was live.
- `reacquireAndValidate()`: allow one successor to acquire the same persistent lock inode and validate device/inode/owner/mode/link count/fencing ledger.
- `reconcileState(expectedGeneration, expectedDigest)`: recover and verify the canonical state and durable transaction/outbox evidence.
- `openAdmission(reconciliationReceipt)`: reopen only after every prior gate succeeds.

No function may report success merely because a signal was sent or a systemd command returned success.

## 5. State machine

The state machine is monotonic toward unavailability when evidence is incomplete:

| State | Meaning | Writer admission |
|---|---|---|
| `STARTING` | Unit starting; no verified holder | Closed |
| `RECOVERING` | Lock acquired; ledger and state reconciliation in progress | Closed |
| `READY` | Holder, epoch, state generation/digest and commit path verified | Open |
| `DRAINING` | No new work; admitted work is being resolved | Closed |
| `OWNERSHIP_UNKNOWN` | Release/IPC/identity/close/exit result ambiguous | Closed |
| `CONTAINING` | Supervisor terminating the complete authority domain | Closed |
| `VERIFYING_EMPTY` | Waiting for and proving cgroup/process-domain emptiness | Closed |
| `REACQUIRING` | New holder acquiring same persistent inode and new fencing epoch | Closed |
| `RECONCILING` | Comparing durable generation, digest, journal, audit and outbox | Closed |
| `UNAVAILABLE` | Any proof, timeout, identity or reconciliation requirement failed | Closed |

Only the ordered path `STARTING → RECOVERING → READY` or `READY → DRAINING → OWNERSHIP_UNKNOWN → CONTAINING → VERIFYING_EMPTY → REACQUIRING → RECONCILING → READY` may open admission. Any unexpected transition enters `UNAVAILABLE`. An operator-visible reason and durable diagnostic record are required; the diagnostic record must not itself be mistaken for proof of commit.

### 5.1 Ambiguous commit result

Every admitted operation must resolve to exactly one of:
- `COMMITTED`: durable state, audit and required outbox evidence verified at the declared generation/digest;
- `NOT_COMMITTED`: proof that no durable commit occurred and the prior generation/digest remains authoritative;
- `INDETERMINATE`: neither outcome can be proven.

`INDETERMINATE` closes writer admission, initiates containment/reconciliation, and forbids automatic business-level retry until idempotency and authoritative receipt reconciliation prove whether the operation committed. This is especially important for RECOIN transfers/rewards, descendant creation/evolution, offline transaction replay, and Owner actions.

## 6. systemd/cgroup requirements

For a Linux deployment candidate:
- use a dedicated service unit and identity; do not run plugins or user code in the authority process;
- use `KillMode=control-group`; reject `KillMode=process` and process-group-only supervision;
- do not permit a lock-capable process to migrate out of the unit cgroup or receive the lock descriptor through IPC;
- use a bounded graceful-stop interval followed by service-manager SIGKILL escalation;
- capture the unit's cgroup path while it is live; require it to be a valid absolute cgroup path with no traversal components;
- after stop, require `cgroup.events` to report `populated 0` where available and require the captured unit cgroup to be empty/removed according to the supported systemd/cgroup version;
- verify unit state and cgroup evidence independently before successor acquisition;
- if cgroupfs is unavailable, the unit cannot be stopped, the path changes unexpectedly, a process remains, or the deadline expires, remain `UNAVAILABLE`;
- control automatic restart so a replacement holder cannot start before reconciliation. A systemd `Restart=` policy must not bypass the state machine; restart must be gated by a supervisor-controlled recovery prerequisite.

A cgroup proves containment only for processes that remain in it. The design must prohibit or detect descriptor transfer to an out-of-cgroup process. A successful cgroup teardown test does not prove this property without the IPC/descriptor-transfer boundary.

The current disposable test checks live cgroup existence, exact cgroup disappearance and successor lock acquisition ordering. That is a useful test oracle, but production qualification must also inspect cgroup population, process identity, service configuration, descriptor-transfer restrictions and restart gating on each supported target environment.

## 7. Reconciliation before writer admission

After containment and before reopening:
1. Confirm no old holder or permitted descendant remains.
2. Open the trusted state root through the approved descriptor-based path; do not reconstruct authority from an untrusted pathname.
3. Acquire the persistent lock inode; reject inode replacement, owner/mode/link-count changes, invalid ledger slots or generation rollback.
4. Verify and record the new `fencingEpoch`; keep it separate from state generation.
5. Read the last committed transaction receipt and authoritative state generation/digest.
6. Reconcile primary state, last-good state, backup manifest and journal evidence without overwriting an unresolved candidate.
7. Resolve any in-flight transaction to COMMITTED, NOT_COMMITTED or INDETERMINATE using durable evidence; do not infer from process exit.
8. Reconcile audit and outbox records with the committed state. Remote sync is downstream of the local durable commit and must not be used to decide whether the local transaction committed.
9. Persist a reconciliation receipt bound to the new epoch, state generation, state digest and recovery decision.
10. Revalidate lock identity and state digest immediately before reopening writer admission.

Any mismatch, corrupt/torn journal, missing mandatory backup, digest disagreement, unknown transaction outcome, or audit/outbox inconsistency blocks admission and requires Owner-visible recovery.

## 8. Required test and independent qualification matrix

### A. Gate completeness and bypass
- Enumerate every mutation/persistence callsite and prove each reaches the central gate.
- Attempt writes through HTTP routes, background jobs, startup hydration, offline replay, audit, backup/restore, RECOIN, descendants, and internal direct-store calls while the gate is closed.
- Verify no file, generation, digest, audit receipt, ledger or outbox mutation occurs.
- Verify multi-process and concurrent callers share the same authority boundary.

### B. Control-channel faults
Inject EOF before/after each command, partial frames, malformed frames, duplicate IDs, stale holder instance, timeout, response loss, pipe write failure, read failure and supervisor restart. Every ambiguous result must close admission and prevent successor acquisition until containment and reconciliation.

### C. Lock and descriptor faults
Inject identity mismatch, inode substitution, `flock(LOCK_UN)` failure, lock-fd close error, directory-fd close error, validation failure, ledger read/write/fsync failure, and process exit at every release phase. Include descriptors duplicated with `dup`, inherited through fork, and any permitted descriptor transfer. No successor while a lock-capable descriptor remains.

### D. Process containment
- Holder, child, grandchild, double-forked descendant and a SIGTERM-ignoring descendant.
- Descendant attempts `setsid`, process-group change, daemonization and out-of-cgroup descriptor transfer; the production boundary must reject or contain each permitted case.
- Verify graceful stop, timeout, SIGKILL escalation, `cgroup.events populated 0`, exact cgroup teardown, unit state and absence of old PIDs.
- Verify a process outside the cgroup cannot retain or use the lock capability.
- Test service-manager unavailability and cgroupfs read failures; remain unavailable.

### E. Restart and commit outcomes
Crash before mutation, during staged write, after primary replacement, after audit write, after outbox write, after durable commit decision, after commit but before response, during release and during supervisor restart. For each case verify generation/digest, audit receipt, outbox identity and idempotent retry outcome across a fresh process.

### F. Restart policy and race
Race systemd automatic restart against cgroup teardown, reconciliation and a second supervisor. Prove there is at most one successor and no writer admission before a matching reconciliation receipt. Test stale readiness messages from an earlier holder instance.

### G. Platform and storage matrix
Qualify only explicitly supported Linux kernel, systemd, cgroup v2, Node ABI and filesystem combinations. Include the target production filesystem and mount options. Process-kill and CI fsync fault injection are not power-loss proof; separately test VM/power interruption and storage-controller behavior before making durability claims.

### H. Independent review
A reviewer independent of implementation must inspect the process tree, descriptor inheritance/transfer, cgroup boundary, service unit, IPC authorization, state-store callsite coverage, transaction result semantics, recovery journal, restart policy, and Owner recovery UX. Findings must be closed or recorded with a safe blocker and acceptance test.

## 9. Implementation gates and stop conditions

1. **G0 — inventory only:** map every canonical state write, lock holder, process, worker and descriptor path. No code change.
2. **G1 — contract review:** Owner and independent security review approve one authority topology, threat model, supported platform boundary and failure semantics.
3. **G2 — isolated adapter prototype:** implement only behind a test-only feature boundary; no production state paths or real user data.
4. **G3 — fault qualification:** complete sections 8A–8F with repeatable evidence and exact-head CI.
5. **G4 — target-like environment:** qualify systemd/cgroup, filesystem and restart behavior in a disposable VM matching supported deployment.
6. **G5 — migration proposal:** present the complete caller inventory, rollback plan, data/backup implications, Owner authorization points and acceptance evidence. No migration occurs in this PR without explicit approval.
7. **G6 — production integration:** separate Owner-authorized change and release decision only after all prior gates pass.

Stop and remain fail-closed if any state writer bypasses the coordinator, any lock-capable descriptor can escape containment, a cgroup cannot be proven empty, a commit outcome is indeterminate, a recovery receipt cannot be persisted, or a supported platform lacks the required primitives.

## 10. Current disposition

- LOCK-06: **OPEN**.
- Test-only process-group supervisor model: qualified in CI, but its writer gate is simulated.
- Disposable real-systemd cgroup teardown: qualified in CI at the recorded exact head.
- Production supervisor-to-writer-gate binding: **not implemented**.
- Complete mediation of Recursive Earth store writers: **not proven**.
- Production service installation/deployment: **not authorized and not performed**.
- Production data, database, permissions, deployment, RECOIN transactions and release: unchanged.

The next safe engineering step is G0: a read-only, line-referenced inventory of all production state-write paths and every process that can invoke them. Only after that inventory can the architecture be selected without leaving an unguarded writer.
