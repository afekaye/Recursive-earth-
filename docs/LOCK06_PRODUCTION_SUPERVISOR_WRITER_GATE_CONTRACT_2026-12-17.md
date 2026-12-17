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


## Appendix A — G0 read-only writer-path inventory (initial pass)

Inspection ref: PR branch head `5b47dd6d85e35422013b79476af88a2cda737708`, 2026-12-17. This is a source-level inventory pass, not a complete process/descriptor inventory or proof of complete mediation.

### A.1 Canonical store persistence

File: `server/store.ts`  
Blob: `ededb958088820f6deb29f840bba774e6b6aa446`  
Length: 10,243 lines.

A literal source scan found:
- 70 call expressions to `persistToDisk(`, plus one private implementation at line 2641.
- The calls span startup migration/recovery, Owner/session/governance, descendants, channels/probes, preferences, hydration, audit/security, RECOIN, game/social/OS profiles, creation lifecycle, UCRE, negative challenge, value assets, Atomic Earth and encrypted backup restore.
- The 70 call locations in this exact blob are: 2502, 2571, 2624, 2633, 2832, 3031, 3119, 3241, 3294, 3358, 3398, 3754, 3825, 3970, 3988, 4007, 4248, 4777, 4854, 4975, 4998, 5020, 5040, 5060, 5085, 5134, 5156, 5224, 5357, 5381, 5422, 5611, 5766, 5799, 5892, 5951, 5984, 6097, 6241, 6370, 6428, 6746, 6914, 7079, 7176, 7223, 7323, 7397, 7433, 7506, 7540, 7613, 7664, 7691, 7773, 7846, 7875, 8232, 8545, 8714, 8826, 9084, 9130, 9219, 9396, 9491, 9552, 9595, 9630, 10102.
- The current implementation returns a boolean. Most call sites branch on false; the audit path at 5381 tracks the result through `lastRecordAuditPersisted`, and offline reconciliation at 8545 explicitly rolls back in-memory state when false. This is better than the earlier inspected main snapshot, but a boolean does not distinguish NOT_COMMITTED from INDETERMINATE after a failed rollback.
- `persistToDisk` snapshots existing primary and last-good bytes, atomically replaces primary and last-good, and attempts exact-byte rollback if a write fails. If rollback itself fails, it sets `persistenceBlockedOnCorruption`. This is useful local fail-closed behavior, but the source does not yet establish a supervised process boundary or a durable cross-process writer-admission gate.
- The method performs pathname-based `lstatSync/readFileSync/atomicWriteFile/unlinkSync/openSync/fsyncSync/closeSync` operations. It is not using the PR's native descriptor lock capability.
- Additional direct filesystem mutation paths in this file include startup shadow-last-good creation (2509), rollback restoration/removal (2668–2680), encrypted restore promotion and rollback (10136–10197), staged-import cleanup (9767, 9780, 9948, 10231). These require separate classification: some are canonical state writes, some are recovery writes, and some are temporary cleanup.

### A.2 Backup, quarantine and backup-index authority

File: `server/backupManager.ts`  
Blob: `b420d720f13b20aa68db49a12640de5738d00770`  
Length: 1,850 lines.

A literal source scan found direct filesystem mutation helpers and call paths for:
- `atomicWriteFile` (line 50), including parent directory creation, temporary-file creation, rename publication, directory fsync and temporary cleanup;
- corrupt-primary quarantine (224–255), including rename, replacement write and source unlink;
- backup pruning (290 onward), including archive/manifest removal;
- backup bundle creation and manifest publication (318–390);
- restore/verification metadata updates (593, 703);
- encrypted/staged import and cleanup (1301–1383);
- audit archive chunk/index publication (1579–1667);
- displaced archive/manifest publication (1787–1840).

These operations are outside the `RecursiveEarthStore.persistToDisk()` method. They are invoked by store workflows, but their file mutations are not all routed through the same persistence primitive. The production supervisor design must classify backup data separately from canonical primary state while still coordinating backup/restore operations with the state writer and preventing concurrent restore/prune/quarantine races.

### A.3 Server routes and receipt archive modules

- `server.ts` (blob `83908316007741c4a65bb362af9b3b69ad784efd`, 3,319 lines) had no matches for the initial direct Node filesystem mutation scan. It invokes store operations, including `store.confirmEncryptedBackupRestore()` at line 1887. This scan does not prove that every route is mediated; route-to-store call mapping remains required.
- `server/receiptArchive/nativeReceiptArchive.cjs` (blob `1002a749ad67fa02ebc0d6733f40ca6270cfe3c7`) exposes a capability-based archive engine; the inspected module does not directly call ordinary path-based write APIs in the initial scan.
- `server/receiptArchive/nativeReceiptOutboxDrainer.ts` (blob `c87de91ac8c7abfdfe20a5f37c77dd9683adfd22`) and `receiptOutbox.ts` (blob `a4caa0151291951ccb7842ac6f91add01415df9c`) use injected persistence ports/contracts. They do not themselves implement the production store CAS/acknowledgement commit.
- `server/supabaseSync.ts` (blob `1bf604911f37536ef8a26e29f62cb3457dc7edce`) and other inspected server modules had no matches in the same narrow direct-filesystem scan. Remote sync is not a substitute for local writer admission or local commit proof.

### A.4 Initial G0 conclusion

The current code has at least two distinct filesystem mutation surfaces that must be included in the authority map:
1. canonical store persistence/recovery in `server/store.ts`;
2. backup/quarantine/manifest/audit-archive writes in `server/backupManager.ts`.

The receipt archive is a separate capability-based subsystem with an injected outbox persistence contract, but its runtime lifecycle and production caller wiring remain deliberately incomplete.

**No complete mediation claim is made.** The next G0 tasks are:
- enumerate every runtime entry point, worker, child process and scheduled/background task that can instantiate or call the store;
- map all route and internal callers to the 70 persistence callsites and backup-manager mutation functions;
- classify each file mutation as canonical state, recovery, backup, audit archive, outbox, or temporary cleanup;
- prove whether multiple server processes can target the same data directory;
- identify all descriptor inheritance and descriptor-transfer paths;
- inspect startup/shutdown/restart policy and determine whether a successor can start before recovery;
- design a single shared admission point or a separately approved migration to one supervised commit authority.

Until those steps are complete, the production writer-gate contract remains a design target and LOCK-06 remains OPEN.


### A.5 Runtime entry point and process lifecycle (initial repository inspection)

Files:
- `package.json`, blob `1817b08a0530d7ec08382b9e73892298bba8563c`
- `server.ts`, blob `83908316007741c4a65bb362af9b3b69ad784efd`
- `server/store.ts`, blob `ededb958088820f6deb29f840bba774e6b6aa446`

Observed repository configuration:
- `npm run start` and `npm run dev` both execute `tsx server.ts`; no cluster, worker-thread, child-process or scheduled-worker command is defined in the package scripts.
- `server.ts` has one `app.listen(PORT, '0.0.0.0')` call at line 3313 and ends by invoking `startServer()`. The inspected server file has no SIGTERM/SIGINT/uncaught-exception/unhandled-rejection shutdown handler or explicit listener close/drain protocol.
- `server/store.ts` exports a module-level singleton at line 10240. Its constructor at 1860–1875 resolves the canonical state/backup paths, immediately calls `loadFromDisk()`, rebuilds descendant seals, and calls `cleanupAbandonedStagingDirs(..., maxAgeMs: 0)`.
- The constructor therefore performs startup state/recovery/temporary-cleanup work during module initialization, before the HTTP listener is opened. Audit retention can also call `archiveOverflowAuditEntries()` through `enforceAuditRetentionWithArchival()`.
- The repository tree at this head contains example systemd units for the experimental archive broker, but no application server systemd unit, Docker/Compose deployment definition, PM2 ecosystem file, Procfile or equivalent application process-manager contract was found in the inspected tree.
- No child-process, cluster, worker-thread or timer-driven persistence API was found by the initial narrow scan of `server.ts` and `server/store.ts`. This does not exclude external process managers, multiple independently started server instances, host-level schedulers, or provider-side deployment behavior.

### A.6 Additional G0 blockers

1. The actual application service manager, restart policy, cgroup path and stop semantics are not defined by the repository files inspected. Production supervisor integration cannot be designed against an assumed host.
2. A module-level store singleton is per Node process, not a cross-process lock or coordinator. The repository's `start` script does not prevent a second server process from being started against the same state directory.
3. The store constructor performs load/recovery and staging cleanup before the HTTP server starts. Any future central supervisor must own or gate this startup path, not merely gate HTTP handlers after listen.
4. Audit retention can publish audit-archive chunks/indexes during an ordinary store operation. That path must be serialized with canonical state commits and must have its own failure/rollback semantics.
5. Backup, quarantine, restore, audit archive and staging cleanup need a shared operation classification and lock policy. A state-write gate that protects only `persistToDisk()` would be incomplete.

The G0 inventory is therefore **partial and source-scoped**. It has not yet established the actual deployment process tree, whether multiple instances share the same files, the complete call graph for every mutation, or every possible descriptor inheritance/transfer path.


### A.7 HTTP route-to-store call graph (first pass)

File: `server.ts`, blob `83908316007741c4a65bb362af9b3b69ad784efd`.

A literal scan found 219 `store.<method>(...)` call expressions across 116 distinct method names. This includes read-only getters, authorization checks and mutation methods; the count is not a count of writes. The mutating/transaction-sensitive call paths include Owner claim/session operations, governance and policy updates, sectors, descendants and version evolution, channel registration/status/probes, security incident/audit recording, Supabase hydration/conflict resolution, backup and restore, RECOIN policy/award/login/transfer, game/social/OS profiles, creation registry, UCRE, negative challenges, value assets and Atomic Earth lifecycle operations.

Notable orchestration paths:
- Startup calls `store.hydrateAndSyncSupabase()` before `app.listen()` when Supabase is configured (server.ts:3299).
- Offline mutation replay enters through `store.reconcileOfflineMutations()` (server.ts:1567).
- Encrypted backup restore enters through `store.confirmEncryptedBackupRestore()` (server.ts:1887).
- Multiple routes call `recordAuditDurably()` or `recordSecurityIncident()` in addition to their primary mutation. These audit calls must be checked for same-transaction semantics rather than counted as harmless diagnostics.
- Several endpoints call `awardLoginCoin()` after authentication/claim operations (server.ts:540, 564, 619), which requires review for one-transaction auth/session/reward semantics.

This first pass does not yet classify each of the 219 calls as read, write, or mixed; does not prove every indirect store call; and does not trace each mutation to its exact `persistToDisk()` callsite. That route/method/commit mapping remains a G0 deliverable. A route-level middleware gate alone would be insufficient because internal methods, constructor work and nested audit/backup paths can mutate state.


### A.8 Classification of the direct store persistence callsites

Exact source: `server/store.ts`, blob `ededb958088820f6deb29f840bba774e6b6aa446`, 10,243 lines.

The 70 direct `persistToDisk()` call expressions resolve to 60 enclosing methods. Classification by the method's behavior at the callsite:

**53 domain mutation methods (direct durable state writers):**

- Identity, governance and core: `claimOwnerPassword`, `revokeSession`, `createLoveUser`, `updateUserGovernance`, `updatePolicies`, `createSector`, `updateSector`.
- Descendants and technical records: `createDescendant`, `evolveDescendantVersion`, `addReverseEngineeringCase`, `addQuantumExperiment`, `addAfekayeSession`, `updateDescendantPolicy`.
- Connectivity and desktop: `registerConnectionChannel`, `updateConnectionChannelStatus`, `updateDesktopPreferences`.
- Sync, security and IP: `resolveHydrationConflict`, `updateAntiRePolicy`, `clearActorIsolation`, `recordSecurityIncident`, `grantIpException`, `revokeIpException`.
- Ecosystem and checkpoints: `updateEcosystemConfig`, `runNegativeSandboxSimulation`, `createBalanceComparison`, `createEcosystemCheckpoint`, `restoreEcosystemCheckpoint`.
- RECOIN and WILL: `updateRecoinPolicy`, `awardVerifiedRecoin`, `awardLoginCoin`, `addWillSession`.
- Game, OS and social: `createGameModule`, `recordGamePlay`, `updateGameModuleGovernance`, `registerOsProfile`, `updateOsProfileStatus`, `createSocialCommunity`, `postSocialMessage`, `moderateSocialMessage`.
- Launch, sponsorship and creation: `declareLaunchStatus`, `createSponsorshipRequest`, `updateSponsorshipStatus`, `updateCreationLifecycle`.
- UCRE, negative challenge, value and Atomic Earth: `createUcreRecord`, `executeNegativeChallenge`, `submitLoveContribution`, `registerValueAsset`, `transferRecoin`, `createAtomicProject`, `advanceAtomicLifecycle`, `recordReinvestment`.
- Owner credentials: `registerOwnerPasskeyMeta`, `removeOwnerPasskeyMeta`.

**1 audit writer:** `recordAudit`. It appends the event, applies retention/archival, persists the full state, and only starts remote audit sync when local persistence reports success. `recordAuditDurably` is a wrapper that calls this writer and rolls back its in-memory audit entry on a reported persistence failure; it is a transitive writer even though it has no direct `persistToDisk()` call expression of its own.

**6 mixed lifecycle / orchestration methods:**
- `loadFromDisk`: startup migration, quarantine/recovery and initial-state persistence; also calls backup-manager filesystem mutations.
- `invokeGovernedChannelProbe`: mostly policy evaluation, but writes durable denial diagnostics, rate/quota outcomes, usage counters and audit events.
- `commitHydratedState`: replaces in-memory candidate state and seals, then persists or restores the prior state.
- `getActiveActorIsolation`: read-like API that deactivates an expired isolation and persists it; on failure it restores the active isolation.
- `reconcileOfflineMutations`: replays descendant mutations, writes processed transaction IDs/receipts/outbox and audit; nested methods and audit paths must be treated as one transaction boundary.
- `confirmEncryptedBackupRestore`: staged restore, audit-retention archival, primary commit, independent verification, .last-good promotion and rollback.

The direct callsite distribution is therefore **53 domain writers + 1 audit writer + 6 mixed lifecycle/orchestration methods = 60 enclosing methods**. The 70 call expressions include eight separate persistence branches inside `invokeGovernedChannelProbe` and four startup/recovery branches inside `loadFromDisk`.

### A.9 Read-shaped methods and helpers that mutate in-memory state

A second literal scan found 94 assignment-like expressions to `this.state` or its direct fields across 53 method/constructor contexts. This scan detects assignment operators and direct state replacement; it does not count every array/map mutator such as `push`, `splice`, `Map.set`, or mutations through object references.

Important read-shaped methods with lazy state initialization/mutation:
- `getAntiRePolicy` (line 5554) seeds the default anti-reverse-engineering policy in memory.
- `getEcosystemConfigs` (line 6019) seeds default ecosystem configuration.
- `getRecoinState` (lines 6780–6783) seeds RECOIN policy and ledger state; it calls `ensureWallet`, which can initialize wallet state.
- `getSponsorshipSnapshot` (lines 7707–7710) seeds launch-governance and sponsorship state.
- `getCurrentDescendantSyncRevision` (line 8244) initializes sync revision state.
- `listUcreRecords` (line 8625) seeds UCRE records when absent.
- `getAtomicEarthOverview` (lines 9249–9252) seeds Atomic Earth projects and digital twins.

These methods are not pure reads. Some only mutate memory and rely on a later unrelated persistence operation to make the defaults durable. The future writer authority must either make initialization an explicit committed operation or keep it in a noncanonical read projection; it must not silently let a GET/read path mutate canonical state outside admission.

