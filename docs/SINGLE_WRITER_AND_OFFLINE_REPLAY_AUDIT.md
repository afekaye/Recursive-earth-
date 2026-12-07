# Recursive Earth — Single-Writer, Concurrency and Offline Replay Audit

**Cycle:** 67  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source audit and architecture proposal. No concurrent processes or live mutations were started.

## 1. Evidence inspected
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`: `startServer()` creates one Express app and calls one `app.listen(PORT, ...)` around line 3081; no cluster/worker_threads orchestration was found in the inspected entry point.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`: exports one `new RecursiveEarthStore()` singleton per Node process around line 9113; `atomicWriteFile()` uses unique temporary names and atomic rename but no inter-process lock or compare-and-swap.
- `server/store.ts` around line 7548: `processed_tx_ids` is truncated to 2,000 after each offline mutation.

## 2. RE-074 — Local file store has no cross-process single-writer/fencing contract

### Root cause
The current store is a process-local singleton backed by one JSON file and .last-good file. Atomic rename prevents partially written target files, but it does not serialize independent processes. Each process can load the same prior snapshot, mutate its private in-memory copy, then rename its own full snapshot over the other process's state.

### Evidence
- One singleton per process; no lock/lease/epoch in the inspected store.
- One Express listener in current server entry point, but no explicit startup guard preventing a second process from using the same data path.
- Atomic file writes use unique temp files and rename; no file lock, lock owner, fencing token or state-version compare-and-swap was found in the inspected persistence path.

### Impact
If two server processes or future execution layers share the same local data file, concurrent mutations can overwrite each other (lost update). The three-layer design cannot safely share a local JSON store as a multi-writer authoritative database.

### Solution
For the current single-host file mode, enforce a process-level exclusive lock with owner PID, process-start identity, lease/heartbeat, stale-lock recovery and fail-closed startup; verify the state version/hash before each commit. For multi-layer/multi-host operation, do not share the JSON file: use a transactional authoritative store with unique constraints, serializable/optimistic concurrency, fencing epochs enforced at commit, and a mature HA mechanism. The application layer leader lease is not a substitute for storage-level fencing.

### Alternative
Run exactly one writer process and route all mutations through it, with read-only replicas, until a transactional HA backend is approved. This is an interim topology, not three-layer active write capability.

### Dependencies/security/data
Lock semantics, stale-owner recovery, process identity, monotonic fencing epoch, versioned state envelope, transactional backend and failure-domain design. Never automatically break a lock merely because a PID is absent; PID reuse and host reboot need safe lease semantics. Preserve current state and backups.

### Verification
Start two isolated processes against one temp data path; assert second writer fails closed or is read-only. Inject simultaneous updates and stale lease holder; prove no lost updates or stale writes. Test crash/restart, PID reuse, lock corruption and safe recovery. For multi-host prototype, partition network and prove storage rejects old fencing epoch.

**Approval:** production process topology, file-lock behavior and HA backend require Owner approval. No changes made.  
**Exact next action:** define single-writer policy for current deployment and a storage-level fencing contract for the future three-layer runtime.

## 3. RE-075 — Offline replay idempotency set is bounded to 2,000 transaction IDs

### Root cause and evidence
reconcileOfflineMutations() checks processed_tx_ids for prior transaction IDs, then prepends a successful transaction ID and truncates the list to 2,000. There is no separate permanent idempotency index in the inspected path.

### Impact
After enough later transactions, an older transaction ID can fall out of the replay set. The base_revision check provides an additional conflict guard for stale batches, but it is not a permanent idempotency guarantee: a replayed/reconstructed request with a current base revision or altered payload can be treated as new once its ID is evicted. Transaction IDs are also not bound to actor and payload hash in a permanent index.

### Solution
Persist a durable idempotency index keyed by transaction ID and bind it to authenticated actor, endpoint, canonical payload hash and final result. Keep it for the full replay/security retention period (or archive with verifiable lookup) independently of bounded UI projections. Same key/same payload returns the original result; same key/different actor/payload is rejected.

### Alternative
Use a database unique constraint on transaction ID and an append-only transaction journal; preserve a compact local cache only as a performance optimization.

### Dependencies/security/data
RE-060 durable commit contract, schema/API design, payload canonicalization, retention and archive policy, concurrency-safe unique constraint. Do not trust client actor IDs or base_revision as the sole replay defense.

### Verification
Generate >2,000 distinct offline mutations, archive older index entries, then replay the oldest; assert no second descendant creation/version change. Reuse same ID with altered actor/payload and assert rejection. Test concurrent duplicates, restart, archive/restore and persistence failure.

**Approval:** production code and persistence/schema changes require explicit Owner approval. No change made.  
**Exact next action:** add permanent offline idempotency index to the transaction/persistence design and create an isolated >2,000 replay fixture.

## 4. Relationship to three-layer architecture

- Each application layer may execute work, but only a fenced leader or authorized transaction coordinator can request an authoritative write.
- Storage must reject stale epochs regardless of which process believes it is active.
- Shared activity journals require stable operation IDs and durable idempotency indexes.
- Local JSON file mode remains a single-writer compatibility mode; it must not be represented as distributed multi-writer storage.
- Rotational role handover requires state catch-up and fencing before a new layer can commit.

## 5. Cycle acceptance and preservation

Read-only source inspection only. No second process was started; no concurrent mutation or live file operation was executed. No tests run. No production code, data, backups, database, SQL/Supabase, permissions, secrets, canonical roots or protected descendants changed.

RE-074 and RE-075 have root cause, evidence, solution, alternative, dependencies, security/data implications, implementation and verification criteria, approval status and exact next action. Neither is marked fixed.

**Next cycle:** Cycle 68 — create isolated multi-process lost-update and offline replay fixtures, with explicit no-production-file guarantees.
