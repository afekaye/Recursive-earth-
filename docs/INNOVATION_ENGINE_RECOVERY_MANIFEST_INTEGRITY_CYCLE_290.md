# Cycle 290 — verify recovery marker and manifest before finalizing a swapped snapshot

**Status:** isolated in-memory prototype correction; not production persistence.

## Finding

During recovery from the SWAPPED phase, the Cycle 236 installer checked active bytes/state digest and sequence/head coordinates, but did not revalidate the complete persisted recovery manifest or ensure its digest and state digest still matched the marker's candidate digest. A corrupted recovery marker could therefore be accepted as a verified candidate despite inconsistent manifest metadata.

## Root cause

The recovery path relied on fields read from a persisted marker without re-running the same schema, digest and canonical-state checks used during initial staging.

## Implemented isolated correction

- Revalidate exact manifest field set, digest, sequence, head hash, state digest, byte count and chunk count during recovery.
- Require marker candidate-state digest to equal manifest state digest.
- Require active bytes to match the declared byte count and SHA-256 digest and decode/re-encode as canonical JSON.
- Require active manifest metadata to exactly match the verified recovery manifest.
- Preserve Cycle 289's committed-pointer guard: finalize only if the commit pointer is the previous manifest or exact candidate; otherwise rollback only when previous state is proven, else quarantine.
- Add tests for tampered manifest digest, state digest, byte count, head hash and candidate-state digest.

## Verification

Await exact-head GitHub Actions: Python syntax compilation, snapshot-install tests and repository verification. No passing result is claimed until exact-head checks complete.

## Production blockers

The model remains in-memory. A local self-hash detects accidental corruption but is not an authenticated signature or independent quorum certificate. Production needs protected signed manifests, durable journal/marker writes, atomic commit-pointer publication, cross-process fencing and crash/power-loss qualification.

No production state, database/Supabase, backups, credentials, permissions, external infrastructure, deployment, canonical roots or protected descendants changed.