Additional internal lifecycle helpers:
- `restoreStateAfterFailedPersistence` replaces in-memory state after a failed persistence attempt; it is rollback logic and must run under the same coordinator/lock as the failed writer.
- `ensureWallet` initializes RECOIN wallet state and is called from read-shaped and mutating paths.
- The store constructor invokes `loadFromDisk` and staging cleanup before the HTTP listener starts.

### A.10 Classification limitations and next G0 work

This is a method/callsite classification, not yet a complete mutation graph. It does not prove that all mutations are captured by direct assignments or `persistToDisk()`. In particular:
- indirect mutations through array/object references and collection methods need tracing;
- nested calls can persist more than once or persist from a nominally read-shaped method;
- `backupManager.ts` writes, quarantine, pruning, restore staging and audit archives remain a separate authority surface;
- all 116 distinct methods called from `server.ts` still need read/write/mixed classification and mapping to these store methods;
- non-HTTP internal callers, process multiplicity and the actual deployment supervisor remain unverified.

No source/runtime implementation was changed during this inventory. The next step is to trace each of the 53 domain writers and 6 mixed methods through nested helpers, identify every state mutation and side-effecting collection operation, then map route and internal callers. LOCK-06 remains OPEN; complete mediation is not established.


### A.11 HTTP route-to-store classification: writer and side-effecting calls

Exact source: `server.ts`, blob `83908316007741c4a65bb362af9b3b69ad784efd`, 3,319 lines.

The earlier 219-call scan resolves to 116 distinct `store.<method>()` names. Joining those names to the exact store-method classification above gives:

- **74 route call expressions across 56 methods** that directly call `persistToDisk()` in their store implementation. This includes mixed method `getActiveActorIsolation` (four callsites) and `recordSecurityIncident` (13 callsites, including the global request filter and unmatched-API handler). These are not 74 distinct transactions; routes may make multiple calls per request.
- **16 calls across seven read-shaped, lazy-initializing methods:** `getAntiRePolicy` (3), `getEcosystemConfigs` (1), `getRecoinState` (4), `getSponsorshipSnapshot` (2), `getCurrentDescendantSyncRevision` (3), `listUcreRecords` (2), and `getAtomicEarthOverview` (1). Their in-memory initialization means the HTTP GET/route call graph is not purely read-only.
- **18 calls across seven indirect/backup lifecycle methods:** `hydrateAndSyncSupabase` (2), `recordAuditDurably` (11), `createManualBackup` (1), `exportEncryptedBackup` (1), `previewEncryptedBackupImport` (1), `cancelStagedEncryptedImport` (1), and `verifyBackupById` (1). These must be treated as side-effecting even where they do not contain a direct `persistToDisk()` expression.

Examples confirmed by source:
- Startup calls `hydrateAndSyncSupabase()` before `app.listen()` when Supabase is configured (server.ts:3299); the method creates a pre-sync backup and calls `commitHydratedState()` for the local merge.
- Owner sync route calls the same method and then `recordAuditDurably()` (server.ts:1731–1754).
- Manual backup calls `createBackupBundle()` and then durable audit (store.ts:9674–9715).
- Backup verification calls `verifyBackupRestorability()` and durable audit (store.ts:9717–9757).
- Encrypted import preview decrypts/validates into a staging directory, prunes expired staged imports, and tracks a stage in memory (store.ts:9842 onward); cancel removes the staged directory (store.ts:9943–9954); confirmation performs primary state commit, disk verification, .last-good promotion and rollback (store.ts:9956 onward).
- `recordAuditDurably()` calls `recordAudit()`, which performs the actual state persistence (store.ts:5371–5412).

The remaining `store.*` route calls are candidates for read-only classification, but are **not certified pure reads** by this name-based join. They require inspection for nested calls, lazy initialization, filesystem reads with metadata writes, collection mutation, and audit side effects. In particular, methods such as `getBackupStatusSnapshot`, `listArchivedAuditLogs`, `verifyBackupById`, and methods that call other store getters must be reviewed by body rather than name.

This classification does not include non-`store.*` writes in middleware, imported helper modules, the backup manager, external Supabase clients, process-level code, or filesystem writes hidden behind dependency-injected ports. It is not yet complete mediation evidence.


### A.12 Store-to-backup-manager and archive side-effect edges

The store-to-helper scan at this exact head identifies the following concrete edges:

| Store path | Helper / filesystem effect | Source location |
|---|---|---:|
| `loadFromDisk` | `createBackupBundle` before startup migration | store.ts:2466 |
| `loadFromDisk` | `quarantineCorruptFile` then backup recovery | store.ts:2523, 2532, 2599 |
| `loadFromDisk` | shadow `.last-good` publication via `atomicWriteFile` | store.ts:2509 |
| `persistToDisk` rollback | restore or remove primary / last-good using atomic write, unlink, directory fsync | store.ts:2668–2681 |
| `persistToDisk` commit | primary and last-good replacement | store.ts:2699–2702 |
| Audit retention | `archiveOverflowAuditEntries` publishes archive chunks/index before trimming active audit history | store.ts:1879–1903 |
| Store construction | abandoned staging directory cleanup before listener starts | store.ts:1873–1876 |
| Pre-operation backup helper | `createBackupBundle` plus durable audit receipt | store.ts:1934–1977 |
| Checkpoint restore | pre-operation backup and `archiveDisplacedCheckpointRecords` | store.ts:6620–6654 |
| RECOIN policy update | pre-operation backup before policy mutation | store.ts:6824 onward |
| Creation lifecycle update | pre-operation backup before lifecycle mutation | store.ts:8166 onward |
| Encrypted restore | pre-restore backup; then primary write, verification, .last-good promotion and exact-byte rollback | store.ts:10030 onward; 10102–10210 |
| Staged import preview/cancel | decrypt to staging, prune expired staging, and recursive stage-directory removal | store.ts:9762–9790, 9864–9873, 9943–9954 |

The `createPreOperationBackup` helper has ten operational callsites (in addition to its declaration): Owner claim, user governance, policy, sector, hydration, checkpoint restore, RECOIN policy, creation lifecycle and encrypted restore paths (see the source callsites at lines 2814, 3075, 3202, 3266, 3378, 5474, 6620, 6824, 8166 and 10030). These operations are not all independent of state commit: backup publication and its audit receipt are separate filesystem/state effects that must be serialized and reconciled as a unit.

The audit path is especially important: `recordAudit` calls `enforceAuditRetentionWithArchival` before `persistToDisk`; retention can publish archive chunks/index through `archiveOverflowAuditEntries` before the active state write succeeds. Therefore a failed primary-state commit can leave a newly published audit archive artifact even if the in-memory state is rolled back. This is a cross-surface transaction/recovery case for the supervisor and store coordinator; it is not resolved merely by locking the primary state file.

The displaced checkpoint archive is another independent write surface: forced checkpoint restore publishes displaced records through `archiveDisplacedCheckpointRecords` before the state mutation commit. Its archive receipt, state commit and rollback need an explicit transaction/recovery contract.

### A.13 G0 boundary and remaining work after helper-edge tracing

The inventory now covers direct store persistence callsites, read-shaped lazy initializers, HTTP store-call intersections, and the principal store-to-backup/archive helper edges. It still does **not** establish:
- every nested method invocation or every in-memory mutation through collection/object references;
- all direct filesystem calls in every imported module and test/production helper, including path aliases and dependency-injected implementations;
- whether archive, backup, quarantine and staging roots are on the same filesystem or share an OS authority boundary;
- whether multiple server instances or external workers can access the same data root;
- the real host's service unit, cgroup membership, restart policy, or ability to stop all holders;
- any lock-descriptor inheritance/duplication/SCM_RIGHTS transfer from a production process.

G0 remains incomplete. A correct next artifact is a complete authority graph with nodes for process identities, state/backup/archive roots, store entry points, native lock descriptors, helper ports and restart actors, with each edge backed by source or deployment evidence. Do not start a production supervisor implementation until the actual deployment owner supplies/approves the target service boundary and the full writer graph is independently reviewed.


### A.14 Nested mutation and helper-module boundary pass

This pass extends the A.8–A.12 classification with the imported modules that participate in store operations. It is a source review at PR head `c5542e76ea95d7ade3dccf432f3663fb42458334`; it is not runtime tracing and does not certify every indirect dependency.

| Module / exact source blob | Observed behavior | Writer-gate consequence |
|---|---|---|
| `server/receiptArchive/receiptOutbox.ts` — `a4caa0151291951ccb7842ac6f91add01415df9c` | Pure value transformations over supplied snapshots: validate, enqueue, list, convert, acknowledge and compare receipt identities. It returns new objects; no filesystem, process, network or store singleton access. | The helper itself is not a writer. Its returned outbox/acknowledgement still requires one atomic durable commit by the persistence adapter. |
| `server/receiptArchive/nativeReceiptOutboxDrainer.ts` — `c87de91ac8c7abfdfe20a5f37c77dd9683adfd22` | Serializes drains per drainer instance with an in-memory promise tail; reads snapshots, appends to an injected archive port, independently reads back, then calls an injected atomic acknowledgement-commit port. It explicitly does not load an addon, open paths, start a service or mutate `RecursiveEarthStore`. | It is orchestration, not a production persistence coordinator. Cross-instance/process serialization and the actual archive/persistence port implementations remain separate gates. No production scheduler or singleton binding was established in this pass. |
| `server/receiptArchive/nativeCapability.ts` — `bbf98ae28982c2b1b624714871b1e4842f9366ff` | TypeScript capability interfaces and completeness validation for a native descriptor addon. | Interface presence does not prove that a production addon is loaded or that descriptors are supervised/transferred by the application. |
| `server/receiptArchive/ownerSessionAdapter.ts` — `1a91e01af0fad156384deeabacf02fccc885ac25` | Owner-session adapter logic; no direct filesystem or child-process calls found in the inspected source. | Authorization adapter is not a writer lock or process supervisor. Its concrete caller and transaction binding still need route-to-adapter mapping. |
| `server/ipProtection.ts` — `e20812dbf688ba3ac82c7253a2e6c1e7e392d6cc` | Reads `dist/.re-build-integrity.json` and referenced build files to verify hashes. No write/process APIs found in this module. | Read-only integrity verification in this module; it does not establish the runtime state-root authority boundary. |
| `server/supabaseSync.ts` — `1bf604911f37536ef8a26e29f62cb3457dc7edce` | Imports security, Supabase bridge and domain types; no direct filesystem or process APIs found in the inspected source. | Remote sync/network side effects remain separate from local state durability. Its callsites and enabled runtime configuration must be mapped before it can be admitted to a transaction contract. |
| `server/security.ts` — `9e64a9a69d80424fa8c149554e39f5e93bfddd42` | Crypto and Supabase client integration; no direct filesystem or process APIs found in the inspected source. | External auth/client behavior is not a local writer lock. |
| `server/quantumEngine.ts` — `673e52b18258e2a7f64e569c80b821132e3067ec` | Crypto/domain computation module; no direct filesystem or process APIs found in the inspected source. | No direct state-root write authority identified in this module. |
| `server/backupManager.ts` — `b420d720f13b20aa68db49a12640de5738d00770` | Direct synchronous filesystem operations include open/read/write/close/fsync, mkdir/mkdtemp, readdir/lstat/stat, rename, unlink and recursive rm. | This module is a first-class filesystem writer, not a passive utility. Every caller must be admitted under the same transaction/operation authority as the affected backup, staging, quarantine, archive and state roots. |

Nested collection mutation is not exhausted by the original assignment regex. The follow-up method scan confirmed direct collection mutations such as session revocation's `revoked_session_ids.push`, staged-import map deletion during expiry/cancel, and audit-retention/archive mutation paths. It also exposed rollback and lazy-read paths that invoke other mutating helpers. Therefore the original 94 assignment-like-expression scan is a lower-bound inventory, not a complete mutation count. A complete pass still needs a typed call graph and alias/collection-mutation review for all 60 persistence-bearing methods and the 7 lazy initializers.

### A.15 Process multiplicity and deployment-boundary evidence

At this exact source head:

- `package.json` defines the application start/dev commands through `tsx server.ts`; it does not define a cluster, worker-thread, child-process, scheduled-worker or multi-instance supervisor command.
- `server.ts` constructs/imports the module-level store and has one inspected `app.listen(PORT, '0.0.0.0')` startup path. No application SIGTERM/SIGINT drain/close protocol or explicit uncaught-exception shutdown supervisor was found in the inspected entrypoint.
- `server/store.ts` has no `child_process` import or observed spawn/fork/exec/worker creation path. The native state-lock holder and process-tree/systemd lock tests are under `tests/native`; they are qualification harnesses, not an application process launcher.
- The repository tree contains no application service unit, Docker/Compose deployment, PM2 ecosystem file, Procfile or equivalent app-process deployment definition. The only checked-in systemd unit/socket pair is `deploy/systemd/recursive-earth-archive.service.example` and `recursive-earth-archive.socket.example`, a separate experimental archive broker example. Its dedicated UID, private StateDirectory, socket ACL, `KillMode=control-group` and inherited listener FD policy do not supervise the main Express application.
- `tests/native/systemd-qualification.Dockerfile` is a disposable systemd qualification image, not an application deployment image.
- The archive service process design/runtime documents describe a dedicated service UID, socket activation, peer credentials and inherited listener FD 3; they explicitly state that the units are examples and are not installed/enabled on a production Recursive Earth host. The design rejects `SCM_RIGHTS` file-descriptor passing from clients. The native acceptor captures accepted connection descriptors for its own service process; this is not evidence of a production state-lock descriptor being transferred into the application.
- The inspected main application source contains no child-process descriptor handoff path. The stable state-lock holder/descriptor inheritance evidence remains in native test harnesses only. No production `SCM_RIGHTS`, duplicated state-lock FD, inherited state-lock FD, or holder-to-supervisor control-pipe path has been identified.

**Finding:** the repository evidence describes one Node application entrypoint, but does not prove one runtime instance. A module singleton is process-local. External hosting may launch multiple replicas or restart overlapping processes against a shared volume; absent the actual host configuration and storage topology, process multiplicity and common-root sharing are **UNKNOWN**, not “single instance”. Likewise, absence of an in-repository app service unit does not prove absence of an externally configured supervisor.

**Required deployment evidence before LOCK-06 can close:**

1. Owner-approved target deployment inventory: provider/host, instance/replica count, process command, service manager, restart/rolling-update behavior and shutdown timeout.
2. Actual effective unit/container/orchestrator configuration and live process/cgroup tree, including service UID/GID, supplementary groups, capabilities and writable mount set.
3. Canonical state, backup, audit archive, quarantine and staging root locations; filesystem/mount/device identity and whether any are shared across instances.
4. Complete descriptor authority map: every open/dup/inherit/pass/close of state-root, lock, socket and control descriptors, including Node spawn stdio mappings, native addon ownership and any `SCM_RIGHTS` use.
5. Demonstrated gate-close → supervisor termination → cgroup-empty confirmation → stable-inode reacquisition → generation/digest reconciliation sequence on the target host, including ambiguous control/exit/close failures.
6. Independent verification that no second process, worker, plugin, scheduled job or external service can write any canonical state surface outside the same coordinator.

Until these are supplied and tested, no production supervisor, writer gate, process policy, deployment configuration or native binding should be implemented or changed under this audit.

### A.16 G0 status after this pass

