# Recursive Earth — Cycle 123: RECOIN Startup, Import and Restore Validation Audit

**Cycle:** 123  
**Main baseline:** `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Documentation branch baseline:** `9186baeb860db09d49b476a93879aa7e3abe32a7`  
**Status:** Read-only source audit. No state file, backup, import, restore, wallet, ledger, database, or balance was read or changed.

## Objective

Trace the same RECOIN financial state through primary startup loading, local-backup recovery, encrypted-backup staging, and Owner-confirmed encrypted restore. Determine whether the validation gates enforce the same financial invariants before a candidate can become live state.

## Evidence inspected

- `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`:
  - `hasValidBackupStructure()`, lines 129–198, validates root/Owner/policy/sector/descendant/audit structure. For RECOIN, it only rejects `recoin_wallets` or `recoin_ledger` when a present field is not an array. It accepts either field being absent and does not inspect individual wallet or ledger entries.
  - Local archive verification uses `hasValidBackupStructure()`; record-count comparison checks users, sectors, descendants, version history, UCRE, RECOIN wallets, RECOIN ledger, checkpoints and audit logs, but omits the two defined counters `quantum_experiments` and `afekaye_sessions` (the separate manifest-count completeness issue is already recorded in RE-172 and is not counted again here).
  - Encrypted import validation calls `hasValidBackupStructure(parsedState)` and the caller-provided `validateState`; the generic structure function is not a financial-domain validator.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`:
  - `isValidLoadedState()`, lines 826–834, checks only root object, users/Owner, policies, sectors and descendants. It does not require or validate RECOIN wallet/ledger arrays or their entries.
  - Local recovery passes this predicate as `validateState` to `recoverStateFromBackups()` (around lines 2476 and 2539).
  - Encrypted import staging passes the same predicate to `decryptAndVerifyEncryptedBackupInIsolation()` (around line 8774).
  - Owner-confirmed restore repeats the structural and generic checks on the staged candidate (around line 8951), then persists it; these checks do not establish RECOIN semantic integrity.
- Existing test `tests/economyAndAtomicAccess.test.ts`, blob `b3fb9c13159eaddf4f742736a7dcfe7d6f20ae9a`, contains a focused guard that refuses a missing wallet array when ledger history exists during a later economy read. This does not demonstrate that malformed/absent financial arrays are rejected by startup, archive verification, encrypted import, or restore before acceptance.
- Prior related findings: RE-118/119/120 in `RECOIN_STARTUP_WALLET_RECONCILIATION_AUDIT.md`; RE-109 in the draft-cloud snapshot audit; RE-172 in the backup schema compatibility audit. This cycle isolates the separate backup/import/restore acceptance boundary and does not claim those earlier findings are resolved.

## RE-216 — Local and encrypted backup recovery can accept semantically invalid or incomplete RECOIN state

### Root cause and supporting evidence

The recovery pipeline composes two permissive predicates rather than one authoritative version-aware state validator:

1. `hasValidBackupStructure()` only checks whether RECOIN fields, if present, are arrays. Missing arrays are accepted; array elements are not validated.
2. `isValidLoadedState()` does not inspect RECOIN at all and is reused as the `validateState` callback for local backup recovery and encrypted import staging.
3. Owner-confirmed encrypted restore repeats these same broad checks before committing the staged candidate.

Consequently, a backup with an absent wallet array, absent ledger array, or arrays containing malformed entries can pass these structural gates if its non-financial root/Owner/sector/descendant shape and cryptographic/checksum checks pass. Hash and gzip verification prove byte integrity relative to the manifest; they do not prove financial-domain correctness. The later economy-read guard is too late to serve as a pre-restore validation gate.

### Impact

A semantically incomplete or malformed backup may be staged and accepted as a restore candidate before the RECOIN read path notices a missing-wallet/history conflict or other invalid state. This can make a restored application partially available while its financial subsystem is inconsistent, or cause later code paths to default, provision, or fail against incomplete financial records. The audit does not establish that any current backup is malformed or that any live restore has occurred.

### Proposed solution

Introduce one authoritative, pure, version-aware state-validation pipeline and require every state ingress path to use it before staging or committing:

