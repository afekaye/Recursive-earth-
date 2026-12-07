# Recursive Earth — Encrypted Backup Import, Restore and Identity Integrity Audit

**Cycle:** 110  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source inspection. No export, import, decrypt, restore, backup creation or live state operation performed.

## 1. Positive controls verified

- Encrypted backup format uses AES-256-GCM with authenticated additional data.
- Recovery passphrase KDF uses scrypt with bounded parameters and a minimum passphrase length.
- Import raw/ciphertext/plaintext size limits are enforced.
- Encrypted import preview requires Owner authentication before the dedicated large JSON parser.
- Decryption verifies metadata/AAD, ciphertext authentication, plaintext hash, gzip decompression, JSON parsing, backup structure and temporary-directory reconstruction.
- Restore requires Owner role and explicit confirmation phrase.
- Restore preserves current audit history and writes a completion audit entry.
- Restore attempts exact primary/.last-good rollback if commit fails; CI contains a regression test for a blocked rollback path.

## 2. RE-156 — Encrypted restore accepts snapshots without required RECOIN wallet/ledger state or deep financial invariants

### Root cause/evidence
backupManager.hasValidBackupStructure() checks RECOIN fields only when present and verifies that recoin_wallets/recoin_ledger are arrays if provided. It does not require either array, reject empty wallets when ledger history exists, validate wallet balance buckets, validate ledger entries, or reconcile balances. store.isValidLoadedState() checks users/Owner role/policies/sectors/descendants but does not validate RECOIN fields. confirmEncryptedBackupRestore() uses these structural checks before replacing state.

### Impact
A structurally accepted encrypted backup may omit RECOIN wallet/ledger fields or contain inconsistent financial data. Restoring it can trigger later startup backfill/reseeding (RE-118/119), erase/omit financial history or create unexplained balances.

### Solution
Require a versioned domain validator for every imported state before preview and commit. For RECOIN:
- require wallet and ledger arrays for all post-genesis schema versions;
- reject missing/empty wallets when any ledger history exists;
- validate all balances/amounts/enums/IDs/timestamps;
- enforce cross-record references and double-entry conservation;
- reject snapshots that cannot be reconciled;
- preserve the raw encrypted input and keep RECOIN blocked pending Owner review.

### Alternative
Import non-financial sectors into an isolated staging environment while refusing to activate RECOIN state until a separate verified migration is approved.

### Dependencies/security/data
RE-109, RE-114–117, RE-118/119, versioned schema, accounting validator and Owner approval.

### Verification
Test missing arrays, empty wallets with ledger, malformed entries, negative/NaN/Infinity values, orphan IDs, unbalanced postings and duplicate IDs. Preview and restore must reject without changing current state or backups.

**Approval:** financial import validation and schema changes require Owner review.  
**Exact next action:** add RECOIN domain validation to the backup import acceptance contract.

## 3. RE-157 — Restore verifies primary read-back but not last-good read-back

### Root cause/evidence
confirmEncryptedBackupRestore() writes restoredCandidate to primary using persistToDisk with last-good skipped, then reads back and verifies primary hash/counts. It subsequently writes the .last-good file with atomicWriteFile() and does not read it back or verify its hash before setting this.state and reporting verified_post_restore=true. atomicWriteFile also suppresses directory fsync errors (RE-153).

### Impact
The restore response may report verified_post_restore even though the .last-good copy has not been independently verified or its directory entry durability confirmed. A subsequent primary corruption could leave an unverified recovery copy.

### Solution
Read back .last-good after write, verify exact hash and structure, and verify directory durability according to platform adapter. Only report fully verified restore when primary and last-good both match. Otherwise return committed_degraded, retain primary state in memory, mark redundancy stale and block sensitive writes until redundancy repair is verified.

### Alternative
Use a versioned append-only snapshot store with immutable manifest and two independent verified copies.

### Dependencies/security/data
RE-153/154 typed persistence, backup verification RE-152 and OS-specific durability contract.

### Verification
Inject last-good write, rename, read-back, hash and directory-fsync failures after primary commit. Assert result is committed_degraded, memory matches primary, last-good is not trusted, and no false verified status is returned.

**Approval:** restore/persistence source changes require Owner review.  
**Exact next action:** add last-good read-back verification to restore test matrix.

## 4. RE-158 — Restore does not bind backup identity to current Owner/project or preserve protected descendants

### Root cause/evidence
- isValidLoadedState() accepts any state with at least one user whose role is owner and a string email; it does not require the owner email/ID to match the currently running Owner identity.
- hasValidBackupStructure() checks that an Owner record exists but does not bind it to the current Owner or immutable project identity.
- confirmEncryptedBackupRestore() checks that the actor has role owner and supplied the confirmation phrase, then replaces this.state with restoredCandidate. It does not compare the backup's owner identity, canonical project/root identity or protected descendant records against current state.
- The restore merges audit history but does not preserve current protected descendant records.

### Impact
An Owner can accidentally import a valid encrypted backup from another project or an older snapshot that changes Owner identity, owner_claimed/password state, canonical project identity or protected descendants. This can lock out the original Owner or overwrite protected records, violating the explicit preservation requirements.

### Solution
Bind every backup to an immutable project identity and Owner identity:
- include signed project ID, immutable Owner ID/email hash and schema lineage in backup metadata/AAD;
- compare against current project identity before preview/restore;
- reject cross-project or Owner-mismatch backups by default;
- preserve protected descendant IDs/records and canonical root references from current state, or reject any candidate that changes them;
- provide a separate, explicitly approved recovery workflow for genuine identity migration, never ordinary restore;
- require step-up Owner authentication for restore (RE-134/137).

### Alternative
Restore into a new isolated staging copy and produce a diff; require explicit Owner review of every identity/root/descendant difference before any activation.

### Dependencies/security/data
Immutable project identity registry, protected descendant inventory, backup manifest versioning, Owner step-up, audit and data migration policy.

### Verification
Create synthetic backups with different Owner email/ID, different project ID, missing protected descendants, altered protected records and owner_claimed=false. All must be rejected or staged for explicit identity-recovery approval; current state and protected records remain byte-identical.

**Approval:** identity/root/descendant preservation and restore policy are Owner-reserved. No restore performed.  
**Exact next action:** define immutable backup project/Owner binding and protected-descendant diff checks.

## 5. Restore pre-operation backup requirement

The restore path checks that createPreOperationBackup() returns a manifest, but this is not equivalent to read-back/restorability verification. It remains subject to RE-152/155. Restore must not begin unless the pre-restore backup is independently verified and its manifest ID is recorded in the restore audit.

## 6. Cycle acceptance and preservation

Read-only inspection of backupManager/store restore code and existing CI test design. No export, import, decrypt, restore, backup creation, backup pruning, wallet, ledger, database, permission, secret, canonical root or protected descendant changed. No runtime restore test executed.

RE-156–RE-158 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action.

**Next cycle:** Cycle 111 — inspect encrypted backup export sanitization and secret-leak prevention; verify that all credential/session/private-key/environment-secret classes are excluded or cause export refusal. No export operation.
