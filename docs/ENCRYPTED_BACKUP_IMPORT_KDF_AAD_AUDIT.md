# Recursive Earth — Encrypted Backup Import, KDF/AAD and Staged Restore Audit

**Cycle:** 112  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source/test audit. No encrypted bundle was generated/imported; no passphrase, staging file, live state or backup was accessed.

## 1. Evidence inspected

- `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`:
  - encrypted format is `recursive-earth-encrypted-backup-v1`, schema `1.0.0`;
  - exporter uses AES-256-GCM and sets `aad_bound: true`;
  - importer sets GCM AAD only when `parsedBundle.crypto.aad_bound` is truthy; it does not require the flag to be exactly true;
  - importer accepts scrypt parameters in broad ranges (N 16,384–131,072, r 1–16, p 1–8, key length 32) and calls synchronous `crypto.scryptSync` with a 64 MiB maxmem;
  - encrypted gzip decompression correctly uses `maxOutputLength: MAX_IMPORT_PLAINTEXT_BYTES` (128 MiB);
  - input/ciphertext/plaintext size limits are 64 MiB / 48 MiB / 128 MiB;
  - decrypted state is written to a unique `re-import-stage-*` directory with mode-restricted atomic writes and chunked SHA-256 read-back verification.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`:
  - `previewEncryptedBackupImport` requires Owner role, serializes previews, stages a 15-minute in-memory session, and validates state with the minimal `isValidLoadedState`;
  - `confirmEncryptedBackupRestore` requires Owner role and exact phrase `CONFIRM RESTORE LIVE STATE`, checks stage expiry/expected backup ID, rechecks staged file SHA-256 and structure, and requires a non-null pre-operation backup manifest;
  - the pre-operation backup is not required to have a read-back verification receipt before restore proceeds;
  - imported state is not passed through the normal startup migration/defaulting pipeline before commit.
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`: preview, confirm and cancel routes are protected by `requireAuth` and `requireOwner`.
- `ws1_ws2_hardening.test.ts`, blob `7cf1b90aea6643c3f66468e8c3c8f52ebb370eb8`: contains a successful encrypted export/import/restore test, malformed-envelope rejection cases and exact-byte rollback assertions. No tests were found for AAD flag false/missing, high-cost accepted scrypt profiles, migration of older encrypted state, or pre-restore backup verification failure.

## 2. Positive controls verified

- AES-256-GCM authenticated decryption and tag verification are required.
- Exporter sets AAD binding and includes format, schema version, backup ID, creation time, integrity hashes and counts in AAD.
- Ciphertext and plaintext hashes are checked.
- Encrypted decompression has an explicit 128 MiB output ceiling, preventing an unbounded gzip expansion in this path.
- Salt, IV and authentication-tag hex lengths are validated.
- Input/ciphertext/plaintext size limits are enforced.
- Decrypted plaintext is written into a unique staging directory and re-read/hash-verified before use.
- Stage sessions expire after 15 minutes; only five are retained in memory. Startup cleanup removes leftover `re-import-stage-*` temporary plaintext directories, not the original encrypted backup file.
- Preview and restore are Owner-only; live restore requires the exact confirmation phrase and a staged payload hash check.

## 3. RE-176 — AAD binding is optional in the importer although v1 exporter always enables it

**Status:** Revalidated unresolved finding RE-094.

### Root cause and evidence

The exporter always sets `crypto.aad_bound: true`. The importer conditionally calls `decipher.setAAD(...)` only if the flag is truthy. The outer manifest validation requires crypto fields but does not require `aad_bound === true`. A v1 bundle with the flag false or missing is therefore accepted into the no-AAD decryption path if its ciphertext/tag were produced that way.

### Impact

In the no-AAD path, GCM still authenticates the ciphertext, but envelope metadata such as backup ID and creation time is not cryptographically bound to that ciphertext. This weakens provenance/integrity semantics within a format whose exporter promises AAD binding. It does not by itself permit ciphertext modification without a valid GCM tag.

### Solution

For schema v1, require `aad_bound === true` and reject false, missing or non-boolean values before KDF/decryption. Keep the AAD construction canonical and versioned. If a genuine legacy no-AAD format must be supported, assign it a separate explicit schema version and visibly mark its reduced metadata assurance; never silently downgrade v1.

### Alternative

Accept a legacy no-AAD envelope only through a separate Owner-confirmed import mode that cannot be confused with v1 and records the reduced provenance assurance.

### Dependencies/security/data implications

Requires schema compatibility decision and regression fixtures. No passphrase or bundle data should be logged. Existing v1 exports already set true and remain compatible.

### Verification

Test valid AAD-bound v1; flag false; missing flag; string/number flag; modified backup ID/time/counts; modified ciphertext/tag. Only the valid AAD-bound v1 bundle should pass normal import.

**Approval:** cryptographic format behavior requires Owner review.  
**Exact next action:** require `aad_bound === true` for v1 in a reviewed patch and add downgrade tests.

## 4. RE-177 — Broad scrypt parameters plus synchronous derivation permit avoidable CPU/event-loop pressure

**Status:** Revalidated unresolved finding RE-095.

### Root cause and evidence

The exporter uses fixed `N=32768, r=8, p=1, key_len=32`, but the importer accepts much broader N/r/p ranges and derives the key with synchronous `scryptSync`. The 64 MiB maxmem bounds memory but does not enforce the exporter's intended work profile; accepted p values up to 8 and larger N values can substantially increase CPU work. Synchronous derivation blocks the Node event loop during import preview.

### Impact

