# Completion-agent worker API, retry, heartbeat and health contract (Agent 1)

Status: design-only. No worker process, endpoint, scheduler, timer, queue consumer, production route, or background execution is implemented by this document.

## 1. Current boundary

The current completion-agent modules provide pure lifecycle transitions and a development/test-only file journal. They do not start a worker, schedule tasks, expose routes, execute task handlers, or persist through the production RecursiveEarthStore. The journal is not a production queue. Do not display "running", "online", "healthy", or "continuous" for an agent until an independently observed worker heartbeat and durable store health prove it.

## 2. Worker trust model

- A worker is an execution identity, not an Owner, user, administrator, or permission principal.
- Workers receive only a narrowly scoped service identity with an allowlisted task capability set. They do not receive Owner sessions, Supabase service-role credentials, GitHub write credentials, signing keys, database migration rights, or general filesystem access.
- Worker identity must be provisioned and revocable through a separately approved mechanism. No shared static token in source, task payload, logs, browser storage, or client configuration.
- Every claim, renewal, checkpoint, completion, failure and health report is authenticated and attributed to a specific worker identity.
- Lease token is an opaque high-entropy secret; store only a digest at rest where feasible, compare safely, never log or return it after claim response.
- A worker may execute only a registered task handler for a known task type and schema version. Never interpret arbitrary task payload as shell, SQL, JavaScript, filesystem path, URL fetch instruction, or unrestricted model prompt.
- Tasks requiring Owner approval cannot execute irreversible or externally visible side effects before the required approval is committed. A worker cannot infer approval from task status alone; it must verify the exact approval reference and scope.

## 3. Proposed endpoint contract

All routes below are proposals. They are not present in `server.ts` and must not be exposed until the durable adapter, worker identity, authorization and audit gates pass.

Worker routes require worker authentication and must not use `requireOwner` as a substitute for worker identity:

- `POST /api/internal/completion/claims`: atomically claim one eligible task from an allowlisted queue; return task ID, type, schema version, payload digest, bounded sanitized payload, lease token and expiry.
- `POST /api/internal/completion/tasks/:taskId/heartbeat`: renew a current unexpired lease; no implicit lease extension beyond policy.
- `POST /api/internal/completion/tasks/:taskId/checkpoints`: persist one monotonic checkpoint and its digest under lease ownership.
- `POST /api/internal/completion/tasks/:taskId/succeed`: complete only after required checkpoint and any required valid Owner approval are verified.
- `POST /api/internal/completion/tasks/:taskId/fail`: record a bounded failure classification and release lease according to retry policy.
- `GET /api/internal/completion/worker/health`: worker self-health; must not be treated as independent service health.
- `GET /api/owner/completion/health`: Owner-only aggregate health and evidence view, sourced from durable observations, not worker assertions alone.

A future Owner-only API may create, pause, cancel or inspect tasks. Those operations must be separate from worker routes and must use the Owner approval/audit contract.

## 4. Lease and heartbeat rules

- A claim must be one atomic transaction: eligibility check, attempt increment, lease assignment, task revision compare-and-swap, and matching event append.
- Only queued tasks or expired leases are eligible. A task with a valid unexpired lease cannot be claimed by another worker.
- Lease duration is bounded by the task policy; current pure contract allows 1 second to 15 minutes. Production defaults should be shorter and task-specific.
- Heartbeat must prove the same worker identity and lease token, current task revision and unexpired lease. A heartbeat cannot resurrect an expired lease or change task payload/identity.
- A worker that misses lease expiry must stop side effects and relinquish local execution. It cannot continue merely because it still has a local copy of the token.
- Renewal increments task revision and appends a lease-renewal event atomically.
- Clock skew is a distributed-systems concern. Use server-authoritative time for lease evaluation, record UTC timestamps, bound skew assumptions, and do not let worker-supplied timestamps determine eligibility.
- Heartbeat frequency must be bounded relative to lease duration and include jitter. Avoid synchronized retry storms.
- If lease renewal returns conflict, unavailable, or uncertain, the worker stops task side effects, preserves its last durable checkpoint and waits for reconciliation.

## 5. Retry, backoff and dead-letter policy

Classify failures before retry:

- **Transient**: temporary network/service unavailability, bounded contention, rate limit with a valid retry hint. Retry with capped exponential backoff and jitter.
- **Permanent**: invalid schema, unsupported task type, deterministic invariant failure, forbidden operation, payload digest mismatch. Do not retry automatically.
- **Authorization**: missing/revoked Owner approval, worker credential revoked, scope mismatch. Stop and require Owner review; never retry around authority.
- **Integrity/recovery**: journal corruption, uncertain commit, backup/restore inconsistency, missing evidence, lock uncertainty. Quarantine the task from normal execution and preserve all evidence; require recovery review.
- **Resource**: memory, CPU, time, file-size or output bound exceeded. Stop safely; retry only if policy explicitly allows after resource correction.

Policy requirements:

1. Every task has bounded `max_attempts`, and attempt increments only as part of a successful durable claim.
2. Retry schedule is server-generated and persisted; worker-supplied `next_attempt_at` is not trusted.
3. Exponential delay is capped, jittered, and bounded by an absolute task deadline.
4. A retry reuses the same task ID and idempotency key; it never creates a replacement task to evade the retry limit.
5. Side effects must use downstream idempotency keys bound to task ID, task revision and action. If a downstream service cannot guarantee idempotency, the handler must use a prepare/commit/reconcile protocol or remain read-only.
6. When attempts are exhausted, move the task to a dead-letter/blocked state with a durable reason, last checkpoint reference, evidence digests and Owner next action. Do not erase the task or events.
7. Manual replay requires Owner review, a new replay operation ID and explicit policy; preserve the original task, attempts, failure and idempotency history.
8. No automatic retries for RECOIN transactions, production deployments, permission changes, database migrations, external sharing, protected roots, descendants, or hardware actions.

