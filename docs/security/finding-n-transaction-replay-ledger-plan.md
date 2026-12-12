# Finding N — Transaction Replay Identity and Retention

**Status:** Design proposal only. No runtime code, state file, backup, database, SQL, Supabase, or production data was changed.

**Scope:** The existing local-state offline reconciliation path in `server/store.ts`. This proposal is intentionally separate from the account-scoped browser queue work in PR #141/#143 and from Finding O (batch/workload limits).

## 1. Verified current behavior

On the inspected `main` source:

- `RecursiveEarthState.processed_tx_ids` is an optional `string[]`.
- `reconcileOfflineMutations()` derives `txId = String(m.transaction_id || m.id).trim()`.
- If the ID is already in `processed_tx_ids`, the method returns `already_applied_idempotent` without comparing the authenticated actor, endpoint, method, canonical payload, base revision, or operation schema.
- For a successful create/evolve operation, it prepends the ID and truncates the list to 2,000 entries.
- The descendant operation and ID-list update are persisted together through the existing state persistence call; on reported persistence failure, the method restores its in-memory pre-operation snapshot and reseals descendants.

Evidence: `server/store.ts`, `RecursiveEarthState.processed_tx_ids`, and `reconcileOfflineMutations()` around the current replay check and success persistence path (approximately lines 165 and 7424–7595; confirm exact lines against the reviewed head before implementation).

## 2. Security and correctness objective

A transaction ID must identify one immutable operation. A replay is successful only when the system can establish that the repeated request is the same operation by the same authenticated actor. A reused ID with changed content or actor must fail closed. A record must remain replay-protected for at least as long as any offline queue or recoverable backup can reintroduce it.

The server-authenticated `actor.id` is authoritative. Client `account_id` is provenance only and must never be treated as an authorization credential.

## 3. Proposed ledger record

Add a versioned structured ledger alongside the legacy ID list. Initial proposal:

```ts
interface ProcessedTransactionRecord {
  transaction_id: string;
  actor_id: string;
  endpoint: string;
  method: 'POST';
  payload_sha256: string;
  base_revision: number;
  operation_schema_version: number;
  outcome: 'applied';
  result_reference?: string;
  committed_at: string;
}
```

The authoritative lookup key is the transaction ID. The fingerprint is computed from a deterministic canonical representation of:
- authenticated actor ID;
- normalized allow-listed endpoint and method;
- canonical JSON payload;
- base revision;
- operation schema version.

Do not store auth tokens, passwords, secrets, or unnecessary raw request data in the ledger. A compact result reference may be stored only if it is stable and necessary to return the same idempotent response.

### Canonicalization requirements

- Accept JSON-compatible data only.
- Sort object keys deterministically; preserve array order.
- Reject non-finite numbers, unsupported values, invalid encoding, malformed IDs, and unsupported object structures.
- Apply explicit size/depth limits as part of Finding O's independently reviewed request validation; do not let canonicalization become an unbounded CPU/memory operation.
- Hash the canonical UTF-8 bytes with SHA-256.
- Version the canonicalization/operation schema so future semantic changes do not silently reinterpret old records.

## 4. Replay decision table

| Existing record | Incoming request | Required result |
|---|---|---|
| No ledger or legacy tombstone | Valid authorized operation | Execute once and atomically persist operation + record |
| Same ID, same actor, same fingerprint | Exact replay | Return the previously committed result as idempotent |
| Same ID, changed payload / endpoint / method / base revision / schema | Reused ID | Fail closed; do not execute; record a security/audit event |
| Same ID, different authenticated actor | Cross-actor reuse | Fail closed; do not execute; record a security/audit event |
| ID exists only in legacy `processed_tx_ids` | Fingerprint unknown | Do not execute and do not claim verified idempotent success; return a review-required conflict |
| Ledger record malformed or unverifiable | Any replay | Fail closed and retain the client's queued item |

## 5. Migration without inventing history

- Preserve every existing `processed_tx_ids` string as an opaque legacy tombstone.
- Do not fabricate actor IDs, payload digests, endpoint details, timestamps, or outcomes for historical IDs.
- A request matching a legacy tombstone must remain blocked from re-execution, but be marked for review because its original content cannot be verified.
- New successful operations create structured ledger records. Keep the legacy list readable during a compatibility period; do not truncate it until a reviewed migration proves no replay path depends on it.
- Add a state schema/version marker. Older backups with only the string list remain valid and retain their tombstone semantics.
- New backups must include the structured ledger and its schema version. Restore tests must prove that a replay cannot become executable after restoring an older or newer valid backup.

