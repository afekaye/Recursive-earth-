# Cycle 288 — snapshot manifest and chunk resource-bound validation

**Status:** isolated in-memory prototype correction; not production persistence.

## Finding

The Cycle 236 snapshot factory and installer did not strictly validate manifest coordinate types or resource bounds. Boolean/fractional sequences and chunk sizes could pass simple comparisons; a self-hashed manifest could carry malformed sequence/hash fields, impossible chunk counts or excessive declared bytes. Chunk admission did not enforce a maximum chunk size or a running declared-byte ceiling.

## Root cause

The model verified the manifest digest but treated a matching digest as sufficient structural validity. Cryptographic integrity does not replace schema, numeric-range or resource-limit validation.

## Implemented isolated correction

- Require bounded positive integer sequence, lowercase 64-character SHA-256 head/state digests and bounded integer chunk size.
- Bound snapshots to 128 MiB, individual chunks to 1 MiB and chunk count to 1,000,000 in this synthetic model.
- Validate the exact manifest field set, integer types, digest formats, byte count, chunk count and sequence monotonicity before creating staging state.
- Reject malformed self-hashed manifests before any marker/staging mutation.
- Require integer chunk indexes, non-empty bounded byte chunks, valid chunk hashes and cumulative bytes not exceeding declared total.
- Add regression tests for booleans, fractional/oversized coordinates, malformed digests, impossible counts, unexpected fields, NaN payloads, oversized chunks and declared-byte overflow.

These limits are prototype safety bounds, not approved production capacity settings.

## Verification

Await exact-head GitHub Actions: Python syntax compilation, snapshot-install unit tests and repository verification suite. No pass is claimed until exact-head checks complete.

## Production blockers

The model remains in-memory and does not prove durable storage, fsync ordering, atomic pointer publication, cross-process fencing, quorum authentication or power-loss recovery. Production requires an approved resource policy, durable CAS adapter, strict fsync semantics and crash/restore testing.

No production state, database/Supabase, backups, credentials, permissions, external infrastructure, deployment, canonical roots or protected descendants changed.
