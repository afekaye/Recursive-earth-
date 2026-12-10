# Cycle 291 — validate active and previous snapshots before staging or rollback

**Status:** isolated in-memory prototype correction; not production persistence.

## Finding

Cycle 236 recovery's fallback rollback trusted a previous snapshot when its bytes hashed to the previous manifest's state digest and the marker's previous manifest equalled the committed pointer. It did not validate previous-manifest shape, sequence type/range, head-hash format or canonical JSON encoding. Corrupted metadata paired with matching hash metadata could therefore be restored as the committed pointer.

The staging/verified recovery path also discarded an incomplete candidate based on pointer equality alone, without revalidating that the prior committed bytes were canonical and matched a valid manifest. In addition, begin did not verify that the active committed base was internally consistent before starting a new installation.

## Root cause

The installer validated candidate snapshots more strictly than the active base and rollback source. Recovery assumed the previous pointer was trustworthy because two local records matched.

## Implemented isolated correction

- Add one canonical validator for snapshot bytes + manifest (exact fields, bounded integer sequence, SHA-256 formats, byte hash and canonical JSON round-trip).
- Require active manifest and committed manifest to match and validate before staging; quarantine and refuse a new install if the base is invalid.
- Require previous bytes/manifest/committed pointer to validate before discarding an incomplete candidate or rolling back a swapped candidate.
- If previous state cannot be proven, quarantine and preserve candidate, previous-state evidence and pointers; do not restore questionable bytes.
- Add tests for corrupt active base, tampered previous metadata, non-canonical previous bytes and invalid previous state during STAGING recovery.

## Verification

Await exact-head GitHub Actions: Python syntax compilation, snapshot-install tests and repository verification suite. No pass is claimed until exact-head checks complete.

## Production blockers

The model remains in-memory and its local hashes are not authenticated signatures or independent quorum certificates. Production requires durable manifests/journals, protected checkpoint authentication, atomic commit-pointer publication, cross-process fencing and crash/power-loss qualification.

No production state, database/Supabase, backups, credentials, permissions, external infrastructure, deployment, canonical roots or protected descendants changed.