## 6. Atomic commit and failure handling

The operation and its structured ledger entry must be part of the same candidate state snapshot and the same atomic persistence transaction. The order must be:

1. Validate the request and compute its fingerprint without changing state.
2. Resolve exact replay, mismatch, and legacy-tombstone cases.
3. Capture the known-good pre-operation state using the existing recovery discipline.
4. Apply the authorized descendant operation in memory without a separate persistence call.
5. Add the structured ledger entry to that same candidate state.
6. Persist the combined candidate once through the existing safe atomic-write/last-good mechanism.
7. Report `applied` only after persistence confirms success.
8. On persistence failure, restore the entire in-memory snapshot and descendant seals; leave the client queue unacknowledged.

Do not introduce a second independent ledger file unless a genuinely atomic cross-file commit protocol is designed and failure-tested. A separate file would otherwise create a dual-write window in which the mutation and replay record can disagree.

## 7. Retention and storage growth

- Remove silent count-based eviction of replay protection.
- Retain full records for at least the maximum supported offline queue lifetime and every backup/restore horizon.
- Until both horizons are explicitly bounded and enforced, retain immutable replay tombstones indefinitely.
- If storage growth later requires compaction, preserve at minimum transaction ID, actor binding, fingerprint, schema version, and committed outcome. Compaction must not permit reuse.
- Add size diagnostics and an Owner-visible warning threshold; do not silently prune records to meet a quota.

## 8. Tests required before approval

1. Same payload with different JSON object-key order yields the same fingerprint and one side effect.
2. Same ID with changed payload, endpoint, method, base revision, schema version, or actor is rejected with no side effect.
3. A legacy ID remains blocked but returns review-required rather than verified idempotent success.
4. More than 2,000 later transactions do not make the oldest ID reusable.
5. Restart preserves exact replay and mismatch outcomes.
6. Backup → restore → replay preserves exact replay and mismatch outcomes.
7. Persistence failure after the in-memory operation restores the full prior state and does not acknowledge the mutation.
8. Failure injection around candidate serialization, atomic rename, last-good write, and rollback never leaves an operation without its ledger record or a record without its operation.
9. Concurrent duplicate submissions produce one side effect and one stable committed result.
10. Malformed/oversized ledger records fail closed and produce a diagnostic without exposing request payloads.
11. Existing offline sync, descendant authorization, audit, backup, and recovery regression suites remain green.
12. Existing protected roots, identities, permissions, and `re_descendants` remain untouched.

## 9. Rollout and rollback

**Phase A — read-only compatibility audit:** inventory every writer/reader of `processed_tx_ids`, backup serializers/restorers, state schema validators, and reconciliation callers. Record actual maximum queue and backup ages. No code changes.

**Phase B — isolated implementation:** add structured ledger support behind a compatibility-preserving code path on a dedicated branch. Preserve legacy tombstones and use only existing server-authenticated actor identity.

**Phase C — independent verification:** run all unit, persistence, crash/failure-injection, backup/restore, concurrency, authorization, and regression tests. Verify exact commit SHA and inspect the full diff.

**Rollback:** retain the pre-change state and verified backups. If migration or validation fails, stop reconciliation and preserve queued items; restore the verified pre-change state using the established recovery process. Never automatically downgrade by dropping structured records or replaying uncertain legacy IDs.

## 10. Explicit review gates

Before implementation is approved, review:
- Whether transaction IDs are globally unique across users or need an explicitly global collision rule (the proposal treats a repeated global ID with another actor as a security conflict).
- The canonical payload contract and operation schema versioning.
- How a prior successful response is represented so exact replays return a stable outcome without repeating side effects.
- The maximum offline queue and backup restore horizons, and the resulting retention/storage policy.
- The existing atomic-write/last-good sequence and crash-recovery behavior on the supported filesystem.
- Whether local JSON state remains the sole authority for this operation in every supported deployment mode.

**No implementation is authorized by this document.** Owner review of the exact implementation diff, migration behavior, tests, backup/rollback plan, and release implications remains required.