- Nested helper mapping: **expanded, incomplete**. The receipt outbox pure transformations and drainer port contract are classified; backup manager is confirmed as a direct filesystem writer; other imported modules were scoped for direct FS/process APIs.
- Process multiplicity: **unknown**. One application entrypoint was identified, but multi-instance hosting cannot be excluded.
- Real deployment boundary: **not present in repository** for the main app; the archive broker unit is an example only.
- Production state-lock descriptor transfer: **not found in inspected app source**; test-only descriptor lifecycle harnesses are not production evidence.
- LOCK-06: **OPEN**. No production changes, deployment, merge or release are authorized by this audit.


### A.17 Expanded in-memory mutation scan — lower-bound expression inventory

A broader literal scan of the exact `server/store.ts` source blob `ededb958088820f6deb29f840bba774e6b6aa446` found **174 collection/field mutation expressions** matching explicit assignment or common collection mutators under `this.state`, `this.descendantSeals`, `this.channelRequestTimestamps` and staged-import state. This is an expression count, not 174 distinct operations or methods, and the regex is not a complete semantic/alias analysis.

Representative mutation families now explicitly included in the writer graph:

- **Identity/session/audit:** `revoked_session_ids.push` (3030); user creation; audit `unshift` paths including persistence-failure diagnostics; session and audit retention.
- **Descendant/sector and derived indexes:** descendant/sector array insert/replace; `descendantSeals.set/clear/delete`; sync revision increments; UCRE seed/record changes; rollback restoration of previous seals.
- **Security/governance/connectivity:** policy replacement; anti-RE lazy initialization; security incident and IP exception arrays; actor-isolation map writes; connection channel and rate-timestamp maps; desktop preference object writes.
- **Ecosystem/checkpoints:** sandbox, balance, checkpoint and displaced-archive list initialization/insertion/trimming; checkpoint restore replaces descendant and policy collections and rebuilds seals.
- **RECOIN/WILL:** lazy RECOIN policy/ledger initialization, wallet creation/push, ledger and login-award arrays, login timestamp map writes, WILL session insertion/trimming, transfer ledger changes.
- **Game/OS/social/launch/creation:** lazy list initialization, module/session/profile/community/message inserts and trims, launch-governance and sponsorship initialization, creation override object writes.
- **Offline replay/receipts:** processed transaction IDs, authoritative offline receipt/outbox initialization and enqueue, descendant seals around replay, UCRE/negative challenge/value registry/Atomic Earth/reinvestment changes.
- **Owner credentials and staging:** passkey list initialization/insertion/filter replacement; staged import map set/delete on expiry, cancellation and restore completion.

This confirms why counting only direct `persistToDisk()` calls or simple assignments understates the mutation surface: several mutations occur through collection methods, map/set operations, object property writes, nested helper calls, and rollback/rebuild paths. It also confirms that a transaction boundary must include non-`this.state` mutable indexes and caches where they affect authorization or integrity decisions (notably descendant seals, request timestamps and staged-import bookkeeping).

The 174-expression scan does not prove that all mutations are captured. It does not reliably detect aliased references, mutation inside imported helpers, mutations through method arguments, getters returning mutable references, mutations inside native addons, or writes in external adapters. The next source pass must associate each expression with its enclosing method, classify canonical state vs derived/cache/staging state, trace every nested call and every early-return/rollback path, then join the result to route/middleware entrypoints and backup/archive filesystem effects. Do not use 174 as a completed mutation count.

**G0 status:** broader literal mutation scan complete for this source blob; semantic/alias-aware mutation graph remains incomplete. LOCK-06 remains OPEN.


### A.18 Semantic nested-call and rollback-path review

This pass inspected the exact store source blob `ededb958088820f6deb29f840bba774e6b6aa446` at PR head `5483e5c24e5b14c467a4f2a5191694ea784ce41c`, focusing on nested calls, in-memory derived indexes, side effects before commit and rollback behavior. The observations below are source-level facts, not runtime concurrency tests.

| Entry/method | Nested state and helper effects | Commit/rollback implication |
|---|---|---|
| Constructor → `loadFromDisk` → seal rebuild → staging cleanup (1860–1876) | Resolves canonical state and five backup-related roots, loads/recoveries state, rebuilds `descendantSeals`, then invokes `cleanupAbandonedStagingDirs` with `maxAgeMs: 0`. | Startup is not read-only. It performs recovery, derived-index rebuild and staging deletion before the listener. It needs exclusive startup admission or a proven offline/quiescent root. |
| `persistToDisk` (2641–2747) | Captures primary and optionally `.last-good` file snapshots; atomically replaces primary then `.last-good`; on failure attempts independent exact-file restoration. Rollback errors set `persistenceBlockedOnCorruption`; failure diagnostics are appended in memory with `pushAuditNoPersist`. | Two-file commit/rollback is a multi-path transaction. The lock must cover snapshot, both replacements, rollback, diagnostic mutation and directory durability. A failed rollback is an indeterminate/blocked state, not an ordinary failed write. |
| `recordAudit` → `enforceAuditRetentionWithArchival` → `archiveOverflowAuditEntries` → `persistToDisk` (5371–5387; 1879–1904) | Adds audit event; if retention ceiling exceeded, publishes archive chunks/index before trimming active audit history; then writes state. Successful local persist triggers asynchronous remote audit sync. | Archive publication can precede state commit. If state persistence fails, restoring memory does not retract the already-published archive. The archive and active state need one recoverable transaction/receipt protocol under the same coordinator. Remote sync must remain post-commit only. |
| `recordAuditDurably` → `recordAudit` → rollback (5390–5412) | Clones state, delegates to `recordAudit`; on failed persist restores in-memory snapshot but preserves a persistence-failure diagnostic and calls audit retention again. | In-memory rollback does not undo archive chunks/index already published by the nested retention helper. Failure-diagnostic retention may itself attempt another archive publication. |
| `restoreStateAfterFailedPersistence` (1906–1915) | Restores a previous state object, then may reinsert a failure audit and invoke audit retention/archive again. | Rollback is itself potentially a filesystem-writing operation. It cannot be treated as a pure memory reset and must not run outside writer admission. |
| `commitHydratedState` (5414–5439) | Replaces state, rebuilds all descendant seals, persists; on failure restores state, re-adds failure diagnostic, re-runs retention, and rebuilds seals. | State and seal index are a coupled commit. Archive side effects on the failure path may escape the state rollback. |
| `getRecoinState` → `ensureWallet` (6774–6821; 6927–6969) | `getRecoinState` lazily initializes policy/ledger before its actor-access check. `ensureWallet` is a separate mutating helper: it may initialize wallet collection or append a wallet, and calls `getRecoinState` for allocation policy. | RECOIN reads and writes are not cleanly separated. A wallet initializer invoked from an issuance path must share one transaction with policy, wallet balances and ledger; a read endpoint must not silently initialize canonical wallet state. |
| `awardVerifiedRecoin` (6971–7089) | Snapshots state, calls lazy `getRecoinState`, calls `ensureWallet`, mutates wallet balances, optional intelligence-pool wallet, ledger; supports `skipPersist` for outer transaction composition. | All wallet/ledger/policy checks and updates must be atomic under the same coordinator. `skipPersist` is safe only when the outer operation commits all mutations and receipt/audit data once. |
| `awardLoginCoin` (7091–7197) | Calls lazy policy getter and `ensureWallet`, updates balance, login-reward balance, ledger, dedupe session list, cooldown map, audit via `pushAuditNoPersist`, then persists. | Dedupe/cooldown, wallet and ledger must share one serialized commit. Remote audit sync is correctly after local persist in this path, but cross-process admission is not established. |
| `invokeGovernedChannelProbe` (4866–5175) | Mutates `channelRequestTimestamps` before policy evaluation; policy evaluation may call durable audit; success mutates channel usage and audit. Failure restores state and, in selected branches, restores timestamp cache. | The in-memory rate-limit cache is a separate mutable authority surface from canonical state. It needs explicit classification (ephemeral process-local vs durable shared limit); current process-local Map cannot coordinate multiple app instances. |
| `reconcileOfflineMutations` (8248–8617) | Initializes sync/receipt structures; for each allowed mutation snapshots state, invokes `createDescendant` or `evolveDescendantVersion` with `skipPersist`, adds processed-ID and fingerprinted receipt, enqueues archive outbox entry, then persists. On failure it restores state and rebuilds descendant seals. On success it schedules descendant Supabase sync. After batch it calls `recordAuditDurably`. | The per-item nested mutation + processed marker + authoritative receipt + outbox enqueue are one logical commit. The trailing batch audit is a separate commit and can fail after earlier items have committed; API/result semantics must distinguish per-item commits from batch audit failure. Remote descendant sync is post-local-commit. |
| `confirmEncryptedBackupRestore` (9956–10237) | Prunes stage map/directories; records approval audit; publishes mandatory pre-operation backup; reads staged payload; audit retention may archive; writes primary only, verifies exact digest/counts, promotes `.last-good`, swaps state/rebuilds seals, schedules remote audit; on failure restores exact primary and last-good bytes independently and rebuilds state/seals; finally removes staged directory and deletes stage map entry. | One long critical section spans backup publication, audit archive, stage reads/deletes, primary replacement, verification, last-good promotion and rollback. The current `finally` staging deletion and map removal occur after both success and failure. A supervisor/writer gate must cover the entire lifecycle, not only the primary state write. If exact rollback cannot be verified, service must remain blocked. |

#### Specific cross-operation findings

1. **Audit archive is an independent durable surface.** The active audit log is in canonical state, while overflow chunks/index are separate files. Existing code can publish those files before the canonical state commit. A coordinator must cover both roots and use a durable archive receipt/reconciliation protocol; merely locking `dataFile` is insufficient.
2. **Rollback helpers can write.** `restoreStateAfterFailedPersistence` calls audit retention, which can publish archive files. Failure paths therefore require the same admission and crash-recovery analysis as forward paths.
3. **Derived mutable indexes matter.** `descendantSeals` are rebuilt/cleared/set during constructor, hydration, descendant mutation, offline replay, restore and rollback. `channelRequestTimestamps` is mutated/restored separately. Both must be included in an explicit authority model even if one is intentionally process-local.
4. **RECOIN helper composition is transaction-sensitive.** Lazy getters and `ensureWallet` mutate state; nested issuance and login award operations must serialize policy, wallet, ledger, dedupe and cooldown state together. This is especially important for cross-instance duplicate-award/cap races.
5. **Offline replay has two durability scopes.** Each replayed item commits independently with processed ID, fingerprinted receipt, outbox and descendant mutation. The final batch audit commits separately. A failed batch audit must not be represented as if all previously committed per-item work rolled back.
6. **Restore has filesystem side effects beyond state JSON.** Staging cleanup, pre-operation backup, audit archive, primary and last-good writes, and rollback all belong to one gated lifecycle. The current source is a single-process orchestration path; no production cross-process gate was identified.

#### Required next proof

- Build an explicit call graph for every persistence-bearing method, including all helper calls on success, denial, early-return, exception and rollback paths.
- For each helper, classify effects as canonical state, derived/cache state, filesystem, remote/network, process/descriptor, or pure computation.
- Define one operation transaction envelope and durable receipts for state + backup + audit archive + staging + quarantine + displaced checkpoint roots.
- Add failure-injection tests for crash between each side-effect boundary, including archive publication followed by state commit failure and rollback-triggered archive publication.
- Verify cross-process serialization and crash recovery against the actual approved host/mount topology before claiming production safety.

**G0 status:** semantic nested-call review expanded for the high-risk paths above; full 60-method call graph and all branch coverage remain incomplete. LOCK-06 remains OPEN.


### A.19 Current pre-operation backup caller recheck

The exact current store source blob `ededb958088820f6deb29f840bba774e6b6aa446` was rechecked after the earlier historical caller summaries. It contains **10 operational callsites** for `createPreOperationBackup` (plus the helper declaration). All 10 currently inspect the returned manifest and abort the protected operation when it is null:

| Caller line | Operation | Failure behavior |
|---:|---|---|
| 2814 | Owner password claim | Returns failure before credential mutation |
| 3075 | User provisioning | Returns failure before new user mutation |
| 3202 | User governance update | Returns failure before governance mutation |
| 3266 | Global policy update | Throws before policy mutation |
| 3378 | Sector update | Throws before sector mutation |
| 5474 | Supabase hydration/sync merge | Returns before remote merge commit |
| 6620 | Ecosystem checkpoint restore | Returns before checkpoint restore |
| 6824 | RECOIN policy update | Throws before policy mutation |
| 8166 | Creation lifecycle update | Returns before lifecycle mutation |
| 10030 | Encrypted backup restore | Aborts before restore candidate commit |

The helper itself (1934–1975) creates the backup bundle first, then calls `recordAuditDurably(BACKUP_PRE_OP_CREATED)`; if that audit cannot be committed, it returns null so callers fail closed. This is stronger than the earlier main-branch snapshot summary that reported ignored pre-operation backup results; that earlier count is stale for this PR source and must not be repeated as a current-head finding.

**Residual transaction issue:** backup artifact publication and its durable audit record are two separate side effects. If bundle publication succeeds but the audit commit fails, the protected mutation is correctly aborted, but the newly created backup artifact may remain without a committed audit receipt. It must be reconciled as an orphan or retained with a verifiable manifest/receipt; it must not be silently pruned. The backup artifact + manifest + audit receipt + subsequent protected state commit need an explicit operation transaction/recovery model.

**Disposition:** all 10 current protected callers fail closed on a missing backup manifest. This closes the narrow source-review question “does a protected caller ignore a null pre-operation backup result?” for this source blob only. It does not close archive/backup atomicity, concurrency, or LOCK-06.


### A.20 Read-route to lazy-writer joins and authorization ordering

The exact current `server.ts` and `server/store.ts` sources were joined for the seven lazy-initializing methods identified in A.9. This pass distinguishes a pure HTTP GET from the actual store behavior: several GET paths can initialize canonical in-memory state without calling `persistToDisk()`.

| Store method | Exact route/caller join | Lazy write and risk |
|---|---|---|
| `getAntiRePolicy` | Global rate-limit middleware at `server.ts:445`; native runtime status at 907; AI extraction guard at 1435 | If absent, writes `createDefaultAntiRePolicy()` to `this.state` without persistence. Middleware may perform this initialization on ordinary requests before the endpoint handler. |
| `getEcosystemConfigs` | `server.ts:1290`; nested in `getDualEcosystemSnapshot` used by overview at 682 | Initializes default ecosystem configs in memory without persistence. |
| `getRecoinState` | `server.ts:711` in ecosystem overview; RECOIN state GET at 2473; additional response reads at 2363 and 2480 | Calls `ensureWallet`, which may initialize policy/ledger and append a wallet. This is canonical RECOIN state mutation from a read-shaped call. |
| `getSponsorshipSnapshot` | `server.ts:683` in ecosystem overview; sponsorship snapshot route at 2799 | Initializes launch governance and sponsorship records in memory without persistence. |
| `getCurrentDescendantSyncRevision` | `server.ts:717` in ecosystem overview; response helpers at 1944 and 2435 | Initializes `sync_revisions` in memory without persistence. |
| `listUcreRecords` | `server.ts:712` in ecosystem overview; UCRE GET at 2876 | For an empty/missing list, seeds UCRE records in canonical memory without persistence. |
| `getAtomicEarthOverview` | `server.ts:715` in ecosystem overview; Atomic Earth GET at 3102 | Seeds projects and digital twins before computing the `denied` result. At the overview callsite this can mutate state even for an actor later given empty/denied output. The dedicated Atomic Earth route checks access before calling this method, but the overview route invokes it directly. |

