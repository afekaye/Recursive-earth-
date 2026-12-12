# Owner capability and durable replay — test-only qualification slice

Date: 2026-12-12  
Scope: Issue #200 / PR #204, stacked after application backup compatibility tests.

## Status and boundary

This is a test/development service qualification slice, not production Owner authorization and not production archive integration. The existing isolated archive broker now accepts one additional operation, `verify`, only when it is accompanied by a signed, short-lived, single-use Owner capability. The capability is bound to one configured archive identity, the receipt-archive storage domain, the exact `manifest.json` SHA-256, the manifest generation, and the `archive.verify` operation.

The service still exposes no append, backup, restore, quarantine, cleanup, arbitrary path, file read/write, or execution operation. Cleanup remains disabled. No production caller, live archive, canonical root, database, permission, deployment, or RECOIN state is changed.

The test generates an ephemeral Ed25519 key pair. The private key is readable only by the disposable client UID; the service receives only the public key. This proves signature verification and service-side replay handling in the test harness. It does **not** prove that the Recursive Earth application has authenticated the Owner and issued the capability correctly. Application-side Owner authorization, key custody, rotation, revocation, recovery, and production signer integration remain separate gates.

## Capability contract

The signed payload has an exact field set:

- protocol version;
- UUIDv4 nonce;
- issue and expiry timestamps (maximum 60-second validity window);
- operation (`archive.verify` only in this slice);
- storage domain (`receipt-archive`);
- configured archive ID;
- expected manifest generation;
- expected manifest SHA-256.

Unknown/missing fields, invalid signatures, expired/future timestamps, wrong operation/domain/archive/generation/digest, and malformed nonces are rejected. The peer UID/GID is still validated from kernel `SO_PEERCRED` before request processing. A signed capability does not replace peer identity checks.

## Durable replay journal

Consumed capability nonces are stored in a dedicated private `capability-journal` directory. It is intentionally separate from the quarantine `journal`; their record formats and recovery domains must not be conflated.

Each consumption publishes one immutable, sequenced, hash-chained record:

1. create a unique exclusive staging record;
2. write the complete canonical record;
3. fsync the record;
4. close it;
5. publish to the next sequence name with no-replace semantics;
6. fsync the capability-journal directory;
7. only then acknowledge the capability-protected operation.

Startup syncs and validates the complete sequence and hash chain before opening the listener. A staged, torn, malformed, unexpected, duplicated, or noncanonical record blocks service startup. The journal is append-only, bounded at 8,192 records in this test slice, and has no compaction or deletion path. Capacity exhaustion fails closed.

The service holds the native archive writer lock while checking the exact manifest bytes and consuming the nonce. Concurrent uses of the same capability therefore serialize: one can commit the nonce; the other must observe it as replayed. A crash after the capability record and journal-directory sync, after the native writer lock has been released but before the response, leaves the nonce spent. The client must request a new capability rather than retrying the old one.

## Qualification cases

The disposable service-runtime test covers:

- authorized peer identity plus valid signed verification capability;
- absent/invalid/tampered signature, expiry, and wrong archive/generation/digest scope;
- capability consumption before response acknowledgement;
- forced process exit after the capability-journal directory fsync and writer-lock release, but before response acknowledgement;
- restart against the same synthetic archive and rejection of the previously consumed nonce;
- acceptance of a new capability after restart;
- concurrent submission of the same capability, with exactly one success and one replay rejection;
- separate health-only behavior, unauthorized peer rejection, and inability of the client UID to read the service-owned archive directly.

The existing read-only bootstrap adapter also snapshots the capability-journal directory and verifies that repeated read-only startup/verification does not add or alter capability records.

## Explicit limitations and next gates

1. This capability authorizes only read-only archive verification. It does not authorize mutation, cleanup, backup, restore, append, or quarantine.
2. Owner authentication and capability issuance are not connected to the application. The private signing key is generated only for the disposable test.
3. There is no production key storage, rotation, revocation, or Owner recovery process.
4. The journal is bounded and append-only; compaction and key-rotation compatibility require a separate design and tests.
5. Process termination and CI fsync calls do not prove block-device power-loss durability or target-filesystem behavior.
6. The helper remains under `tests/helpers`; it is not installed, launched, or wired into production `server.ts` or the existing application backup/restore routes.
7. The capability protocol must receive independent security review before any future mutation operation is considered.

No production integration, destructive cleanup, merge, deployment, or database/permission change is authorized by this test slice.