## 6. Checkpoint contract

- Checkpoints are bounded, versioned and task-type-specific.
- The journal stores checkpoint sequence, digest and timestamp; large payloads are stored separately in an approved content-addressed evidence store with access controls and retention.
- Checkpoint sequence advances exactly one from the last durable checkpoint.
- Checkpoint bytes are hashed before persistence and read-back digest is verified after commit.
- Never store secrets, raw credentials, unrestricted user data, or sensitive medical records in a generic checkpoint.
- Resume handlers must validate checkpoint schema, task ID, payload digest, handler version and state digest before continuing.
- An invalid or incompatible checkpoint blocks execution and preserves the previous valid checkpoint; do not silently reset to step zero if that could duplicate side effects.

## 7. Worker health and truthful status

Expose separate dimensions rather than one ambiguous green light:

- **Process liveness**: worker process has recently emitted a signed/identified heartbeat.
- **Store readiness**: authoritative task store can be read and committed to with read-back.
- **Queue readiness**: eligible tasks can be enumerated and claims can be committed.
- **Lease health**: active lease count, expirations, renewal failures and orphaned claims.
- **Execution health**: task success/failure rates, retry backlog, dead-letter count and oldest queued age.
- **Integrity health**: journal checksum/schema status, archive coverage, backup freshness and unresolved commit-uncertain conditions.
- **Authority health**: worker identity validity, Owner approval ledger availability and revoked credential count.
- **Evidence freshness**: timestamp, source, observer and last successful independent verification.

Health requirements:

1. Worker heartbeat includes worker ID, process instance ID, software build/commit, capabilities, start time, sequence, observed time and a signature/MAC from the worker identity.
2. The server assigns receipt time; a worker cannot make a stale heartbeat appear current by changing its timestamp.
3. A monotonic heartbeat sequence prevents replay. Duplicate or lower sequence is ignored and audited.
4. The Owner dashboard derives status from server-received heartbeats plus independent store/queue probes. A worker cannot report itself healthy when the store is unavailable.
5. Stale thresholds are explicit and task/lease-aware. Stale worker means "unknown/unavailable", not "stopped safely".
6. Health endpoints are read-only, rate-limited and expose no task payload, token, secret, internal filesystem path or sensitive error.
7. If any required integrity, authority or store dimension is unhealthy/unknown, do not report the overall completion service as healthy.

## 8. Cancellation, pause and shutdown

- Owner pause/cancel commands are durable, audited and revisioned. A worker cannot clear them.
- Pause prevents new claims. Existing workers finish only safe checkpoint boundaries or stop according to task policy.
- Cancellation is cooperative but bounded. A worker checks cancellation before each side effect and after each checkpoint.
- Shutdown stops new claims, requests checkpoint/lease release where safe, and records unfinished tasks for later reclaim after expiry.
- A process kill must not be interpreted as a completed task; lease expiry and checkpoint recovery govern resumption.
- No background execution should be claimed unless an actual deployed/managed worker exists, its heartbeat is fresh, and its durable store is healthy.

## 9. Task capability and side-effect matrix

Every task type must declare:
- task schema and handler version;
- permitted read scopes;
- permitted write scopes;
- external network allowlist, if any;
- CPU/memory/time/output bounds;
- side-effect idempotency strategy;
- Owner approval policy;
- checkpoint schema and recovery handler;
- retry classification and maximum attempts;
- evidence and audit retention class.

Default deny. Unknown or newly introduced task types are not runnable until reviewed and registered. Task payload cannot expand its own capabilities.

## 10. Required acceptance tests

1. Concurrent claims: exactly one worker receives a lease for a task/revision.
2. Different tasks can be claimed concurrently without lost updates.
3. Expired lease reclaim increments attempt once; valid lease cannot be stolen.
4. Worker identity revoked during lease; next mutation is denied and side effects stop.
5. Invalid, expired, wrong-task or wrong-worker lease token; all mutations denied.
6. Heartbeat replay, sequence rollback, clock skew, delayed delivery and renewal-after-expiry; all handled deterministically.
7. Crash before/after claim, checkpoint, heartbeat and completion commit; restart reconciles from durable state and idempotency key.
8. Commit uncertainty and read-back failure; worker stops and queries idempotency/reconciliation path before retry.
9. Transient/permanent/authorization/integrity/resource failure classifications and retry caps.
10. Backoff jitter and absolute deadline tests with deterministic clock injection.
11. Dead-letter preserves full audit/checkpoint references and cannot be automatically replayed.
12. Side-effect idempotency prevents duplicate external actions after process crash.
13. Owner pause/cancel races with claims and side effects.
14. Worker cannot set Owner approval or call Owner-only operations.
15. Worker-supplied health timestamps/sequences cannot forge freshness or readiness.
16. Store unavailable while worker process is alive: aggregate health is not healthy.
17. Sensitive payloads, credentials and internal paths are absent from logs and health responses.
18. Linux, macOS and Windows qualification for supported worker process and persistence behavior.
19. Independent review of worker identity, task capability model, side-effect boundaries, retry and health semantics.

## 11. Current status

- Pure lifecycle and journal contracts exist in the Agent 1 branch.
- No worker, scheduler, endpoint, heartbeat, retry loop, dead-letter processor, or health aggregator exists.
- The current journal remains development/test-only.
- No production persistence, authentication, permission, database, deployment or external integration has changed.
- This document is an implementation acceptance gate, not evidence of running background execution.