**Confirmed behavior:** these initializers mutate `this.state` but do not themselves call `persistToDisk()`. A GET or middleware guard can therefore create a process-local state shape that is not yet durable. A later unrelated writer may persist that state incidentally; absent such a write, restart discards it. In a multi-instance deployment, different instances may independently initialize different defaults. This is not evidence of an observed production data loss, but it is a concrete mismatch between read-shaped API semantics and canonical mutation.

**Authorization-order issue:** `getAtomicEarthOverview(actor)` initializes `atomic_projects` and `digital_twins` before evaluating `hasAtomicEarthAccess(actor)`. The dedicated route prechecks access, but the aggregate ecosystem overview calls the method without that precheck. The method returns empty arrays when denied, yet the seed mutation has already occurred in memory. Authorization must precede any canonical initialization, or initialization must be a separate Owner-authorized committed command.

**Design disposition (not implemented):**

1. Replace implicit getter initialization with pure projection getters over an immutable default view, or explicit `ensure…Initialized` commands returning a committed `StoreResult`.
2. Do not persist initialization as a side effect of GET, middleware, status or overview calls.
3. Move Atomic Earth access decision before any initialization, and test denied actors against a byte-for-byte unchanged state snapshot.
4. Add route-level tests proving each GET/middleware path leaves canonical state digest and generation unchanged when the relevant state is absent.
5. Test two independent store instances to ensure no assumption that process-local defaults are a shared committed state.
6. Include these initialization paths in the eventual writer-gate call graph, even though they currently have no direct `persistToDisk()` call.

**G0 status:** seven lazy methods are now joined to their observed server callsites; the full set of nested route/middleware call graphs and all branch effects remains incomplete. LOCK-06 remains OPEN.

#### A.20.1 RECOIN denied-read ordering clarification

A closer exact-source inspection of `getRecoinState(actor)` (store lines 6774–6820) confirms that it initializes `recoin_policy` and `recoin_ledger` before checking `hasRecoinAccess(actor)`. Therefore an actor without RECOIN permission can still cause these two in-memory canonical defaults to be initialized, even though the method then returns an empty ledger/balance projection. The aggregate ecosystem overview calls this method at `server.ts:711` for the authenticated user. The dedicated RECOIN state route checks permission before calling it, but the aggregate overview does not make the same precheck.

Correction to A.18: `getRecoinState` itself does **not** call `ensureWallet`; `ensureWallet` is a separate mutating helper used by award/issuance flows. It initializes wallet records or appends a wallet and calls `getRecoinState()` for policy allocation. Keep the two effects distinct in the call graph.

**Required test:** for a denied actor and missing RECOIN policy/ledger, call the aggregate overview and assert both the response is appropriately restricted and the canonical state digest/generation remains unchanged. Then test an authorized explicit initialization command commits policy/ledger/wallet defaults atomically.

### A.21 Alias escape and effect classification for lazy getters

A direct body/return-value review of the seven lazy methods and their immediate nested callers adds an alias dimension to A.20. A read-shaped method can both initialize canonical state and expose mutable references to it. This is a source-level capability finding; the review does not claim an HTTP JSON serializer mutates the store.

| Method | Canonical effect | Returned reference / alias exposure | Other effect classification |
|---|---|---|---|
| `getAntiRePolicy` | Initializes `state.anti_re_policy` when absent; no direct persist | Returns the canonical policy object itself | No direct filesystem or remote call in getter |
| `getEcosystemConfigs` | Initializes `state.ecosystem_configs` when absent; no direct persist | Returns the canonical configs object; nested face objects are mutable | `getDualEcosystemSnapshot` embeds this same reference |
| `getRecoinState` | Initializes policy and ledger before actor authorization; no direct persist | Returns canonical policy object; returns a new ledger array containing the existing ledger-entry object references | Computes balances locally; no direct filesystem/remote call in getter. Separate `ensureWallet` mutates wallet collection |
| `getSponsorshipSnapshot` | Initializes launch governance and sponsorship array when absent; no direct persist | Returns canonical governance object and canonical sponsorship array | `getDualEcosystemSnapshot`/overview carry these references into the response object |
| `getCurrentDescendantSyncRevision` | Initializes `sync_revisions` when absent; no direct persist | Returns a primitive number | No direct filesystem or remote call in getter |
| `listUcreRecords` | Seeds canonical UCRE array when empty/missing; no direct persist | Owner receives canonical array; non-owner receives a new filtered array, but its record objects are shared references | Calls `listDescendantsForUser` for non-owner filtering; no direct filesystem/remote call identified in this path |
| `getAtomicEarthOverview` | Seeds canonical projects and twins before authorization; no direct persist | Returns canonical project/twin arrays for Owner; non-Owner gets filtered arrays with shared record objects. Reinvestment arrays are likewise returned or filtered | Creates seed value locally; no direct filesystem/remote call in getter |

**Alias consequences for writer-gate design:**

1. A mutex around method entry/exit is insufficient if a caller can retain a mutable object/array and mutate it after the gate is released. Returned canonical state must be immutable/read-only by construction or deep-cloned into DTOs.
2. Freezing only the outer object is insufficient: nested face configs, ledger entries, UCRE records, project/twin records and arrays require recursive immutability or detached copies.
3. The owner UCRE path returns the canonical array itself. Other filtered paths still share record objects; filtering is not detachment.
4. The RECOIN ledger uses `slice(0, 80)`, which detaches the array but not its entry objects. Policy is returned directly.
5. In-process alias escape is separate from multi-process coordination. A process-local writer gate cannot prevent mutation through a previously returned alias, and a native file lock cannot by itself prevent an in-memory alias mutation that bypasses the gate.

**Required tests before a production writer-gate design is accepted:**

- For every getter above, snapshot the canonical state digest, call the getter, attempt mutation of the returned outer object, nested objects, arrays and records, then assert the store's canonical digest/generation is unchanged.
- Verify that Owner and non-Owner UCRE/Atomic projections are detached; verify nested child records cannot mutate canonical state.
- Verify aggregate overview serialization does not change state and no direct references escape the service boundary.
- Run a retained-reference test: obtain projection, release request/gate, perform unrelated committed write, mutate the old projection, and prove no state change.
- Test two independent store instances separately; immutable DTOs do not substitute for shared durable writer coordination.

**Effect taxonomy used in this appendix:**
- **Canonical:** persisted state model, including lazily initialized defaults, policy, wallets, ledgers, UCRE, projects/twins and revision state.
- **Derived:** indexes/seals/projections computed from canonical records; may be rebuildable but must be generation-consistent.
- **Cache/ephemeral:** process-local counters/timestamps such as `channelRequestTimestamps`; persistence and cross-instance semantics require explicit classification.
- **Filesystem:** primary state, `.last-good`, backup manifests/bundles, archive chunks/indexes, quarantine, restore staging and receipts.
- **Remote:** Supabase audit/snapshot/sync side effects. A fire-and-forget call is still an external side effect and must be included in the transaction/reconciliation model; it is not made atomic by local persistence.

**G0 status:** alias-escape analysis is now added for the seven lazy getters. It is not a complete alias/escape proof for all 174 previously counted mutation expressions, all store exports, or imported helper modules.

### A.22 Broader mutable-return and expiry-write surface

A follow-on scan of exact `server/store.ts` at the current review base found additional methods beyond the seven lazy getters that return canonical references or shared nested records. This is a candidate inventory based on method bodies, not a complete type/alias proof.

| Method | Observed return behavior | Writer-gate / boundary consequence |
|---|---|---|
| `getPolicies` | Returns `this.state.policies` directly | Caller can mutate canonical policy without invoking a store mutation method or persistence. |
| `listSectorsForUser` | Owner path returns canonical `this.state.sectors`; filtered path returns a new array of original sector objects | Owner and filtered consumers can mutate canonical sector records. |
| `listDescendantsForUser` | Owner path returns canonical descendants array; non-owner path sanitizes into new objects | Owner alias is direct; non-owner sanitization is a detached projection on this path. |
| `getDescendantById` | Returns the matching canonical descendant object | Direct mutable record escape; callers can retain it beyond any method-level lock. |
| `listReverseEngineeringCases` | Owner path returns canonical array; permitted non-owner path filters but retains original case objects | Both paths expose mutable canonical records; non-owner array is only shallowly detached. |
| `listQuantumExperiments` | Owner path returns canonical array; non-owner path filters but retains original experiment objects | Same direct/shallow alias exposure. |
| `getHardwareProfiles` | Returns canonical hardware-profile array | Direct mutable collection escape. |
| `listAfekayeSessions` | Returns canonical session array | Direct mutable collection escape. |
| `listHydrationConflicts` | Owner path returns canonical conflict array | Owner receives mutable canonical records. |
| `listOwnerPasskeys` | Returns canonical passkey array (or a fresh empty array if absent) | Direct mutable metadata escape. |
| `getActiveActorIsolation` | Returns the canonical isolation entry object; if expired, mutates `entry.active=false` and persists before returning null on success; on persistence failure restores state and returns the restored entry | A read-shaped method is also a conditional writer. A successful expiry changes canonical state; a returned active entry is a mutable alias. |

**Additional transaction observation:** `getActiveActorIsolation` is not merely a lazy getter. It performs an expiry transition from a read path, snapshots state, mutates the canonical entry, persists, and invokes rollback on failure. Its returned active-entry object is still an alias. Expiry must become an explicit serialized transition or a pure time-derived projection; do not mutate canonical isolation state from authorization/read middleware without a committed writer operation.

**Required acceptance tests:**

1. For each direct-return method, mutate the returned array, object and nested record; verify canonical state and durable generation remain unchanged.
2. For filtered-return methods, mutate both the returned array and each nested record; verify canonical state remains unchanged.
3. Retain returned references after the request and after an unrelated committed operation; later mutation must not affect canonical state.
4. Exercise expired and active isolation paths under concurrent readers/writers; an expired read must not perform an uncoordinated write or silently lift an isolation after persistence failure.
5. Verify all HTTP handlers serialize detached DTOs and no internal store references escape through service adapters.

**Classification update:** the above return aliases affect canonical records. They are not caches or derived indexes. `getActiveActorIsolation` adds a read-triggered canonical write to the previously identified lazy-initializer set. No remote or filesystem side effect was identified in the direct-return getters themselves; the isolation expiry path calls local persistence and its rollback/retention helpers.

**G0 limitation:** this appendix does not establish that every route mutates or exposes these values. Route-by-route consumer joins, nested alias escape through helper return values, and imported module effects remain to be completed.

### A.23 Route-consumer joins, DTO contract, and side-effect surface

This appendix joins the A.22 candidates to exact `server.ts` callsites at source blob `83908316007741c4a65bb362af9b3b69ad784efd` and store source blob `ededb958088820f6deb29f840bba774e6b6aa446`. It is a static source join; runtime serialization and caller mutation behavior still require tests.

#### A.23.1 Confirmed route and middleware consumers

| Store method / effect | Direct consumer(s) observed | Exposure or consequence |
|---|---|---|
| `getActiveActorIsolation` (read-triggered expiry write + entry alias) | `requireAuth` at server.ts:177, 204, 234; project archive handler at 1949 | Runs inside authentication middleware and a route guard. Expiry can cause a persistence write during request admission; active isolation object is read for response fields. |
| `getPolicies` (canonical object) | Login responses 542/570/625; `/api/auth/me` 673; ecosystem overview 686; Owner governance 1585; hardware adapter/quantum/reverse-engineering paths 1217, 1337, 1376; AFEKAYE 2082 | Multiple response bodies and policy decisions consume the canonical object. JSON serialization alone does not mutate it, but returning it from store to other service code leaves a mutable alias before serialization. |
| `listSectorsForUser` | Ecosystem overview 687; Owner governance 1586 | Owner gets canonical array; non-Owner gets filtered array with shared sector records. |
| `listDescendantsForUser` | Ecosystem overview 688; descendant visibility check 868 | Owner gets canonical array; non-Owner path sanitizes records into new projections. |
| `getDescendantById` | Export/analyze paths 1460; Owner self-test paths 2220–2221 | Returns canonical descendant record; one consumer sanitizes for probe, other path requires explicit review of all use sites. |
| `listReverseEngineeringCases` | Ecosystem overview 691 | Owner gets canonical array; permitted non-Owner gets filtered array with shared records. |
| `listQuantumExperiments` | Ecosystem overview 689 | Owner gets canonical array; non-Owner gets filtered array with shared records. |
| `getHardwareProfiles` | Ecosystem overview 690; policy update response 1673 | Returns canonical array. |
| `listAfekayeSessions` | Owner-only sessions route 2071 | Owner-only route returns canonical array. |
| `listHydrationConflicts` | Owner-only sync-conflicts route 1928 | Owner-only route returns canonical array. |
| `listOwnerPasskeys` | Owner-only ecosystem overview 716; Owner-only passkeys route 3225 | Both consumers receive canonical array. |
| Seven lazy getters from A.20/A.21 | Overview 683–717; dedicated RECOIN/UCRE/Atomic/sponsorship routes 2473, 2876, 3102, 2799; anti-re middleware/status routes 445, 907, 1435 | These callsites include aggregate overview reads and middleware. A.20/A.20.1 authorization-order concerns remain; route joins do not close them. |

#### A.23.2 Detached DTO contract and acceptance tests

The store boundary should expose typed, detached DTOs rather than canonical mutable state references. The acceptance contract is:

1. Each public read/projection returns a detached object graph. Copying only the outer array is insufficient; nested records, arrays, maps, and nested configuration objects must also be detached or recursively immutable.
2. DTOs contain only fields authorized for the requesting actor. Redaction and filtering occur before projection, and no canonical object is passed through a DTO by reference.
3. A test recursively walks the DTO graph, mutates every reachable writable object/array, and verifies canonical in-memory state, durable file digest, state generation, audit history, and derived seals remain unchanged.
4. A retained DTO is mutated after the request, after a later successful write, and after a second independent store instance is created; none of these mutations may affect canonical state or the other instance.
5. JSON serialization of a response is tested separately from the store DTO boundary. Serialization does not itself prove that the store returned a safe detached graph.
6. Expiry behavior is separated: authorization reads use a pure time-derived decision or an explicit committed expiry transition. An expired read may not silently perform a persistence operation inside middleware; failed persistence must preserve the restriction.
7. Explicit initialization is a named Owner-authorized/appropriately authorized command, with a single durable commit, generation increment, audit receipt and idempotency behavior. GET and middleware paths must leave canonical digest/generation unchanged when optional records are absent.
8. A denied actor's aggregate overview must not initialize RECOIN policy/ledger, Atomic Earth records, or other canonical defaults before authorization is established.
9. All DTO tests run against at least two independent store instances and include failure injection before/after persistence, audit archival and derived-index rebuild.

These are proposed acceptance tests and contracts, not tests claimed as implemented or passing.

#### A.23.3 Filesystem and archive side-effect map

Exact `server/backupManager.ts` blob `b420d720f13b20aa68db49a12640de5738d00770` imports Node `fs` directly and contains synchronous filesystem operations. Representative source locations:

- Atomic temp-file creation/write/fsync/close/rename and parent-directory fsync: lines 52–108.
- Quarantine listing, reads, moves and removals: 229–271.
- Backup archive/manifest publication and enumeration: 299–403.
- Manifest/archive reads, stat, decompression and verification staging: 459–613.
- Recovery/last-good reads: 696–741.
- Expired staging enumeration, lstat and recursive removal: 801–835.
- Encrypted import staging creation and cleanup: 1301–1383.
- Audit archive index/chunk reads and archive-directory creation: 1541–1643.
- Audit archive cleanup/verification paths: 1749–1758.
- Displaced checkpoint archive creation and read-back verification: 1787–1817.

