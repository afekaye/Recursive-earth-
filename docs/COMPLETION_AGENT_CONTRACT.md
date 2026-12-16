# Recursive Earth completion-agent contract (Agent 1)

## Scope of this change

This change adds pure task lifecycle rules, a durable-store interface contract, and regression tests. It is deliberately not a running worker, persistence adapter, dashboard, scheduler, or provider integration.

The existing app and its identity remain authoritative. The new module performs no I/O and has no access to Supabase, production credentials, protected records, RECOIN operations, or Owner permission mutation.

## Invariants represented in code

- Every task has a stable task ID, unique idempotency key, payload SHA-256 digest, bounded attempt count, and monotonic revision.
- Only queued tasks or tasks with expired leases may be claimed.
- A claim requires a worker identity and opaque lease token. Lease duration is bounded to 1–900 seconds.
- Lease renewal, checkpointing, success, and failure require the current owner/token pair and an unexpired lease.
- Checkpoint sequence advances exactly one step and stores a SHA-256 state digest.
- Success requires a checkpoint; tasks marked as requiring Owner approval additionally require an approval reference already persisted by a separate Owner-authenticated and audited operation. The worker completion transition cannot accept an approval reference.
- Failure releases the lease but preserves the last checkpoint.

## Durable adapter contract

A future adapter implementing `CompletionAgentStore` must:
1. Enforce a unique `idempotency_key` constraint.
2. Commit task revision compare-and-swap, task update, and append-only event in one atomic transaction.
3. Return `conflict` on revision mismatch; never silently overwrite.
4. Preserve checkpoints and events across process restart and host replacement.
5. Keep task payloads and checkpoint contents out of public logs; store only content digests in this contract.
6. Fail closed when persistence is unavailable. It must not report a task as claimed, checkpointed, or complete before the durable commit succeeds.

The interface is not a claim that such an adapter exists. No durable backend has been selected or wired in this change. Before implementing one, inspect the current `server/store.ts` transaction and recovery semantics and prove atomic event/task persistence without bypassing its established backup and last-good guarantees.

## Existing persistence review (main `334de7c`)

The first source review of `server/store.ts` and `server/backupManager.ts` found an important integration constraint:

- `atomicWriteFile` writes a temporary file, fsyncs it, renames it over one target, and attempts a directory fsync. This gives an atomic replacement for that individual path, subject to host filesystem guarantees.
- `persistToDisk` serializes the state and calls `atomicWriteFile(dataFile, serialized)`, then calls `atomicWriteFile(lastGoodFile, serialized)` as a separate operation.
- Those two file replacements are not one atomic transaction. If the primary write succeeds and the .last-good write fails, the method records `lastPersistError`; it does not itself restore the previous primary bytes. Some callers perform their own in-memory rollback, but that is not a universal transaction guarantee for all persistence callsites.
- The existing offline reconciliation path demonstrates explicit snapshot/rollback around a persistence error. The encrypted restore path has a separate staged four-phase rollback protocol; it must not be bypassed.

**Adapter gate:** Do not add completion-agent task/event arrays to the existing monolithic state and assume `persistToDisk` makes the task plus event durable atomically. Before adapter implementation, select and test one transaction strategy: either a single authoritative task/event journal file committed by one atomic replacement with a recoverable snapshot protocol, or a reviewed write-ahead journal with replay and crash-consistency tests. Any strategy must define fsync/rename failure handling, process termination at each boundary, concurrent claims, idempotency uniqueness, corruption recovery, backup/restore interaction, and migration/rollback. No production persistence path is changed by this review.


## Execution and authority boundaries

- No scheduled or continuous worker is started by this change.
- No GitHub write token, Supabase service-role credential, or external provider secret is required.
- Owner approval remains a separate gate; worker identity is not Owner authority. The worker completion function accepts no approval reference. A future Owner-only approval endpoint must authenticate the Owner session, append an audit event, and atomically persist the approval reference before a worker can complete the task.
- No task may authorize production migration, deployment, permission changes, protected-root or `re_descendants` mutation, external sharing, physical quantum hardware, or RECOIN financial operations.
- No automatic PR merge or production deployment is permitted.

## Remaining acceptance work

1. Add a concrete durable adapter only after a transaction/recovery design review.
2. Add atomic idempotency and event append integration tests, including concurrent claimers and process termination between each persistence boundary.
3. Add explicit retry scheduling/backoff and dead-letter policy; current pure contract bounds attempts for expired-lease reclamation but does not implement a retry scheduler.
4. Add authenticated server endpoints with server-side Owner authorization, audit events, rate limits, and request validation.
5. Connect the existing Owner dashboard only after reviewing and reconciling PR #127; do not create a second dashboard.
6. Add a real worker heartbeat/health signal before displaying any background execution as active.
7. Run exact-head full tests, application/server TypeScript checks, and production build. Obtain independent review before merging.

## Verification status

The test suite added here is intended to run through the repository's existing GitHub Actions checks. No local test execution is claimed in this change. Passing CI on the exact PR head is required before considering this contract validated.
