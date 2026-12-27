# Canonical innovation-engine journal adapter — 2026-12-27

## Storage ownership and transaction boundary

The innovation-engine event journal is stored as
`innovation-engine-journal-v1.json` in the existing RecursiveEarthStore directory.
It is not a second application-state database. The existing `RecursiveEarthStore`
remains authoritative for platform state and owns the only native store root and
`NativeStoreTransactionCoordinator` instance used by this adapter.

The adapter reads through the store's retained directory descriptor and publishes
through that same coordinator with `expectedCurrentSha256` compare-and-swap. It does
not create a second coordinator, use a pathname fallback, move existing state, or
change the primary/.last-good commit protocol. The coordinator's own
`re-store-transaction.json` remains a transient commit-intent journal; the innovation
journal is the durable, hash-chained event history.

The journal API is deliberately inert until a caller explicitly constructs it with
the store. No server route, startup worker, peer transport, lease service, or production
runtime currently constructs or activates it.

## Canonical event envelope

Each event contains:
- format version and contiguous sequence number;
- unique operation ID and idempotency key;
- uppercase event type, bounded JSON payload, actor and canonical UTC timestamp;
- request and payload SHA-256 digests;
- previous event hash and current event hash.

The journal snapshot binds the ordered event list to its final head hash. Restore validates
the complete chain and only permits a snapshot that preserves the entire current event
prefix; it cannot truncate already committed history. Append retries compare-and-swap
conflicts against a fresh snapshot and replays an exact operation/idempotency pair without
duplicating an event. Reusing either identifier with different content fails closed.

## Bounds and validation

Current conservative implementation bounds:
- journal file: 16 MiB;
- events: 10,000;
- event envelope: 128 KiB;
- payload: 64 KiB;
- JSON nesting: 32 levels.

Input is decoded as fatal UTF-8, parsed as JSON, normalized to sorted-key canonical JSON,
and compared byte-for-byte with the persisted representation. Non-finite numbers,
negative zero, unsafe object keys, unknown schema fields, malformed timestamps, invalid
hashes, duplicate operations, and hash-chain discontinuities are rejected.

These are initial engineering limits, not a claim that the prototype's full task-state
machine, quorum lease protocol, Owner signature verification, or consensus protocol has
been ported. Those remain separate adapters and authorization gates.

## Recovery and test evidence

The journal bytes are a normal transaction target under the existing native store
coordinator. A process interruption after durable transaction intent is recovered by
the existing store startup recovery before the journal is read. Tests cover exact
idempotent replay, idempotency conflicts, compare-and-swap retry, malformed/tampered
input, non-truncating restore, store close/reopen, and a fresh-process interruption
after durable intent publication.

The tests do not establish sudden power-loss behavior, filesystem-specific durability
beyond the native coordinator's existing qualification, multi-host consensus, network
replication, or production service activation.

## Explicit non-changes

- No production route or server lifecycle hook was added.
- No events were written to a production store.
- No lease history, emergency-stop outbox, authenticated peer transport, Owner proof
  reservation, or cross-directory participant was integrated.
- No Supabase, deployment, secrets, permissions, backup retention, protected records,
  or RECOIN state was changed.
