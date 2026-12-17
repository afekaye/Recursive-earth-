# Completion-agent adapter canonical request and event contract

Status: proposed conformance requirement for the isolated adapter prototype. This document does not select a storage provider or authorize production integration.

## 1. Canonical request digest

Every mutation command MUST carry a lowercase 64-character hexadecimal SHA-256 digest in `request_digest`. Adapters MUST independently recompute and compare this digest before looking up or writing an idempotency record; they MUST NOT trust the caller-supplied digest.

The digest input is the RFC 8785 JSON Canonicalization Scheme (JCS) serialization, encoded as UTF-8, of exactly one operation-specific object:

- Create: `{ "operation": "createTask", "idempotency_key": <key>, "task": <complete task object>, "event": <complete event object> }`
- Transition: `{ "operation": "commitTaskTransition", "idempotency_key": <key>, "task_id": <task id>, "expected_revision": <integer>, "next_task": <complete next task object>, "event": <complete event object> }`

The digest is SHA-256 of those canonical UTF-8 bytes, represented as 64 lowercase hexadecimal characters. The digest field itself is excluded to avoid self-reference. All fields in the defined object are included; adapters MUST NOT omit null-valued fields, normalize strings, coerce numbers, or silently discard unknown fields inside task/event objects. The schema version and operation name are part of the canonical input.

Inputs MUST be valid JSON data: no undefined values, functions, symbols, BigInt, NaN, infinities, cyclic references, or non-JSON objects. Duplicate object member names MUST be rejected before parsing/canonicalization. Strings are compared exactly as Unicode scalar sequences; no Unicode normalization is applied. Implementations MUST use a conforming RFC 8785 implementation or prove byte-for-byte equivalent behavior with shared test vectors. The current test helper includes representative number serialization, UTF-16 key ordering, Unicode scalar validation, sparse-array rejection and non-JSON-value rejection cases; these are targeted regression vectors, not a complete proof of RFC 8785 conformance.

A repeated idempotency key is a replay only when the operation, canonical request digest, and task identity all match the originally committed request. Any mismatch MUST return conflict without changing task state, event history, transaction records, or the original idempotency receipt. Idempotency keys MUST be unique across the adapter's entire namespace, not merely per task.

## 2. Event identity and validation

Event IDs MUST be non-empty bounded strings and unique across the adapter's entire event namespace. A duplicate event ID MUST be rejected as conflict before any state mutation, even if it is associated with the same task. Event identity is independent of idempotency identity.

Before a mutation, adapters MUST validate the complete proposed task using `assertCompletionTaskInvariant` (or a separately reviewed equivalent) and validate the event:
- `event_id`, `task_id`, and `actor` are non-empty bounded strings;
- `task_id` equals the target task ID;
- `task_revision` equals the proposed task revision;
- `event_type` is one of the declared lifecycle event types;
- `occurred_at` is a valid timestamp;
- `details_digest` is a 64-character SHA-256 hexadecimal digest.

For creation, task revision and event revision MUST both be zero and the event type MUST be `created`. For transitions, the next task revision MUST equal `expected_revision + 1`; the event revision MUST equal that next revision. The current stored task MUST exist at exactly `expected_revision`. Any invalid command MUST fail before commit with no side effects.

## 3. Atomicity and receipt behavior

Task state, lifecycle event, transaction record, and idempotency record MUST commit atomically. Conflict and failed-before-commit outcomes MUST have no visible side effects. A commit whose outcome is uncertain MUST be reconciled against durable transaction and idempotency records before retry or downstream effects. A `not_committed` result is safe only when the adapter can prove the transaction did not commit; otherwise it MUST return `unresolved`.

A committed receipt MUST be derived from persisted read-back state, not merely echoed from the request. `task_digest` is SHA-256 over the RFC 8785 canonical UTF-8 serialization of the complete persisted task object. `event_digest` is SHA-256 over the RFC 8785 canonical UTF-8 serialization of the complete ordered event-history array returned by read-back for that task. `event_ids` MUST be the same ordered event identities represented in that array. These definitions cover every event field, including `details_digest`; they are not a digest of `details_digest` values concatenated together. The transaction receipt is valid only after read-back verifies the committed task and complete event history. The in-memory reference tests use these same definitions, but their local canonicalizer is only a test helper and is not yet independently qualified as RFC 8785 conformant.

## 4. Required conformance cases

At minimum, tests must prove:
1. Same operation/key/canonical request replays the original receipt.
2. Same key with changed operation, task identity, expected revision, task, event, or digest conflicts without mutation.
3. Same key cannot replay across different tasks.
4. Duplicate event IDs conflict without mutation, including across different tasks.
5. Invalid task invariants, invalid event fields, revision mismatch, and malformed digests fail without mutation.
6. Concurrent duplicate submissions cannot both commit.
7. Pre-commit failure has no visible state, event, transaction, or idempotency side effect.
8. Lost acknowledgement reconciles from persisted records and retry does not duplicate events.
9. Read-back receipts match the complete persisted task and event state.

The in-memory reference model can exercise logical cases only. It cannot establish crash durability, filesystem/database transaction semantics, cross-process locking, multi-host isolation, fencing, anti-rollback, backup/restore, or platform qualification.


## Parser resource-budget qualification status

The isolated raw-byte validator currently defaults to:
- maximum depth: 256;
- aggregate object members: 250,000;
- aggregate value/name tokens: 1,000,000;
- raw bytes supplied by caller: route-specific, with 10 MiB global JSON and 64 MiB backup-preview values represented in tests.

The byte cap is not interchangeable with the encrypted-backup manager's existing limits: 64 MiB raw import envelope, 48 MiB ciphertext and 128 MiB declared/decompressed plaintext. Those checks protect different representations and must remain distinct.

**Qualification status: provisional, not calibrated against a real backup fixture.** The current main-branch repository tree contains no checked-in representative backup archive or backup-state fixture. The current tests prove bounded rejection on synthetic payloads, not that these aggregate defaults accept every legitimate Owner backup. Before production integration:
1. obtain an Owner-authorized sanitized representative backup fixture or generate a schema-faithful fixture from a documented state snapshot;
2. measure object-member, token and nesting distributions plus serialized byte size;
3. run the full fixture corpus through both parser entry points and backup validation;
4. test just-under/at/over boundaries and adversarial many-small-object inputs;
5. record the selected safety margin and ensure valid historical backups remain importable.

The helper remains prototype-only. Neither Express JSON parser path is wired to it, and no production parser behavior is changed.