The above demonstrates that backup manager effects span primary/temporary files, backup bundles and manifests, quarantine, verification temp directories, restore staging, audit archive index/chunks, and displaced checkpoint archives. The listed line ranges are a surface map, not a complete proof of every write branch or durability ordering. A unified transaction coordinator must classify each path as read, publish, replace, delete, cleanup, quarantine, or recovery, and record durable receipts for independently published artifacts.

#### A.23.4 Remote side-effect map

Exact store source contains many fire-and-forget Supabase sync calls after local operations, including:
- identity/profile and policy/sector/descendant updates (e.g. lines 2844–2845, 3303–3304, 3367, 3761, 3832);
- reverse-engineering, quantum and AFEKAYE records (3974, 3992, 4011);
- audit log sync across multiple domain operations (e.g. 4258, 4862, 4981, 5173, 5618, 5807, 6923, 7190, 9232);
- full hydration sequence with awaited profile/policy/sector/descendant/domain/audit syncs (5522–5542);
- offline replay descendant sync after local reconciliation (8565).

Fire-and-forget calls are not part of the local filesystem transaction and their completion/failure is not synchronously acknowledged by the caller. Awaited hydration calls are still remote side effects and are not atomically committed with local state. The architecture therefore needs a durable outbox/receipt contract: persist intent with local commit, deliver idempotently, persist acknowledgement/failure and retry state, and reconcile remote divergence without treating a network success as proof of local durability or vice versa. No Supabase schema, remote data, or cloud setting was changed or inspected in this appendix.

#### A.23.5 Outstanding proof

- Trace each route's complete caller body, middleware ordering, nested store calls and response DTO fields.
- Prove all direct and indirect consumers cannot mutate retained canonical references.
- Inventory imported helpers and all backup-manager mutation branches, including rollback and cleanup.
- Define one transaction envelope for primary state, last-good, backup manifests/bundles, audit archives, quarantine, restore staging, displaced archives and durable outbox.
- Add failure injection at every publication/rename/fsync/cleanup/remote-ack boundary.
- Obtain Owner-approved deployment evidence before deciding process multiplicity, shared storage, filesystem semantics, service identity, cgroup containment, and actual descriptor inheritance.


### A.24 Imported-helper effect trace and outbox adapter gap

This appendix follows the imported persistence/archive helpers and receipt-outbox modules at the same exact source head. It distinguishes pure transformation logic from effectful ports and from missing production integration.

#### A.24.1 Audit and persistence helper call chain

Source review of `server/store.ts` confirms this helper chain:

- `recordAuditDurably` → `recordAudit` → `enforceAuditRetentionWithArchival` → imported `archiveOverflowAuditEntries`.
- `recordAudit` then invokes `persistToDisk`.
- `persistToDisk` serializes the state snapshot, writes primary state and `.last-good` through imported `atomicWriteFile`, and on failure attempts exact-file restoration through the same atomic writer.
- `restoreStateAfterFailedPersistence` restores in-memory state and itself re-enters audit/persistence handling; it is not a pure rollback helper.
- `createPreOperationBackup` calls imported `createBackupBundle`, then records a durable audit receipt. The backup artifact can therefore be published before its separate audit commit succeeds.
- Startup migration/recovery calls `createBackupBundle` and `atomicWriteFile` before the HTTP listener is ready.

**Effect conclusion:** a single store-state write is not the full transaction. Audit archive publication, backup bundle/manifest publication, primary state, last-good, and rollback/diagnostic persistence are separate effect surfaces. The caller must preserve an explicit operation receipt and reconcile orphaned artifacts after partial failure. A lock that protects only the primary state file does not serialize every effect.

#### A.24.2 Receipt outbox pure logic and drainer orchestration

Exact source modules:
- `server/receiptArchive/receiptOutbox.ts` blob `a4caa0151291951ccb7842ac6f91add01415df9c`.
- `server/receiptArchive/nativeReceiptOutboxDrainer.ts` blob `c87de91ac8c7abfdfe20a5f37c77dd9683adfd22`.

Observed properties:

1. The pure outbox module validates bounded entries (maximum 512), transaction identity, actor, fingerprint, base revision, endpoint, method, canonical timestamp and outcome.
2. Enqueue is idempotent only for the same transaction identity; identity conflicts and capacity overflow fail closed.
3. Listing returns copied entry objects; archive conversion returns a separate record.
4. Acknowledgement requires exact archive receipt readback, computes a SHA-256 receipt digest, and returns a new outbox plus acknowledgement record.
5. The drainer revalidates the authoritative receipt ledger, re-reads pending state before each append, appends idempotently, independently reads the archive record back, and only then calls an injected atomic acknowledgement-commit port.
6. The persistence port contract explicitly requires compare-and-commit of pending entry removal plus acknowledgement evidence in one durable commit. It must not be implemented as separate writes.
7. The drainer's `tail` promise serializes calls only within one JavaScript drainer instance. It is not a cross-process mutex or a substitute for the shared native writer gate.
8. The drainer explicitly does not load a native addon, open filesystem paths, start a service, or mutate `RecursiveEarthStore`. Archive and persistence ports must be supplied by a separately qualified adapter.

**Integration gap:** these modules define a strong pure protocol and an injected orchestration boundary, but this source review does not establish a production archive port, production persistence adapter, service lifecycle, cross-process scheduling, or a committed outbox state transition in the canonical store. Do not describe the drainer as deployed or active.

#### A.24.3 Required outbox acceptance matrix

The adapter and drainer qualification must inject failures at every boundary:

| Boundary | Required expected result |
|---|---|
| Before local transaction commit | Neither authoritative receipt nor pending outbox entry appears. |
| Local commit succeeds, response is lost | Retry finds same transaction identity and does not duplicate the domain operation. |
| Outbox capacity reached | Domain transaction fails before commit or records a separately specified durable deferred-delivery state; never silently drops the receipt. |
| Archive append fails before publication | Pending entry remains; retry is safe. |
| Archive append publishes but acknowledgement is lost | Pending entry remains; retry append returns replay; independent readback validates exact identity. |
| Archive readback missing or mismatched | Pending entry remains; no acknowledgement commit. |
| Crash after readback, before acknowledgement commit | Pending entry remains; replay/readback on restart is idempotent. |
| Acknowledgement compare-and-commit conflict | Do not remove a changed entry; reconcile from a fresh authoritative snapshot. |
| Acknowledgement commit succeeds, response is lost | Retry recognizes exact durable acknowledgement evidence and returns already-committed; no duplicate removal. |
| Two drainers in one process | Instance serialization and persistence compare-and-commit prevent conflicting acknowledgement. |
| Two independent processes | Shared native writer gate or database transaction serializes acknowledgement; in-memory promise tail is insufficient. |
| Archive service unavailable/restarted | Local committed receipt and pending outbox survive; service restart cannot erase or prematurely acknowledge them. |
| Disk full, fsync/rename/close error | Preserve pending receipt or mark ownership/durability unknown and fail closed; do not report successful acknowledgement. |
| Remote provider timeout after remote commit | Retry uses stable idempotency identity and verifies remote readback before acknowledging. |

#### A.24.4 Acceptance boundary and status

- Pure outbox transformations: source-present; this appendix does not claim independent execution or new test results.
- Drainer orchestration: source-present with injected ports and instance-local serialization.
- Canonical store integration: not established by this review.
- Production archive/persistence adapters: not established.
- Cross-process drainer coordination: not established.
- Owner-approved deployment, filesystem, service identity and process-tree evidence: still absent.

LOCK-06 remains OPEN. The next safe implementation scope is isolated adapter contract tests and failure-injection tests using temporary test directories and fake archive/persistence ports. Do not connect the adapter to production store paths, Supabase, deployment, or permissions without explicit Owner authorization.


### A.25 Atomic filesystem helper error classification and archive publication boundaries

This appendix extends the imported-helper review against exact PR head `38fa73a1cf1c2ef60423001804b2dc095b4de0c2`. It records source observations and remediation requirements; it does not change production filesystem behavior.

#### A.25.1 `atomicWriteFile` durability and descriptor-error classification

Source: `server/backupManager.ts`, `atomicWriteFile` and `hashFileSha256Sync`.

Observed sequence:
1. Create the parent directory by path.
2. Create a same-directory temporary file with mode `0600`.
3. Loop writes until the complete buffer is written.
4. `fsync` and close the temporary file.
5. Rename the temporary file over the target path.
6. Open the parent directory, attempt directory `fsync`, then close the directory descriptor.
7. On failure, attempt to close the temporary descriptor and remove the temporary pathname; cleanup close/unlink errors are suppressed.

**Review finding — ambiguous directory-sync outcome is collapsed into success for a broad error set.** The `try/catch` around parent-directory open, `fsync`, and close treats `EINVAL`, `ENOTSUP`, `EOPNOTSUPP`, `EBADF`, and `EISDIR` as unsupported directory-sync behavior. Because the catch covers both `fsync` and the `finally` close, it does not distinguish a platform-declared unsupported directory `fsync` from an invalid-descriptor or close failure. In particular, `EBADF` is not safe to classify as an unsupported-platform result without phase-specific evidence. The function can return normally after the target rename even though the directory-descriptor close reported an error.

**Required fix/solution:** split directory open, directory `fsync`, and directory close into separately classified phases. Suppress only narrowly documented unsupported-`fsync` errors for an explicitly qualified host/filesystem profile. Never suppress a directory-descriptor close error or invalid-descriptor result as an unsupported `fsync`. After rename, any unqualified directory-sync/close error must return an explicit publication-uncertain result (or throw a typed error carrying the target identity and expected digest); callers must reconcile the target by independent readback and must not report a proven durable commit solely because rename returned.

The temporary-file cleanup path also suppresses a close error after an earlier failure. Preserve the original failure, but attach the cleanup failure to a structured diagnostic and keep the operation classified as failed/uncertain; do not claim the descriptor was safely closed. This helper is path-based and does not itself pin/validate the full parent-directory chain with a directory-fd capability. Its use therefore still depends on an externally protected directory tree; production-grade hostile-ancestor protection is not established by this helper.

#### A.25.2 Backup bundle publication is a multi-object protocol

`createBackupBundle` writes the compressed archive, writes a manifest, independently verifies the pair, updates the manifest with verification data, verifies again, and only then prunes old backups.

This ordering correctly defers retention until after verification, but the archive and manifest are separate atomic replacements. A crash or error between them can leave an unreferenced archive, an incomplete manifest, or a manifest whose publication outcome is uncertain. The current helper does not return a durable transaction receipt for the pair or perform a startup orphan reconciliation in this function.

**Required acceptance:** inject termination/failure after archive rename, before manifest creation, after initial manifest rename, after verification, after verified-manifest rename, and before/after retention. Recovery must classify each pair by ID, hashes and verification evidence; never prune a previously valid recovery point while a new pair is indeterminate. Retention cleanup errors need a durable reconciliation record rather than silent disappearance from the caller's view.

#### A.25.3 Audit archive chunk/index publication is not one atomic operation

`archiveOverflowAuditEntries` writes a uniquely named chunk, verifies its hash and entry count by readback, then writes the index and verifies the index hash. The index is the discoverability/reference surface for committed chunks.

If chunk publication succeeds but index publication fails before its rename, the chunk can remain orphaned. A retry deduplicates against chunk IDs found in the existing index's recent chunks, not against all unreferenced chunks; the same overflow entries can therefore be published again in a new chunk. This is an orphan/replay reconciliation gap, not proof of lost active audit entries. The caller must not truncate active audit state unless the archive helper returns a verified success.

**Required fix/solution:** assign a stable archive operation identity to each overflow batch; persist a prepare/commit receipt or journal; reconcile orphan chunks before retry; and make index publication plus active-state trimming one recoverable transaction. Tests must prove that repeated retries after every chunk/index write, rename, readback, and directory-sync failure create exactly one logically committed archive batch and preserve active entries until commit is proven.

#### A.25.4 Isolated test additions and exact-head evidence

At this head, `tests/nativeReceiptOutboxDrainer.test.ts` adds two isolated fake-port cases:
- archive append fails before publication: the pending receipt remains, no acknowledgement commit occurs, and retry succeeds;
- acknowledgement persistence commits its durable removal/evidence but the response is lost: a newly constructed drainer reads the reconstructed durable snapshot, performs no duplicate append, and leaves the durable acknowledgement authoritative.

Exact-head application workflow `49963556353` passed all four jobs. Its persistence/authorization test job `154004379034` reports **364 tests, 364 passed, 0 failed, 0 skipped**, including both new cases. Exact-head native workflow `49963556392` passed native descriptor core **44/44** and systemd isolation **10/10**. These results qualify the test suite and native harnesses only; the fake persistence port is not a production adapter, and the tests do not establish cross-process store integration.

#### A.25.5 Disposition and next proof

- `atomicWriteFile` phase/error classification: **OPEN — remediation required**.
- Parent-directory capability pinning for this helper: **OPEN — host/path threat model and adapter migration required**.
- Backup archive/manifest orphan reconciliation: **OPEN**.
- Audit chunk/index retry idempotency and active-state transaction: **OPEN**.
- Receipt-outbox fake-port append and lost-ack retry cases: **implemented in test file; exact-head application CI passed**.
- Production archive/persistence adapter, canonical store integration, shared cross-process writer gate, service lifecycle and Owner-approved deployment evidence: **not established**.
- LOCK-06 remains **OPEN**. No production source, data, database, permission, deployment, merge or release change is authorized by this appendix.


## A.26 Exact-head atomic directory-sync/close characterization (2026-12-17)

Source head: `1c18633c87e80c571da6dd8201b98b302b3dbdf2`.
PR #233 remains OPEN / DRAFT / UNMERGED.

Two isolated tests were added to `tests/backupManagerIntegrity.test.ts`:

- AT-134 injects `EBADF` from parent-directory `fsyncSync` after the file rename. The current `atomicWriteFile` returns normally and the target contains the newly published bytes.
- AT-135 allows the real parent-directory `closeSync` to close the descriptor, then injects `EBADF`. The current `atomicWriteFile` returns normally and the target contains the newly published bytes.

These are characterization tests, not remediation. They demonstrate that the helper currently suppresses both error classes through the broad unsupported-directory-sync catch. They do not establish whether a real platform's close error leaves a descriptor open, nor prove durable directory-entry persistence.

Exact-head application workflow run `49964941125`:
- Production build: passed.
- Server/test TypeScript validation: passed.
- Canonical application/server TypeScript validation: passed.
- Persistence/authorization: 368 passed, 0 failed, 0 skipped.
- AT-134 and AT-135 both passed as reproductions.

Exact-head native workflow run `49964941119`:
- Native descriptor core: passed.
- systemd isolation: passed.

No production helper, store, backup format, audit format, database, permission, deployment, merge or release change was made by this test commit.

Disposition:
- Directory open/fsync/close must be split into separately classified phases.
- Only explicitly qualified unsupported directory-fsync errors may be tolerated.
- Directory close errors and invalid-descriptor errors must not be suppressed as unsupported fsync.
- Any post-rename error must surface publication uncertainty and require independent target readback against expected identity/digest.
- Temporary-file cleanup failures must be retained as structured diagnostics without replacing the original error.
- AT-134/135 are regression characterizations only; helper remediation remains OPEN.
- LOCK-06 remains OPEN; test harnesses do not prove production supervisor-to-writer-gate integration.