A crafted encrypted bundle can request an unnecessarily expensive but accepted KDF profile and temporarily block the application process while an Owner previews it. The import-in-flight flag serializes imports but does not make the synchronous work non-blocking.

### Solution

For schema v1, require the exact exported profile `N=32768, r=8, p=1, key_len=32`. Future profiles must use a new schema/profile identifier with explicit aggregate work and memory ceilings. Use asynchronous `crypto.scrypt` or a bounded worker for expensive derivation, with one in-flight import, timeout/cancellation and Owner-visible progress.

### Alternative

Keep synchronous derivation only if exact v1 parameters are enforced and import runs in a dedicated worker process with a hard execution limit.

### Dependencies/security/data implications

Requires cryptographic format policy, async KDF handling and worker resource limits. Do not lower encryption strength silently or make legacy exports unreadable without a versioned compatibility path.

### Verification

Test exact v1 profile, each out-of-profile N/r/p value, maxmem boundary, repeated import attempts and cancellation. Confirm invalid profiles are rejected before KDF, the event loop remains responsive, memory stays within limit and valid current exports remain importable.

**Approval:** KDF/profile and runtime execution changes require Owner review.  
**Exact next action:** define the v1 fixed profile and async KDF design; add resource-bound tests.

## 5. RE-178 — Encrypted restore accepts minimal legacy state without running normal state migrations

**Status:** Revalidated recovery gap RE-173 on the encrypted import path.

### Root cause and evidence

The decrypt/stage path passes `isValidLoadedState`, which checks a minimal subset of state fields. `confirmEncryptedBackupRestore` repeats that minimal validation, then merges audit events and writes the staged candidate. It does not call the migration/defaulting pipeline used when loading a valid primary state.

### Impact

An older encrypted backup can pass minimal validation while lacking optional fields/defaults required by current modules. A live restore can therefore replace the current state with a partially migrated candidate.

### Solution

Run the same versioned, pure, idempotent migration/normalization pipeline for encrypted imports as for primary and local-backup recovery. Generate a separate migrated candidate, validate all current invariants and counts, preview the migration diff, and commit only after Owner confirmation. Preserve the original staged plaintext and encrypted source bytes until the restore outcome is verified; do not mutate the original encrypted bundle.

### Alternative

Reject encrypted state schemas older than the current supported version until explicit migration adapters and fixtures are available. Preserve the bundle for later migration.

### Dependencies/security/data implications

Requires versioned state schema, shared migration pipeline and migration diff. Preserve Owner identity, canonical roots, protected descendants, RECOIN balances/ledger and audit history exactly unless a separately approved migration defines a safe transformation.

### Verification

Import synthetic encrypted backups from each supported historical state schema. Compare normalized results with primary/last-good recovery. Inject migration failure and assert no live state or last-good write occurs. Assert original encrypted bytes remain unchanged.

**Approval:** restore/migration changes require explicit Owner approval.  
**Exact next action:** include encrypted imports in the shared state migration design from RE-173.

## 6. RE-179 — Live restore proceeds on a non-null pre-operation manifest without proving it is recoverable

**Status:** Revalidated unresolved finding RE-169 in the encrypted restore gate.

### Root cause and evidence

`confirmEncryptedBackupRestore` calls `createPreOperationBackup` and blocks only if the return value is null. `createPreOperationBackup` currently returns a manifest after file writes without read-back verification. A non-null manifest is therefore not proof that the pre-restore backup can be recovered.

### Impact

The Owner can be allowed to proceed with a live restore without an independently verified pre-operation recovery copy. Exact-byte in-process rollback helps, but it does not replace a verified backup for process/device failure during restore.

### Solution

Require a typed `verified_and_recoverable` receipt from read-back verification before any live restore write. If backup verification fails or cannot run, abort before candidate write and preserve all existing state/backup files.

### Alternative

Use an independently verified exact-byte snapshot of primary and last-good plus a separately verified archive, but the archive receipt must still be proven before restore begins.

### Dependencies/security/data implications

Depends on RE-169 staged backup creation and RE-164 no-pruning rule. Never delete old backups to make room. Never interpret a manifest's existence as verification.

### Verification

Inject archive/manifest write corruption and read-back failure. Assert restore stops before the primary candidate write, previous primary/last-good bytes remain unchanged, and no success audit event is emitted.

**Approval:** live restore gate changes require Owner approval.  
**Exact next action:** make verified pre-operation backup receipt a mandatory restore precondition.

## 7. Staging lifecycle and cleanup assessment

The current staging cleanup is scoped to `re-import-stage-*` temporary directories containing decrypted plaintext. The constructor removes leftover stage directories after restart because the active stage map is in memory and cannot be resumed. Normal stage expiry is 15 minutes; a maximum of five staged imports is retained. The original encrypted input bundle is not deleted by this cleanup path. This is a reasonable plaintext minimization control, but the UI should clearly state that a server restart or stage expiry requires re-verification/re-upload; do not describe staged import as durable backup storage.

## 8. Cycle acceptance and preservation

Read-only source/test inspection. No encrypted export, import, decryption, passphrase entry, stage creation, stage cleanup, restore, live state mutation, backup access, database, permission, canonical-root or protected-descendant operation occurred. No tests run.

RE-176–179 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Existing size limits, bounded decompression, authenticated encryption, stage hash checks and Owner confirmation remain positive controls.

**Next cycle:** Cycle 113 — inspect encrypted export sanitization and secret-leak prevention against all runtime environment keys, nested state fields, log/audit content and user-provided metadata; identify false negatives and unsafe error disclosure. No export or secret access.
