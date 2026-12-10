# Cycle 292 — malformed recovery-marker quarantine

## Scope and finding

Read-only review of the Cycle 291 snapshot-install prototype found that `SnapshotInstaller.recover()` dereferenced `marker.get("phase")` before validating that the persisted recovery marker was an object. A truncated, type-corrupted or otherwise malformed marker such as a list, string, integer or boolean raised an unclassified `AttributeError` instead of entering the model's explicit fail-closed quarantine state.

## Root cause

Recovery validated marker contents in the SWAPPED candidate helper, but the top-level recovery dispatcher assumed the marker's outer container type. The malformed-marker boundary therefore bypassed the intended quarantine/error protocol.

## Isolated correction

- Validate that a non-null recovery marker is a dictionary before reading its phase.
- For any other marker type, set the prototype store to quarantined and raise a structured `InstallError`.
- Preserve marker, staging, active bytes, active manifest and committed manifest for diagnosis; do not attempt rollback or cleanup when marker structure is untrusted.
- Add regression coverage for list, string, integer and boolean marker values, asserting quarantine and byte-for-byte/equality preservation of all relevant evidence.

## Verification

- Implementation/test head: `2aaeaea9d71e547422a6522a86a1a70a9dc6901e`.
- GitHub Actions run `48502835411` completed successfully on the implementation/test head.
- The subsequent report-only documentation commit was also validated by GitHub Actions run `48502961686`; it did not alter the prototype implementation or tests.
- Snapshot-install prototype tests: **31 passed, 0 failed**.
- Python syntax compilation: passed.
- Canonical application/server TypeScript validation: passed.
- Server/test TypeScript validation: passed.
- Persistence/authorization test job: passed.
- Production build: passed.

## Production limitations and remedy

This remains an in-memory synthetic model. Production recovery still requires strict durable record decoding, bounded schema validation, authenticated checkpoint/manifest evidence, transactional commit-pointer publication, cross-process fencing, crash/power-loss testing and Owner approval before production integration.

No production files, main branch, database/Supabase, backups, canonical roots, protected descendants, permissions, deployment or live RECOIN records are changed by this prototype.