1. **Envelope and schema:** require an explicit supported backup/state schema version. Preserve a separately documented legacy-version compatibility map; do not guess a schema from missing fields.
2. **Presence semantics:** distinguish a genuine new-install state, a supported legacy state, an intentionally empty financial subsystem, and missing/malformed historical RECOIN data. Missing arrays in a historical backup must not be silently treated as empty.
3. **Record validation:** validate every wallet and ledger entry using strict object shape, required identifiers, enumerations, timestamps, safe integer monetary units, finite/non-negative bucket rules, and bounded strings/arrays. Reject duplicate IDs and unknown financial state transitions.
4. **Cross-record invariants:** verify wallet ownership/reference integrity, ledger wallet references, balanced debit/credit groups where the event model requires them, valid transaction/event IDs, loan/contribution links, and no unexplained opening balance. Do not infer missing postings or repair balances automatically.
5. **Read-only reconciliation:** produce a candidate report containing source checksum, schema version, wallet/ledger counts, duplicate/orphan findings, bucket totals, posting totals, and unresolved differences. Preserve all original candidate bytes and identifiers.
6. **Ingress consistency:** use the same validator for primary startup, `.last-good`, local archive verification/recovery, encrypted import staging, final pre-restore validation, and any future cloud hydration. Re-run it immediately before commit to protect against staged-file substitution.
7. **Fail closed:** if financial validation fails, keep the candidate isolated, preserve it and its verification evidence, block RECOIN mutations and restore commit, and present an Owner-readable report. Do not rewrite invalid financial fields to empty arrays or default balances.
8. **Controlled recovery:** permit an explicit Owner-reviewed reconciliation plan only after the original bytes/checksum and a verified independent recovery copy are recorded. Any approved financial genesis or opening balance must have explicit provenance and paired postings.

### Alternative

Quarantine the RECOIN subdocument and keep unrelated application sectors in a restricted read-only mode only if the application can prove that no UI, background task, API, or startup migration can mutate or display unverified financial values as spendable. Otherwise, reject the entire restore candidate until a complete verified recovery is available. The alternative must never silently omit or reset financial history.

### Dependencies and resources

- Canonical RECOIN wallet/ledger schema and invariant catalogue (RE-012, RE-131 and append-only ledger design).
- Explicit state/backup schema-version policy and legacy fixture corpus (RE-172).
- Typed startup/import/restore validation result and quarantine/read-only readiness state.
- Isolated test harness with disposable temporary directories and synthetic states; failure injection for malformed and semantically inconsistent records.
- Independent accounting review before any approved migration or financial reconstruction.

### Security and data-preservation implications

Validation must be pure and must not mutate candidate objects. Do not overwrite source archives, manifests, quarantine artifacts, original state files, or historical ledger entries. Do not trust a manifest count or checksum as proof of semantic correctness. Never auto-seed Treasury, reserve, user, or descendant balances. No production import, restore, database operation, or balance change is authorized by this proposal.

### Implementation steps

1. Define versioned schemas and invariants from existing RECOIN contracts without changing current data.
2. Implement a pure validator returning typed errors and a reconciliation summary; keep it isolated from persistence.
3. Add fixtures for absent arrays, wrong-type fields, malformed entries, negative/fractional/unsafe numbers, duplicate IDs, orphan references, unbalanced postings, missing genesis provenance, unsupported schema versions, and valid legacy versions.
4. Wire the validator into each ingress path in a dedicated Owner-reviewed change; preserve the existing original bytes and fail-closed behavior.
5. Add pre-commit revalidation of the exact staged file digest and parsed candidate.
6. Add tests asserting rejected candidates cause no state-file, `.last-good`, manifest, archive, wallet, ledger, or balance mutation.
7. Independently review the diff and test results on the exact commit; run platform-specific recovery tests before any production approval.

### Verification and independent acceptance criteria

- Identical financial validation decisions across startup, `.last-good`, local archive, encrypted import, final restore and cloud hydration.
- Missing or malformed historical wallet/ledger data is rejected before any state commit; only an explicitly supported new-install/legacy schema can follow its documented path.
- No malformed record is normalized to `[]`, no balance is seeded, and no ledger event is dropped.
- Invalid IDs, numeric values, references, transaction groupings and schema versions are rejected deterministically.
- Valid historical fixtures round-trip byte-for-byte or through an explicitly versioned lossless transformation with a recorded mapping.
- Failure injection proves all files and backup artifacts remain unchanged when validation or pre-restore backup fails.
- Exact commit CI passes; an independent reviewer verifies the same test fixtures and confirms no live data was used.

### Approval and exact next action

**Approval:** Owner approval is required before changing startup, import, restore, financial validation, backup semantics, or production code. This cycle made no source changes and no restore/import attempt.

**Exact next action:** prepare the versioned RECOIN ingress-schema proposal and isolated fixture matrix for Owner review; then, if approved, implement the pure validator and wire it into all state-ingress paths. Until then, keep the finding open and treat all unvalidated backup candidates as not proven financially safe to restore.

## Cycle acceptance and preservation

- **Inspected:** current-main source blobs and existing tests; prior related audit documents.
- **Investigated:** validation paths from local recovery and encrypted import through Owner-confirmed restore.
- **Solution designed:** RE-216 includes root cause, evidence, alternative, dependencies, implications, steps, verification, approval and next action.
- **Implemented:** no code changes.
- **Tested:** no runtime tests executed in this cycle; static source inspection only.
- **Independently verified:** source paths were cross-checked between the store and backup manager; no independent runtime validation performed.
- **Blocked:** implementation awaits explicit Owner approval; no safe direct correction was authorized.
- **Data preservation:** no user data, state file, backup, manifest, wallet, ledger, canonical root, descendant, database, permission or production setting was changed.
