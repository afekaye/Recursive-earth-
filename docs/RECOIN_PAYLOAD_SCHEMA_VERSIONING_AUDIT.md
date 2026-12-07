# Recursive Earth — Cycle 124: RECOIN Payload Schema Versioning and Migration Compatibility Audit

**Cycle:** 124  
**Main baseline:** `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Documentation baseline:** `fa8e0a6ffe9b7d10dafd4aae6ee4974196e8390f`  
**Status:** Read-only type/source audit. No backup, payload, migration, restore, database, or financial data was changed.

## Objective

Determine whether the version field on encrypted backups identifies the schema of the serialized Recursive Earth state, and whether legacy/current payloads have a deterministic compatibility path.

## Evidence inspected

- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`: `RecursiveEarthState` interface around lines 134–190 contains no state schema/version field.
- `src/types/recursiveEarth.ts`, blob `63d8080a99b1c85dc54f77008f1e11fa5ac2f216`: `EncryptedBackupBundle` exposes `format: 'recursive-earth-encrypted-backup-v1'` and `schema_version: '1.0.0'`; `BackupManifest` has no local state schema version.
- `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`:
  - encrypted export writes the constant `ENCRYPTED_BACKUP_SCHEMA_VERSION = '1.0.0'` into the outer envelope and AAD;
  - import checks that outer format and outer schema version exactly match supported constants;
  - after decryption it parses the payload and calls generic structural/domain predicates, but no payload-level schema version is read or used to select a migration.
- `server/store.ts` uses a normal-primary startup defaulting/backfill path, while recovered local candidates are accepted and persisted through a separate recovery branch. This known behavior is RE-173 and is not counted again.
- Prior related issues: RE-172 (unversioned local manifest/archive), RE-173 (recovered backup bypasses normal startup migrations), and RE-216 (insufficient RECOIN semantic validation at import/restore).

## RE-217 — Encrypted envelope version is not a serialized state-schema version

### Root cause and evidence

The encrypted bundle's `schema_version` is a version of the outer encrypted-backup envelope. Export sets it to the same constant `1.0.0` for every serialized state. The actual `RecursiveEarthState` payload has no explicit `state_schema_version`, and import does not identify a payload schema before accepting the parsed object. The importer therefore verifies the envelope protocol version, not the state contract version.

### Impact

A future application release could change, remove, rename, or reinterpret state fields while continuing to emit the same outer envelope version. An encrypted backup created by a different application/state schema could then pass the envelope-version check and proceed to generic structural validation without a deterministic migration being selected. Cryptographic integrity does not resolve this compatibility ambiguity. This is a forward-compatibility and recovery correctness risk; no incompatible backup was observed or imported.

### Proposed solution

Separate and bind the version domains:

1. Keep `format` and `schema_version` for the encrypted envelope/crypto protocol only.
2. Add a distinct `state_schema_version` to the serialized payload and authenticated outer metadata (AAD), with a documented compatibility registry.
3. Record `created_by_release` and migration provenance separately from the schema identifier.
4. Resolve the payload schema before validation; route only through an explicit allow-listed migration chain.
5. Migrations must be pure, deterministic, idempotent, lossless for protected identities, lineage, audit history and financial events, and must produce a new candidate without rewriting the source backup.
6. Validate the migrated candidate with the strict versioned domain validator from RE-216 before staging/restore.
7. Unsupported, downgraded, ambiguous or future state versions must fail closed and remain preserved for Owner review.
8. Apply the same version resolution to primary state, .last-good and local archive recovery; do not let restore and startup silently select different migration behavior.

### Alternative

Use a versioned wrapper around the payload rather than adding a field directly to the legacy state object. The wrapper must still bind the payload schema version cryptographically and maintain an explicit registry. This may ease backward compatibility but requires a lossless legacy adapter.

### Dependencies and resources

- Canonical state schema registry and versioning policy.
- Pure migration planner and typed persistence contract (existing design in `STARTUP_MIGRATION_PERSISTENCE_CONTRACT.md`).
- Historical backup fixtures and source hashes.
- Strict RECOIN validator and cross-record invariant catalogue (RE-216).
- Independent review of identity, canonical-root, descendant-lineage, audit and RECOIN preservation rules.

### Security and data-preservation implications

Do not infer schema from release date, field presence, filename, manifest timestamp or outer envelope version. Do not rewrite historical backup bytes or manifests. Do not drop unknown fields silently. Preserve unsupported payloads unchanged; do not initialize missing wallets, balances, ledgers, identities, or lineage. No live migration or restore is authorized.

### Implementation steps

1. Define envelope version, state schema version and application release as separate typed fields.
2. Inventory known historical state shapes from approved repository fixtures and backup metadata without opening or rewriting user backups.
3. Specify a directed migration graph with explicit source/target versions, deterministic transformation rules and no implicit downgrade.
4. Build pure migration fixtures and verify deterministic output hashes and preservation of unknown/protected records.
5. Add the payload schema version to a new encrypted-backup format version and include it in AAD; retain read-only support for existing envelope v1.
6. Wire the same migration planner into primary startup, local recovery, encrypted import staging and final restore.
7. Revalidate the exact staged bytes/hash and migrated candidate immediately before restore commit.
8. Submit implementation and any format transition for Owner approval before changing production code or creating new backup artifacts.

### Verification and independent acceptance criteria

- Outer envelope version and inner state schema version are independently validated.
- A valid envelope carrying an unsupported or mismatched state schema is rejected before state mutation.
- Every supported historical fixture maps deterministically to one current candidate across primary, .last-good, local archive and encrypted import paths.
- Repeated migration yields identical canonical output and never mutates original bytes.
- Unknown fields, canonical roots, protected descendants, lineage, audit records and RECOIN history are preserved or explicitly blocked for Owner review; nothing is silently discarded.
- Tampering with the payload schema version causes AEAD/AAD verification failure.
- Future-version and downgrade attempts fail closed.
- Exact commit CI passes, and an independent reviewer reproduces fixture hashes and path-equivalence results.

### Approval and exact next action

**Approval:** Owner approval is required before changing state formats, backup formats, migration logic, startup/import/restore behavior or production code. No implementation or backup operation occurred.

**Exact next action:** prepare a versioned payload-envelope proposal and historical fixture inventory for Owner review. Keep existing v1 backups immutable and do not migrate or restore them until the approved compatibility path exists.

## Cycle acceptance and preservation

- **Inspected:** state type, encrypted export envelope, AAD construction, importer version gate and migration path documentation.
- **Investigated:** confirmed outer envelope version does not identify the serialized state schema.
- **Solution designed:** RE-217 has root cause, evidence, alternative, dependencies, security/data implications, implementation steps, verification criteria, approval status and exact next action.
- **Implemented:** no code or format changes.
- **Tested:** no runtime tests executed; static source inspection only.
- **Independently verified:** cross-checked the state interface, export construction and import gate; no independent runtime test.
- **Blocked:** source/format changes await explicit Owner approval.
- **Preservation:** no backups, manifests, user state, wallets, ledger, balances, database, canonical roots, protected descendants or permissions changed.
