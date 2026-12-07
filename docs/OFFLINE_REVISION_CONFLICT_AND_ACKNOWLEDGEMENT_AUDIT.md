# Recursive Earth — Offline Revision Conflict and Acknowledgement State Audit

**Cycle:** 155  
**Main baseline:** `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Documentation branch:** `docs/recursive-earth-500-cycle-ledger-2026-12-06`  
**Scope:** read-only review of offline mutation revision checks, server result states, client acknowledgement/cleanup and existing tests. No queue contents were read or changed; no replay was performed.

## 1. Finding

**RE-242 — Permanent offline mutation rejections are classified as retryable failures, and acknowledgement matching is not runtime-validated.**

The server distinguishes stale-revision conflicts, authorization/endpoint rejections and operational errors. The client preserves items, but collapses authorization rejection and operational error into the same `retry_required` state. It also trusts a TypeScript response shape without validating that every returned acknowledgement uniquely matches a submitted mutation and transaction.

## 2. Revision baseline behavior

- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`, captures `reconciliationBaseRevision` once at the beginning of a batch.
- Every mutation in that batch must carry a safe-integer `base_revision` equal to that fixed baseline. A stale or missing/invalid baseline returns `conflict_review`.
- Successful mutations increment the global descendant revision, but later entries in the same batch are still compared to the batch-start baseline. This is intentional and allows multiple operations queued against one offline snapshot to be applied sequentially.
- Existing test `WS-2.3: a queued batch accepts sequential mutations sharing one base revision` in `ws1_ws2_hardening.test.ts`, blob `7cf1b90aea6643c3f66468e8c3c8f52ebb370eb8`, verifies two sequential evolutions using the same base revision and a final revision increment of two.
- A previously processed transaction ID is checked before revision comparison and returns `already_applied_idempotent`. Actor/payload binding for that key remains the separate RE-241 / RE-061 concern.
- The revision is a shared descendants revision, not a per-actor or per-descendant revision. This is conservative: unrelated changes can send an otherwise independent offline operation to conflict review. No data overwrite was demonstrated; a finer-grained revision model would require an explicit concurrency design.

## 3. Server outcomes and client mapping

The reconciliation store can return:
- `applied` or `already_applied_idempotent`;
- `conflict_review` for stale/missing revision;
- `rejected_unauthorized` for denied policy/actor authority or unsupported replay endpoint;
- `error` for malformed entries or persistence/reconciliation failures.

In `src/App.tsx`, blob `e8768b5032441361b394fa0307e70eda5b26eef1`, the client:
- clears a queue record for `applied` or `already_applied_idempotent`;
- stores `conflict_review` for that explicit status;
- sends every other status—including `rejected_unauthorized` and `error`—through the same `retry_required` update path.

The `OfflineMutation.status` union in `src/types/recursiveEarth.ts`, blob `63d8080a99b1c85dc54f77008f1e11fa5ac2f216`, has only `pending`, `retry_required` and `conflict_review`; it has no terminal rejected/manual-resolution state. A policy denial or unsupported endpoint is not ordinarily repaired by repeating the same request, so it can remain queued and be retried on later sync attempts without a clear user-facing distinction from a transient persistence error.

## 4. Acknowledgement safety

- The client does not clear entries for explicit `error`, `rejected_unauthorized` or `conflict_review` results.
- If `results` is absent or not iterable, the handler throws into its catch path; no per-item clear has occurred, and the queue remains for retry.
- If the server returns only a partial result array, only the returned items are processed; omitted queue records remain stored. This is fail-preserving, but there is no explicit completeness/partial-batch state.
- The client relies on a compile-time TypeScript type. It does not validate response schema, result count, unique IDs, transaction IDs, status values, or that every result maps to exactly one submitted record. For applied/idempotent statuses it calls `clearOfflineMutation(item.id)` without first requiring a matching original record and transaction ID. The current server normally constructs results from the submitted batch, but the client acknowledgement boundary is weaker than its data-preservation requirements.
- The current revision value is accepted before the result list is validated.

No queue item was cleared or altered in this audit. No malformed or partial response was injected.

## 5. Root cause and impact

The client state model has no distinction between permanent authorization/policy rejection and transient retryable failure. The acknowledgement handler trusts the server's nominal response type rather than validating an exact one-to-one mapping between submitted mutations and durable results.

Potential impact:
- permanently denied mutations can be retried indefinitely and continue to appear as ordinary retry failures;
- users may not know that an operation requires permission correction or manual review;
- malformed, partial or mismatched acknowledgement responses are not represented as a first-class reconciliation state;
- without RE-241's account/payload binding, a bare `already_applied_idempotent` status is not sufficient proof that the current record's exact actor and payload were committed.

No data loss or unauthorized mutation was observed. Missing/partial results currently tend to preserve unacknowledged records, which is a useful safety behavior to retain.

## 6. Preferred resolution

After Owner approval for the queue state model and acknowledgement contract:

1. Add a durable non-retry terminal state such as `rejected_review` for explicit authorization, policy and unsupported-endpoint rejections. Keep the original record and payload intact; show the server reason and required corrective action. Do not silently delete it.
2. Keep transient persistence/network failures as `retry_required`; keep stale revision as `conflict_review`; keep applied/idempotent as acknowledged only after exact receipt matching.
3. Validate the complete response before applying any queue updates: supported schema version, safe current revision, one result per submitted mutation, unique mutation IDs, matching transaction IDs, recognized status and no unknown IDs. On missing, duplicate, unexpected or mismatched results, preserve the whole batch and mark reconciliation as incomplete/review-required.
4. Bind acknowledgements to actor and canonical payload hash as part of RE-241's receipt design. A status string alone must not authorize queue deletion.
5. Keep the fixed batch-baseline rule for sequential mutations unless a separately tested per-object concurrency model is approved. Document the global-revision conflict trade-off.
6. Add tests for authorization rejection, unsupported endpoint, persistence error, stale revision, same-base sequential batch, duplicate/unknown/missing/mismatched result IDs, duplicate transaction IDs, malformed response, restart and ambiguous commit.

## 7. Alternative

If the state/API change is not approved yet, preserve current queue entries and behavior, but expose the raw result category in the sync UI and suppress automatic repeat attempts for explicit `rejected_unauthorized` results until the user/Owner reviews them. Keep all entries intact. This is a limited containment, not a complete acknowledgement fix.

## 8. Approval and status

**Status:** revision semantics and existing same-base batch test inspected; client/server result mapping inspected; retry-classification and acknowledgement-validation gaps documented; no queue contents accessed or changed; no replay, test, build or runtime request performed; not independently verified.

**Approval required:** Owner approval for queue status/schema, API acknowledgement contract, user-facing rejection handling and any change to revision semantics. No SQL/Supabase, permission or deployment changes are included.

**Cross-references:** RE-241 (account binding and receipt scope), RE-061 (idempotency history), RE-239/RE-240 (server error boundary and CI tests).

**Exact next action:** review a non-destructive response-schema/state-machine proposal and test matrix; retain all queued records until the revised contract is approved and independently verified.