## A.27 Current-head atomic-write caller and diagnostic-consumption audit (2026-12-17)

Source head reviewed: `f6620bed303b29cb102ae29760a96d4bab2840fb`.
File blob: `server/backupManager.ts` `b77651b294643c0b69fa70711e1a765f989a2a8b`.
Test blob: `tests/backupManagerIntegrity.test.ts` was reviewed at the same source head.
PR #233 remains OPEN / DRAFT / UNMERGED.

### A.27.1 Exact caller inventory

A literal source scan of the 2,000-line `server/backupManager.ts` found 14 textual occurrences of `atomicWriteFile(): the exported function declaration and 13 call expressions:

| Line at reviewed head | Caller purpose | Immediate follow-up |
|---:|---|---|
| 372 | Corrupt-state cross-mount quarantine fallback | Unlink original after fallback write returns; no result object captured |
| 383 | Quarantine metadata sidecar | No result object captured |
| 494 | Backup compressed archive | Separate manifest publication follows; no result object captured |
| 495 | Initial backup manifest | Read-back verifier follows; no result object captured |
| 508 | Verified backup manifest replacement | Independent post-publication verifier follows; no result object captured |
| 731 | Restore staging file | Immediate readback/parse/hash check; no result object captured |
| 841 | Backup verification metadata update | Inside best-effort catch; failure is intentionally not propagated to report return |
| 1454 | Staged decrypted state | Staging metadata publication follows; no result object captured |
| 1456 | Staging metadata sidecar | No result object captured |
| 1786 | Audit overflow chunk | Immediate SHA readback; index publication follows |
| 1817 | Audit archive index | Immediate SHA readback |
| 1961 | Displaced-checkpoint archive | Immediate SHA readback |
| 1990 | Displaced-checkpoint manifest | Returns success after publication; no result object captured |

At this reviewed head, none of the 13 call expressions assigns, inspects, logs, persists, or returns the `AtomicWriteFileResult`. In particular, the optional `directoryCloseDiagnostic` is therefore discarded by every caller. A successful directory fsync followed by a close error is currently represented as a successful return carrying a diagnostic that no caller consumes.

This is a caller-observation finding, not proof that every operation loses its primary bytes: several paths perform independent readback, and some later failures throw or are caught. Readback proves the observed file contents at that moment; it does not independently prove directory-entry durability across power loss.

### A.27.2 Current helper classification and remaining ambiguity

The current helper now distinguishes:
- parent-directory open failure: `COMMIT_UNCERTAIN / directory-open`;
- parent-directory fsync failure: `COMMIT_UNCERTAIN / directory-fsync`;
- explicitly classified unsupported fsync error: `COMMIT_UNCERTAIN / directory-fsync-unsupported`;
- successful directory fsync followed by close failure: published result with a structured `directoryCloseDiagnostic`.

The current `AtomicWriteCommitUncertainError` carries the target pathname, phase and cause, but does not carry a stable caller operation ID or expected content digest. Its cleanup diagnostic is an in-memory `unknown` value, not a durable receipt. The helper does not independently reopen and reconcile the published target before returning/throwing. A caller that catches the error and retries without its own idempotency protocol can still duplicate a logical operation.

The unsupported-fsync classification is deliberately still uncertain: it must not be mistaken for a confirmed durable commit. Likewise, the successful-close-diagnostic result must not be silently discarded where close errors are operationally significant.

### A.27.3 Required next implementation sequence

1. Define a caller-owned, stable operation identity that remains unchanged across retries. Do not derive identity from a new random temporary filename or a retry-time timestamp.
2. Bind the operation identity to the exact expected byte length and SHA-256 digest; retain the logical artifact type and intended generation/batch range where applicable.
3. Extend the commit-uncertainty contract to carry that immutable intent, while avoiding accidental disclosure of sensitive target paths in user-facing errors.
4. Add an independent no-follow readback reconciler with explicit outcomes: `MATCHING_PUBLISHED`, `ABSENT`, `CONFLICTING_CONTENT`, `NON_REGULAR_OR_UNSAFE`, and `UNREADABLE_OR_UNCERTAIN`. Reconciliation must not mutate or overwrite an unexpected occupant.
5. Require callers to reconcile before retry or acknowledgement. A matching target is evidence of content publication, not by itself proof of directory durability; preserve the durability phase and receipt separately.
6. Make close/cleanup diagnostics observable through a bounded durable operation receipt or an explicit caller result. Do not silently ignore them, and do not allow diagnostic-write failure to mask the primary commit outcome.
7. Apply stable identity first to backup archive/manifest publication and audit chunk/index publication. Recovery must discover existing artifacts by operation identity and digest before creating another artifact.
8. Add crash/restart and concurrent-retry tests at every publication boundary, including lost response after commit, conflicting target replacement, unreadable readback, and diagnostic persistence failure.

### A.27.4 Acceptance and current disposition

Required acceptance:
- Repeating the same logical operation after every injected boundary produces at most one committed logical artifact.
- A matching readback is never upgraded to durable commit without the required directory barrier or an explicit platform-specific durability qualification.
- Conflicting or unsafe occupants are retained and surfaced; they are never overwritten or deleted as automatic cleanup.
- No backup retention or active-audit truncation occurs while the operation outcome is unresolved.
- Close and cleanup diagnostics remain inspectable after process restart, or the operation is explicitly marked indeterminate.
- Two independent processes retrying the same stable operation identity converge on one authoritative result.

Disposition:
- Current helper phase separation: present in source; exact-head application and native workflows passed.
- Caller consumption of close diagnostics: OPEN; all 13 call expressions ignore the returned result.
- Stable operation identity and expected digest on uncertainty: OPEN.
- Independent readback reconciliation before retry: OPEN.
- Backup archive/manifest and audit chunk/index exactly-once logical recovery: OPEN.
- Parent-directory pathname anchoring in this helper: OPEN.
- LOCK-06 production supervisor/writer-gate integration: OPEN.
- No production integration, database, permission, protected-record, descendant, RECOIN, deployment, merge or release change was made by this source audit.


## A.28 Exact-head AT-145 verification and caller-identity follow-up (2026-12-17)

Reviewed exact PR head: `7834d34537cbf5a5cbd3a7cac83272e311fba3a3`.
PR #233 remains OPEN / DRAFT / UNMERGED.

### A.28.1 Exact-head CI

Application workflow `49972869752` completed SUCCESS on this exact head:
- Persistence and authorization tests: **379 passed, 0 failed, 0 skipped**.
- AT-140 through AT-145 each appears as an individual passing test in the job log.
- Server/test TypeScript validation: passed.
- Production build: passed.
- Canonical application/server lint and TypeScript validation: passed.

Native Linux descriptor workflow `49972869714` completed SUCCESS on this exact head:
- `native-dirfd-core`: passed.
- `systemd-isolation`: passed.
- The job steps include descriptor-relative lifecycle/failure boundaries, cleanup isolation and crash recovery, deterministic syscall faults, Node-API capability qualification, native stable-inode writer lock, inherited-lock process-tree containment, synthetic transaction/recovery, archive orphan inventory/quarantine journal and restore matrix, and real systemd service-identity/socket-activation/restart qualification.

These are CI results for isolated helpers, synthetic transaction models and disposable Linux/systemd qualification. They are not proof of production Recursive Earth writer-gate, native addon, archive service, or supervisor integration. The native test output itself explicitly demonstrates a basename-unlink identity limitation; do not claim inode-bound unlink from the current name-based API.

### A.28.2 Current source identity map

At this exact source head, a fresh literal scan found:
- `server/backupManager.ts`: 14 textual occurrences of `atomicWriteFile` (one declaration, 13 call expressions).
- `server/store.ts`: seven direct `atomicWriteFile` call expressions.

The 13 backup-manager call expressions remain unchecked by their callers: quarantine fallback/metadata, backup archive and manifest stages, isolated verification reconstruction, verification metadata, encrypted restore staging, audit chunk/index, and displaced-checkpoint archive/manifest. The seven store call expressions cover startup last-good initialization, rollback restoration, primary and last-good persistence, encrypted-restore promotion, and encrypted-restore rollback. None of these callsites currently captures or consumes the returned `AtomicWriteFileResult`; therefore `directoryCloseDiagnostic` is still not surfaced or durably retained by these callers.

### A.28.3 Stable identity remains an unresolved caller contract

Source review confirms that `createBackupBundle()` currently generates its backup ID internally from a timestamp plus random suffix. The caller-provided `preOperationAction` is a descriptive action label, not a unique retry-stable operation key. A new invocation can therefore produce a new backup artifact identity for the same logical retry.

Likewise, `archiveOverflowAuditEntries()` generates each chunk ID from a timestamp plus random suffix. It deduplicates entries against recent chunks already referenced by the index, but does not first reconcile an unindexed orphan chunk by a stable batch identity and digest. AT-132 and AT-133 remain intentional reproductions of those duplicate-orphan retry behaviors, not remediation tests.

The store's `persistToDisk()` does not accept a caller-owned operation identity. Its primary and `.last-good` writes are a multi-file transaction with rollback; assigning unrelated random IDs inside the atomic helper would not make the pair one recoverable logical commit. Encrypted-restore promotion/rollback and startup repair also need distinct transaction identities and explicit phase semantics.

A safe integration must first introduce operation identity at the actual logical intent boundary (backup request, audit overflow batch, state mutation/restore transaction), persist or otherwise recover that identity across process restart, and bind it to exact bytes/generation/range. It must not infer identity from retry-time timestamps, random backup IDs, temporary names, or broad action labels. For state persistence, the identity must cover the primary plus shadow-file transaction rather than treating each file rename as an independent business operation.

### A.28.4 Required next steps and disposition

1. Map all backup-manager callers in `server/store.ts` to their durable business intent and identify which existing event/transaction identifiers are genuinely stable across restart.
2. Define a versioned, bounded operation-receipt/journal schema for backup pair publication, audit batch publication, and primary/.last-good state commit. Preserve separate per-file publication phases under one logical operation.
3. Add explicit caller APIs that require a stable identity where exactly-once retry is promised; reject missing identity rather than synthesizing a misleading one.
4. Reconcile matching, absent, conflicting, unsafe and unreadable artifacts before any retry or acknowledgement. Preserve the original commit durability phase and never overwrite unexpected occupants.
5. Capture close/cleanup diagnostics in the same durable receipt or return an explicit structured diagnostic to a caller that persists it. A diagnostic-write failure must not mask the original publication outcome.
6. Add process-kill/restart and independent-process concurrent-retry tests for backup archive then manifest, audit chunk then index, primary then .last-good, and rollback/restore boundaries.

Disposition:
- AT-145 intent retention on directory-fsync uncertainty: **implemented and exact-head tested**.
- Exact-head application tests: **379/379 passed**.
- Exact-head native and disposable systemd workflows: **both passed**.
- Caller-owned stable identity: **OPEN; not integrated**.
- Reconciliation-before-retry: **OPEN; helper exists but callers do not invoke it**.
- Backup archive/manifest orphan recovery: **OPEN; AT-132 remains a reproducer**.
- Audit chunk/index orphan recovery: **OPEN; AT-133 remains a reproducer**.
- Durable close-diagnostic consumption: **OPEN; all 20 direct call expressions across backupManager.ts and store.ts ignore the result**.
- Production supervisor/writer-gate and production archive-service integration: **OPEN**.
- No merge, deployment, production, database, permission, protected-record, descendant, RECOIN financial, or release change was made by this appendix.


## A.29 Caller-owned operation identity — source mapping and design decision (2026-12-17)

Reviewed exact PR source head: `816d4c21e79b701df361d59f30abfca3adc518b1`.
This is a source/documentation review only. No application implementation, data migration, service integration or production configuration changed.

### A.29.1 Existing identifiers: what is and is not retry-stable

**Pre-operation backup callers.** The current branch has ten operational `createPreOperationBackup()` callsites. The helper calls `createBackupBundle()`, which constructs each backup ID from the current timestamp and a random suffix. The supplied `preOperationAction` is descriptive text. Examples include Owner claim, user provisioning/governance, policy update, sector update, Supabase hydration, checkpoint restore, RECOIN policy update, creation-lifecycle update and encrypted-import restore. Some descriptions include a target email, sector code, checkpoint ID or source ID, but none is a unique invocation identity: the same operation can legitimately be retried or repeated, and two distinct invocations can have the same description. The ten callers check for a null backup result and abort their protected mutation, but this does not make the artifact ID stable across retries.

**Manual backup.** `createManualBackup()` similarly calls `createBackupBundle()` without an operation key. The optional note is user-authored descriptive text, not a uniqueness or idempotency contract. A repeated click/request can publish another bundle.

**Audit overflow.** `recordAudit()` assigns a fresh `crypto.randomUUID()` and timestamp when constructing an audit entry. `archiveOverflowAuditEntries()` deduplicates entry IDs against recent chunks already referenced by `audit-index.json`, then creates a new timestamp/random chunk ID. It writes and verifies the chunk before writing/verifying the index. If the process stops after the chunk publication but before index publication, the chunk is an orphan not discoverable through the index; the current retry path does not scan and reconcile orphan chunks by a durable batch key and digest. Entry IDs help deduplicate only when the same entry objects are retried; they do not independently identify the original business request after a restart that reconstructs the audit event.

**Existing durable offline request receipts.** The offline mutation flow is the one clear existing precedent for caller-supplied logical identity: it uses `transaction_id` (falling back to the mutation ID), rejects duplicate IDs within a submitted batch, binds the ID to actor plus a canonical request fingerprint, and stores an authoritative `offline_tx_receipts` record alongside the state mutation before `persistToDisk()`. The receipt ledger is documented as untruncated. This is useful evidence for the required semantics, but it is scoped to offline mutations. It is not a generic backup, audit-batch or state-transaction ID, and its current persistence path still writes primary and `.last-good` separately with rollback. Do not reuse an offline transaction ID for an unrelated side effect or treat the existing receipt as proof that the two-file state transaction is production-atomic.

**State and restore transactions.** `persistToDisk()` accepts a target state and limited options, but no caller-owned logical operation identity. It serializes the state, publishes the primary file and then the `.last-good` mirror; on failure it attempts exact-file rollback. Startup migration/recovery, encrypted-restore promotion/rollback and ordinary mutations have different intent and phase semantics. Per-file random helper IDs would not identify the logical multi-file commit. A resource ID (for example checkpoint ID) identifies an object, not one invocation; it cannot safely serve as a retry key for repeated legitimate operations.

### A.29.2 Required identity contract

The operation key must originate before the first durable side effect, at the request/command boundary that owns the logical intent. The API must distinguish:
- a retry of the same request, which must carry the same key and same canonical request fingerprint; and
- a new intentional request, which must carry a new key even if actor, target and payload happen to match.

The key must be caller-owned or allocated once by a trusted ingress coordinator and durably recorded before backup/archive/state publication begins. A key created inside `createBackupBundle()`, `recordAudit()`, `archiveOverflowAuditEntries()` or `persistToDisk()` is too late to survive a lost response before the caller can learn it.

A versioned operation intent should bind at minimum: namespace/operation kind, opaque operation ID, actor/principal identity, canonical request fingerprint, expected state generation or audit range where applicable, exact artifact role, exact byte count and SHA-256 for each prepared payload, and creation/phase timestamps. It must be bounded, validated, append-only or compare-and-commit protected, and recoverable after process restart. Do not include credentials or raw sensitive payloads in diagnostic records.

### A.29.3 Transaction-specific receipt phases

1. **Backup bundle:** one logical backup operation owns the archive and manifest pair. Persist PREPARED intent with exact archive/manifest digests and lengths; publish/reconcile archive; publish/reconcile manifest; independently verify the pair; then commit a receipt naming both artifacts and their verification results. Retention is forbidden until this receipt is resolved. A matching archive without a manifest is an incomplete phase, not a second backup request.
2. **Audit overflow:** derive a deterministic batch identity from a durable batch intent and the ordered entry identities plus canonical content digest/range. Persist PREPARED; publish/reconcile the chunk; publish/reconcile the index update using compare-and-commit against the expected prior index digest/generation; then record completion. Startup inventory must find unindexed candidate chunks and reconcile them against the intent ledger before retry or retention. Do not infer authority from filename alone or delete a conflicting orphan.
3. **Canonical state:** one logical state transaction owns primary and `.last-good` publication, audit evidence required for that commit, and any local receipt/outbox entry. Bind it to expected prior generation/digest and next generation/digest. Record per-file phases, but acknowledge COMMITTED only when the declared primary/mirror and required local evidence reconcile to the same logical generation. If rollback or readback cannot prove COMMITTED or NOT_COMMITTED, mark INDETERMINATE and keep writer admission closed.
4. **Restore/recovery:** use a distinct restore operation ID, source artifact digest, target generation and explicit phases (PREPARED, RESTORE_DECIDED, PRIMARY_PUBLISHED, MIRROR_PUBLISHED, VERIFIED, or ABORTED/INDETERMINATE). Do not reuse the checkpoint ID or backup ID as the restore invocation key.

The receipt journal itself is a durability-critical artifact. Its framing, bounded growth/compaction, checksum chain, directory anchoring, sync semantics, corruption behavior, and recovery rules must be specified and tested before relying on it as the authority for another transaction. A receipt-write failure must not overwrite or obscure the original artifact publication outcome.

### A.29.4 Required tests and implementation order

- Same operation ID + same fingerprint after response loss returns the same authoritative result and creates no duplicate bundle/chunk/state generation.
- Same operation ID + different actor or fingerprint is a conflict and performs no mutation.
- New operation ID + identical payload is a distinct intentional operation.
- Kill/restart after every backup archive/manifest, audit chunk/index, primary/mirror and restore phase; reconcile without duplicate logical publication or silent loss.
- Two independent processes concurrently submit the same operation ID; one logical commit wins and the other returns the same receipt after reconciliation.
- Inject matching, absent, conflicting, unsafe and unreadable targets; directory fsync unsupported/failure; file and directory close failures; receipt journal failure; rollback failure; and lost acknowledgement after successful publication.
- Audit batch replay must detect an unindexed orphan by intent/digest without truncating active audit state before the index and receipt are resolved.
- Verify receipt bounds, corruption fail-closed behavior, restart recovery, compaction and concurrent compare-and-commit.
- Verify no business-level retry occurs while an operation is INDETERMINATE.

Recommended sequence: (1) define the ingress idempotency contract and identify which public operations can accept stable request IDs; (2) specify and test the durable intent/receipt journal independently; (3) plumb the identity through backup and audit helpers without changing current production callers; (4) add transaction-level coordinator semantics for primary/mirror and restore; (5) only then consider caller migration and LOCK-06 production integration under separate Owner approval.

### A.29.5 Disposition

- Ten pre-operation backup callsites: mapped; no existing invocation-stable key established by this source pass.
- Manual backup: no stable request key in the current store API.
- Audit entry UUIDs: stable only for the in-memory entry instance; not a restart-stable business-request key by themselves.
- Audit chunk identity: timestamp/random; orphan-by-intent reconciliation remains OPEN.
- Offline mutation transaction ID/receipt: existing scoped precedent; not a general transaction coordinator.
- Primary/.last-good logical transaction ID and durable receipt: OPEN.
- Durable receipt-journal format and lifecycle: OPEN; design contract required before implementation.
- Close/cleanup diagnostic consumption: OPEN; all 20 direct atomic-write call expressions still ignore returned results.
- LOCK-06 complete mediation and production supervisor/writer-gate integration: OPEN.
- No production code, database, permissions, protected records, descendants, RECOIN financial operations, deployment, merge or release change was made.


## A.30 Request-ingress identity gap — route source scan (2026-12-17)

Reviewed `server.ts` and the `OfflineMutation` type at exact branch head `8f91ef05577fa85f1bf2de32b25050f98b47efdb`.

A literal scan of the current `server.ts` source found no references to `Idempotency-Key`, `idempotencyKey`, `transaction_id`, `request_id`, `requestId` or `x-request-id`. This does not prove that an upstream proxy or deployment layer cannot add a request identifier; it establishes that the inspected application entrypoint does not currently expose an evident generic request-idempotency contract through those names.

The `OfflineMutation` type has an optional `transaction_id`, but it is a queued client mutation identity, not a generic authenticated HTTP request key. The store's offline reconciliation path binds it to actor and canonical request fingerprint and persists its receipt with the state mutation. Do not assume ordinary HTTP writes, pre-operation backups, manual backups, audit retention or restore operations inherit this protection.

Required ingress design:
- Define an explicit, bounded idempotency-key contract for operations that promise retry-safe semantics. Scope keys by authenticated principal and operation namespace; do not trust a client-supplied key without authorization and fingerprint validation.
- Preserve the same key across transport retries and lost responses. A genuinely new intentional request must use a new key.
- Bind key to a canonical fingerprint of method, normalized route/operation, relevant target, actor and payload; reject key reuse with a different fingerprint.
- Allocate/persist the intent before the first backup/archive/state side effect. If the request reaches the store without a valid key for an operation that requires idempotency, fail closed rather than synthesize a new retry key internally.
- Ensure key and receipt are carried through route → store command → backup/audit/state coordinator without allowing callers to select arbitrary filesystem paths or transaction phases.
- Add route-level tests for duplicate requests, changed-payload key reuse, concurrent requests, response loss after commit, process restart and authenticated-principal scoping.

Disposition:
- Generic request idempotency in inspected `server.ts`: **not found by literal source scan; upstream infrastructure remains unverified**.
- Offline mutation idempotency: **present but scoped to queued offline transactions**.
- Backup/audit/state command propagation: **OPEN**.
- No route, application implementation, deployment, proxy configuration or production behavior changed.


## A.31 Native reader-lease initialization race — exact-head verification (2026-12-17)

Reviewed commit `b6f26ae6423e4dd0022cb20e2cb776f6cea21d34` and exact source for:
- `tests/native/native_receipt_reader_writer_fence_test.cjs`
- `tests/helpers/nativeReceiptArchive.cjs`

The new test adds a deterministic hook after a reader lease directory is created but before `owner.json` is created. It holds that initialization phase, starts a concurrent writer, checks that the writer has not completed while the lease is incomplete, releases the reader, and then awaits successful completion of both reader and writer. This exercises the initialization window rather than relying only on process scheduling to produce it.

Exact commit CI:
- Application workflow run `50013910004`: all four jobs completed successfully — server/test TypeScript validation, persistence/authorization tests, canonical application/server TypeScript validation, and production build.
- Persistence/authorization test log: **379 passed, 0 failed, 0 skipped**.
- Native Linux descriptor workflow run `50013910078`: `native-dirfd-core` and `systemd-isolation` completed successfully.
- Native core logs include successful reader/writer lease fencing, process serialization, kernel lock release, crash/recovery and receipt archive qualification.
- systemd logs include successful dedicated service UID, socket activation, ACL, peer UID rejection, stop/restart replay and cgroup teardown qualification.

Scope qualification:
- The new test is for `withNativeReadLease` / `withNativeWriterLock` in the isolated `nativeReceiptArchive.cjs` helper. It does not demonstrate that the production Recursive Earth store, backup manager, audit archive, or production supervisor routes all writes through this helper.
- The test uses an injected `afterLeaseDirectoryCreate` hook to control the race window. The 60 ms assertion window is a test synchronization check; the subsequent awaited writer result ensures an early writer failure is not silently accepted.
- CI success does not establish deployment, production activation, data migration, or Owner authorization to enable the gate.

Disposition:
- Reader lease initialization race in isolated helper: **TESTED / CI PASS at this exact head**.
- Production writer-gate complete mediation: **OPEN**.
- Durable caller-owned backup/audit/state operation IDs and transaction receipts: **OPEN**.
- Durable consumption of atomic-write close/cleanup diagnostics: **OPEN**.
- No production, database, permissions, protected records, descendants, RECOIN financial operations, deployment, merge or release change was made.


## A.32 Caller-owned idempotency and receipt-journal boundary — source audit and design gate (2026-12-17)

Rechecked the live PR head `4b310a05c6f094775b434b1096ff4b5ec9d35c0d` against the exact source blobs for `server.ts`, `server/store.ts`, and `server/backupManager.ts`. This is a source audit and design contract, not an implementation claim.

### Current source disposition

- A literal scan of `server.ts` found no generic `Idempotency-Key`, `idempotencyKey`, `request_id`, `requestId`, or `x-request-id` ingress contract. This does not establish whether a reverse proxy supplies metadata; no such upstream guarantee was verified.
- `server.ts` does have an authenticated request context populated by `requireAuth`, including the internal user and session/provider context. That verified context is the authority for principal scoping; a body/header value must never be treated as an authenticated actor.
- `OfflineMutation.transaction_id` and its persisted receipt path remain a scoped precedent for queued offline mutations, not a generic receipt for authenticated HTTP commands, backup creation, audit overflow, restore, or state persistence.
- `server/store.ts` contains seven `atomicWriteFile(` call expressions in the inspected source snapshot and 71 `persistToDisk(` occurrences. The primary and `.last-good` writes remain separate atomic-file publications with rollback logic; no shared logical-operation receipt is passed to those calls.
- `server/backupManager.ts` contains 14 textual `atomicWriteFile(` occurrences (the declaration plus 13 call expressions). `reconcileAtomicWrite` is defined, but the inspected call sites do not invoke it. The helper's presence is not caller recovery.
- Existing native archive/quarantine journals and synthetic transaction journals are valuable isolated qualification artifacts. They do not automatically provide a shared authenticated operation identity or receipt for production store/backup/audit callers.

### Required ingress contract

1. After authentication, derive the principal only from the server-verified context: identity-provider namespace plus stable internal principal ID. Do not key by bearer token, session token, email text, client IP, or untrusted body actor.
2. Accept a bounded opaque idempotency key only for explicitly enumerated retry-safe commands. Draft limit: 1–128 printable ASCII characters from a strict allowlist; reject empty, oversized, malformed, or duplicate header values. Do not silently mint a new key for a retried request.
3. Scope uniqueness by `(principal, operation_namespace, idempotency_key)`. The operation namespace is a server-owned constant, not a client-selected path or filesystem name.
4. Compute a versioned canonical fingerprint over the effective method, normalized route/command, target resource, authenticated principal, and validated semantic payload. Exclude volatile transport fields and secrets. Persist the canonicalization version with the fingerprint.
5. Same scope + same fingerprint returns or waits for the one existing operation and ultimately replays its durable receipt. Same scope + different fingerprint is a conflict; it must not execute.
6. Concurrent same-key requests must serialize at the durable intent boundary. The winning request persists intent before its first externally visible side effect. A process restart must recover the same identity and phase; a lost HTTP response must not create a second operation.
7. Propagate a typed, immutable operation context from route → store command → domain coordinator. Lower layers may not replace its ID, principal, namespace, or fingerprint. Operations without an explicit retry-safe contract must not be advertised as idempotent.

### Durable journal and receipt contract

The journal is a bounded, append-only or safely compacted record stream in a trusted private directory. Each record is versioned and length-bounded, has a checksum over canonical bytes, and links to the previous record/checkpoint. A torn, reordered, oversized, checksum-invalid, or unsupported record must fail closed; recovery must not guess or truncate evidence silently.

Minimum intent fields: schema version, operation ID, principal namespace/ID, operation namespace, idempotency key digest (not a secret), canonicalization version, request fingerprint, expected prior generation, intended next generation, artifact roles, exact byte lengths and SHA-256 digests, and phase. Record phase transitions monotonically:

- `ACCEPTED`: authenticated key/fingerprint reserved; no side effect has started.
- `PREPARED`: exact intended artifacts and prior/next generations are durable.
- `COMMIT_DECIDED`: the operation must be recovered forward; never blindly replay business logic.
- `COMMITTED`: all required artifact roles and directory durability barriers are confirmed; durable response receipt is available for replay.
- `ABORTED`: only when evidence proves no committed side effect remains.
- `INDETERMINATE`: conflicting, unreadable, or unconfirmed state; close writer admission pending Owner-safe recovery.

Same-key/same-fingerprint retries must resolve to the same operation and receipt. Same-key/different-fingerprint retries must conflict. A new key with identical payload is a distinct intentional operation. A receipt must bind the final result, artifact digests/generation and diagnostic status; do not store credentials or bearer tokens.

### Domain-specific recovery obligations

- **Backup archive + manifest:** allocate one operation ID at backup-request ingress; bind archive and manifest as separate artifact roles under one logical backup intent. Recovery inventories both indexed and unindexed artifacts, verifies exact bytes and manifest binding, and either completes the same operation or quarantines ambiguity. Retention cannot run until the pair is durably verified and its receipt is committed.
- **Audit overflow chunk + index:** allocate one durable batch intent from the ordered source-entry identities and canonical batch digest before publishing a chunk. Reconcile an already-published chunk against that exact intent before retrying. Inventory unindexed orphan chunks before creating a replacement or applying retention. Index advancement and receipt completion must be one recoverable logical decision.
- **Primary + `.last-good`:** allocate one state-operation ID and generation transition for both files. The journal must describe both exact byte digests and roles. Recovery follows the durable decision (rollback before decision; roll forward after decision) under the same exclusive writer/recovery gate. If either role cannot be classified safely, mark the operation `INDETERMINATE` and block successor writers; independent random per-file IDs are not a transaction.
- **Restore:** use a new restore-operation ID, source artifact digest, target generation and explicit restore phases. A backup/checkpoint object ID identifies a source object, not a restore invocation.

### Atomic-write diagnostics and test gates

A successful rename followed by an unconfirmed directory barrier is `COMMIT_UNCERTAIN`, not a normal failure eligible for blind retry. Reconciliation classifies target bytes but does not itself prove directory-entry durability. A returned directory-close diagnostic must be attached to the owning operation receipt/journal; failure to persist that diagnostic must not overwrite the original publication outcome and must leave a visible recovery condition.

Before any production caller is wired, an isolated prototype must test: same-key replay; changed-fingerprint conflict; new-key/same-payload distinction; actor/namespace isolation; concurrent duplicate requests; lost response; restart at every journal and artifact boundary; torn/checksum-invalid journal; primary-only and mirror-only publication; matching, absent, conflicting, non-regular, symlink and unreadable targets; archive/manifest and chunk/index orphan inventory; fsync, close, rollback and receipt-persistence failures; bounded journal growth/compaction; and fail-closed writer admission while `INDETERMINATE`.

### Disposition and exclusions

- Generic authenticated HTTP idempotency: **NOT IMPLEMENTED / OPEN**.
- Shared durable logical-operation journal and replayable receipts for store, backup, audit and restore: **NOT IMPLEMENTED / OPEN**.
- Primary/`.last-good` shared transaction receipt: **OPEN**.
- Backup and audit orphan recovery by caller-owned stable identity: **OPEN**.
- Durable consumption of directory-close diagnostics by callers: **OPEN**.
- Existing offline-mutation, native quarantine and synthetic transaction journals remain scoped to their current test/application paths; they are not evidence that the above cross-domain contract is implemented.
- This appendix changes documentation only. No application route, store caller, backup/audit behavior, database, permission, protected record, descendant, RECOIN financial operation, deployment, merge or release was changed.


## A.33 Isolated operation-intent journal prototype — exact-head application verification (2026-12-17)

Added an isolated test helper and test suite:
- `tests/helpers/operationIntentJournal.mjs`
- `tests/operationIntentJournal.test.ts`
- Added the test file to the existing `package.json` test command.

The prototype reuses the existing synthetic stable-inode native lock helper to serialize journal operations. It is deliberately confined to `tests/helpers`; no production module imports it.

### Prototype behavior

- Authenticated principal identifier, server-owned operation namespace, opaque idempotency key and canonical request fingerprint are validated at the helper boundary. The persisted scope is a SHA-256 digest of principal + namespace + key; the raw idempotency key is not stored.
- Journal records are JSONL, bounded to 1 MiB total and 32 KiB per record, with monotonically increasing sequence numbers, previous-record digest and SHA-256 checksum over canonical record bytes.
- Each append is file-synced, closed, and followed by a directory sync. An incomplete trailing record, invalid chain, invalid checksum, oversized journal or capacity exhaustion fails closed and leaves evidence in place.
- Same scope + same fingerprint returns the existing operation and current phase/receipt. Same scope + changed fingerprint conflicts. A new key with identical payload creates a distinct operation.
- Allowed phases are monotonic: `ACCEPTED → PREPARED → COMMIT_DECIDED → COMMITTED`, with explicit `ABORTED` and `INDETERMINATE` paths. A committed operation requires a bounded receipt object.

### Exact-head application verification

Code head: `3ff33963fd4774d1997ea7e5c778d6e97692480c`.

Application workflow run `50016926416` completed successfully:
- Server and test TypeScript validation: passed.
- Canonical application and server TypeScript validation: passed.
- Production build: passed.
- Persistence and authorization tests: passed.
- The new operation-intent journal suite reported all ten test cases passing, including concurrent duplicate requests, process restart from `COMMIT_DECIDED`, torn-tail/checksum failure, and journal capacity exhaustion.

The preceding commit `3b24dd0a2bc746ed13af90f143dd703898648617` had a TypeScript validation failure in the newly added test file. The type errors were corrected in `3ff3396`; the successful workflow above is for the corrected exact head, not the failed attempt.

### Qualification limits — not production-ready

- This is a synthetic test prototype, not an authenticated HTTP ingress implementation. The helper accepts a principal string from its test caller; it does not authenticate that principal.
- The journal currently stores scope digest and request fingerprint, but not a separately queryable actor identity, canonicalization-version metadata, artifact-role digest inventory, expected generation, or full request envelope.
- The receipt is a bounded opaque object; domain-specific backup, audit, restore and primary/`.last-good` result contracts have not been integrated.
- There is no journal compaction or checkpoint rotation. Capacity exhaustion fails closed; operational lifecycle and retention remain open.
- The restart test uses a child process that exits after durable `COMMIT_DECIDED`; it does not simulate power loss, storage-controller cache loss, or a SIGKILL at every syscall boundary.
- Close/cleanup diagnostic retention and caller reconciliation of `reconcileAtomicWrite` remain open.
- The native descriptor/systemd workflow is a separate qualification suite; its completion does not turn this test helper into a production service.

Disposition:
- Isolated append/checksum/chain/idempotency prototype: **IMPLEMENTED IN TESTS / APPLICATION CI PASS**.
- Cross-process serialization: **uses existing isolated native lock helper in tests; production caller coverage not established**.
- Authenticated request ingress and stable caller-owned IDs: **OPEN**.
- Backup/audit orphan recovery and primary/`.last-good` shared transaction receipts: **OPEN**.
- Production LOCK-06 complete mediation: **OPEN**.
- No application route, production store/backup/audit caller, database, permission, protected record, descendant, RECOIN financial operation, deployment, merge or release was changed.


## A.34 Read-only archive orphan inventory coverage — exact-head application verification (2026-12-17)

Inspected the existing isolated archive orphan inventory:
- `tests/helpers/nativeReceiptOrphanRecovery.cjs` identifies allowlisted segment, backup, compaction, staging and verification-workspace candidate names.
- `NativeReceiptArchive.inspectOrphans()` in `tests/helpers/nativeReceiptArchive.cjs` acquires the synthetic native writer lock, verifies the authoritative manifest, inventories candidates, then re-reads the manifest and rejects a changed manifest.
- The inventory helper itself is deliberately read-only. It labels manifest-referenced versus unreferenced candidates and returns `destructiveActionsTaken: false`; it does not adopt, unlink, rename, or repair a candidate.

Added five direct helper tests in `tests/nativeReceiptOrphanRecovery.test.ts` and included them in the existing test command. They cover referenced/unreferenced classification, immutable report shape, non-candidate exclusion, invalid capability/manifest rejection, and fault boundaries that preserve read-only behavior. The helper now also rejects negative manifest generations.

Exact code head: `c1eb8312820540c50366959c5be042f5c9f3af5e`.

Application workflow run `50017467453` completed successfully:
- Canonical application/server TypeScript validation: passed.
- Server/test TypeScript validation: passed.
- Production build: passed.
- Persistence/authorization test job: **394 passed, 0 failed, 0 skipped**, including all five new orphan-inventory tests.

### Qualification boundary

- These five tests call the isolated inventory helper directly. They do not yet test the complete `NativeReceiptArchive.inspectOrphans()` capability path, concurrent manifest mutation, or a native archive-service caller end-to-end.
- The existing synthetic archive model has separate orphan/retry tests for segment publication before manifest commit and interrupted backup/restore flows. That does not establish caller-owned operation identity for the production backup manager or audit overflow path.
- Inventory is not reconciliation: no stable operation receipt currently proves whether an unreferenced backup archive/manifest or audit chunk/index belongs to an interrupted logical operation.
- No destructive orphan cleanup is authorized by this appendix. Candidates remain retained pending identity-safe recovery.
- Production `server/backupManager.ts`, `server/store.ts`, audit retention, authenticated HTTP ingress and restore callers remain unchanged and open for review.

Disposition:
- Isolated archive candidate inventory helper: **EXISTING TEST-ONLY IMPLEMENTATION**.
- Direct inventory unit coverage: **5/5 PASS at exact code head**.
- Full native capability-path tests and operation-identity-aware backup/audit recovery: **OPEN**.
- Production backup/audit orphan recovery: **NOT IMPLEMENTED / OPEN**.
- No production, database, permissions, protected records, descendants, RECOIN financial operations, deployment, merge or release changes were made.

### A.35 — operation-intent generation and artifact-role bindings (isolated prototype)

The test-only operation-intent journal now carries optional expectedGeneration and a bounded set of artifact bindings. Each artifact binding contains a unique role, SHA-256 digest and byte size. Roles are canonicalized in sorted order; the binding digest is incorporated into the operation's immutable identity. Reusing the same principal/namespace/idempotency key with a changed request fingerprint, expected generation, artifact role, digest or size conflicts rather than replaying. Transitions preserve the original bindings, and journal replay validates the binding digest and unique roles.

The prototype still does not establish authenticated principal derivation, canonical request-envelope versioning, production caller identity, multi-artifact transaction commit, primary/.last-good shared receipt, production backup/audit integration, journal compaction/rotation or production writer-gate mediation. Optional generation/artifact bindings are an experimental test-helper contract only; callers must not treat them as production receipts.

### A.36 — full native archive orphan-inventory capability path

The native archive integration harness now exercises NativeReceiptArchive.inspectOrphans() through the injected compiled native directory capability, rather than only calling the low-level inventory helper. The added cases cover manifest-authoritative referenced/unreferenced classification, preservation of manifest bytes and directory entries, fault injection at verification/list/recheck boundaries, and a manifest change injected between inventory and final recheck. The injected change is rejected as orphan_inventory_manifest_changed; the test restores the original fixture manifest before proceeding. The inventory operation itself remains read-only and does not adopt, rename, unlink or repair candidates.

The first native run exposed a test-fixture isolation mistake: the deliberately retained inventory candidate remained present when a later staging-cleanup assertion expected only its own candidate. The fixture now removes that inventory-only candidate after the read-only assertions. This is a test correction, not a production cleanup change.

The first application run for the journal extension exposed that the initial edit validated generation/artifact fields but did not yet persist them in newly accepted records. That implementation omission was corrected by writing the normalized fields and binding digest into the ACCEPTED payload. Exact-head application and native CI for the corrected branch head are pending; earlier failed runs are not counted as passing evidence.

No production code, application routes, backup manager, store, audit retention, database, deployment, permissions, protected records, descendants, RECOIN or release configuration changed. PR #233 remains OPEN / DRAFT / UNMERGED. LOCK-06 remains OPEN.

### A.37 — primary / .last-good shared transaction receipt design

The current store persistence path serializes one state payload, snapshots the existing primary and .last-good files, writes the primary, then writes .last-good, and attempts exact-byte rollback of each attempted target after an error. This is a recoverable two-target protocol, not an atomic multi-file commit: a process crash between the two replacements can expose different generations, and a rollback failure blocks persistence but does not itself establish which target is authoritative. The existing atomicWriteFile helper result is also not consumed by its callers, so directory-close diagnostics are not yet part of a durable transaction receipt.

A production candidate receipt should be allocated at the logical state-commit boundary and bind: immutable operation ID; authenticated actor/principal; operation namespace; canonical request fingerprint/version; expected prior generation and digest; intended next generation and digest; exact serialized byte length and SHA-256; two artifact roles (primary and last-good) with destination identity and exact-byte digest; required audit/outbox evidence references; journal sequence and previous-record digest; and monotonic phase timestamps. Both state artifacts must bind to the same intended state generation and exact serialized bytes. The receipt must not use either pathname or a random backup ID as its idempotency identity.

Suggested recoverable protocol: (1) acquire the single authoritative commit admission; (2) verify both current target identities and prior-generation digests; (3) durably append PREPARED with both target roles and intended bytes; (4) write and sync both staged artifacts and their containing directories; (5) durably record COMMIT_DECIDED before publishing either target; (6) publish primary and .last-good with no-replace/expected-identity semantics and sync each containing directory; (7) reopen/read back both targets and verify exact size, digest, schema and generation; (8) verify required audit/outbox evidence; (9) append and sync COMMITTED receipt; only then report success and reopen writer admission.

Recovery before COMMIT_DECIDED may abort only after proving neither target was published and the prior pair remains intact. Recovery after COMMIT_DECIDED must not infer that a partially published pair is a rollback: it must reconcile both target roles against the receipt and deterministically finish the intended pair, or remain INDETERMINATE with writer admission closed. If either target contains a conflicting generation/digest, evidence is unreadable, a close/directory-sync result is ambiguous, or required audit evidence is missing, do not overwrite or silently choose a winner. Preserve all candidates and require explicit recovery policy/Owner review. The exact semantics for absent primary/.last-good on first boot, corrupt legacy files, and backup-based recovery need separately specified migration cases.

Required tests: crashes before/after each stage write, file sync, close, publication and directory sync; both publication orders; same-operation replay; changed actor/fingerprint/generation conflict; primary-only, last-good-only and divergent pair; matching, absent, conflicting and symlink targets; rollback and close errors; journal append/readback failure; audit/outbox missing or orphaned; restart at every durable phase; two-process contention; and proof that no new writer admission occurs while outcome is INDETERMINATE. This is design-only; no production caller or filesystem path was changed.

### A.38 — audit chunk/index orphan recovery contract

Source review of the current backup manager confirms that audit overflow publication creates a timestamp/random chunk ID, writes and reads back the chunk, then writes and reads back audit-index.json. The index is the discoverability/commit record. Deduplication consults only the most recent 25 indexed chunks, and malformed/missing chunks during that hint pass are ignored. A crash or failure after chunk publication but before index publication can therefore leave an unindexed chunk; retry currently allocates a different chunk ID. The active state may still retain the overflow entries because truncation occurs only after the archival helper reports success, but repeated attempts can create duplicate orphan chunks.

A safe isolated prototype should allocate one stable archive operation ID before publication and bind it to an ordered entry-ID list, canonical entry digest, entry count, oldest/newest timestamps, expected index generation/digest, and actor/trigger context. Chunk bytes and filename derive from that stable intent, not from a new timestamp/random value on retry. The protocol is: persist PREPARED intent; create and sync the exact chunk; read back and verify digest, schema and every entry ID; publish/compare-and-commit the index referencing exactly that chunk; sync and read back the index; append COMMITTED receipt. A retry with the same operation ID must reconcile an existing exact chunk and index entry; same ID with different entries or digest conflicts. A new operation ID with identical entries is a distinct intentional archive operation and must still be checked against the archive's globally unique audit-entry IDs.

Recovery must inventory candidate chunk names against a fully validated index and stable intent journal. An unindexed chunk is not automatically disposable: compare its stable operation identity and full digest against pending intents, verify no index generation references it, and preserve ambiguous/conflicting candidates. Never silently adopt a chunk based on filename alone. Index commit must be serialized with audit retention and canonical state persistence under the eventual shared writer gate; a separate index lock is not proof of atomicity with the state mutation that drops entries from active audit_logs.

Required isolated tests: crash after intent; partial chunk write; after chunk file sync/close; after chunk publish before directory sync; after directory sync but before index; after index publish before directory sync; lost acknowledgement after index commit; same-ID exact retry; same-ID changed-entry conflict; new-ID identical batch; duplicate IDs within a batch; entry IDs already referenced by any index page; index corruption; missing/corrupt referenced chunk; two-process same-intent contention; concurrent distinct intents; manifest/index generation conflict; restart and bounded orphan inventory. Production audit chunk/index recovery remains OPEN and is not implemented by this design note.

### A.39 — backup archive/manifest stable-intent recovery contract

Source review confirms createBackupBundle currently derives its backup ID from current timestamp, trigger and random bytes, writes the compressed archive and manifest, verifies the pair, updates verification metadata in the manifest, verifies again, and only then runs retention. The operation is safely ordered around verification and retention, but a failure after archive publication and before manifest publication leaves an archive with no manifest; a retry creates a different backup ID and does not reconcile the first archive by logical operation identity.

An isolated recovery prototype should accept a caller-allocated stable operation ID plus immutable input binding (trigger, actor, action namespace, state generation/digest and exact compressed/plaintext digests and lengths). It should derive a stable candidate archive identity from that operation ID, persist PREPARED before writing, publish the archive without replacing an existing different object, verify exact archive digest and decompressed state digest, then publish and verify the manifest as the commit point. Lost acknowledgement after manifest publication is resolved only by reopening and verifying the exact archive/manifest pair and syncing the directory. Same ID with changed source state or metadata conflicts. A matching archive with no manifest is a pending candidate to verify and resume, not an automatically trusted backup; a mismatching archive is preserved and reported as conflict. Retention remains after durable COMMITTED receipt and must never delete pending or ambiguous artifacts.

Required isolated tests: archive write/close/sync faults; manifest write/close/sync faults; crash between archive and manifest; lost acknowledgement after manifest rename; same-operation exact retry; changed state digest conflict; pre-existing matching and conflicting archive names; corrupt manifest; orphan manifest without archive; exact decompression/readback; retention failure after commit; restart reconciliation; and concurrent same-operation callers. No production backup API, backup ID format, retention behavior or filesystem implementation was changed. This is a design contract, not evidence that backup recovery is implemented.
