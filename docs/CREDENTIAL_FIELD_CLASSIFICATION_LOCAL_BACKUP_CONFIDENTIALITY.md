# Recursive Earth — Credential Field Classification and Local Backup Confidentiality Review

**Cycle:** 84  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Source-only field classification. No password hashes, environment values, credentials, backup files or runtime state were read.

## 1. Persisted field classification

### `password_hash`
- Declared on `EcosystemUser` in `src/types/recursiveEarth.ts` and written by claimOwnerPassword/createLoveUser/updateUserGovernance.
- `server/store.ts` uses `hashSecret()` to store a salted password verifier, not the plaintext password.
- It is required to preserve existing account authentication during a full restore, so blindly stripping it would break identity continuity.
- It remains highly sensitive credential-verifier material and must only be present in appropriately protected backups.

### `api_key_secret`
- `ExternalAuthMechanism` enum value describing an authentication mechanism; it is not itself a secret value.

### `secret_env_var`
- Connector catalog metadata naming the environment variable that should supply a credential (e.g. GOOGLE_CLIENT_ID, MICROSOFT_GRAPH_TOKEN, MESSAGING_WEBHOOK_SECRET, CLOUD_STORAGE_ACCESS_KEY, STRIPE_SECRET_KEY).
- The value is not stored in the catalog field. Treat as configuration metadata; do not mistake it for a secret value.

### `credential_configured`
- Boolean configuration indicator; not a credential.

### `credentials`
- Occurrences found in request/auth/provider handling and local method variables; no corresponding persisted `credentials` field was established in the inspected RecursiveEarthState type.
- Continue to ensure request credential objects are never copied into state or audit details.

### Request-only fields
- `password`, `new_password`, `claim_secret` are accepted as method/API inputs and transformed/validated; they must never be persisted or written to audit logs.
- Preserve only the salted `password_hash` verifier where required for restore.

## 2. RE-098 — Local backup archives contain full state without backup-level encryption

### Root cause and evidence
- `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`: createBackupBundle() around line 302 serializes the complete state with JSON.stringify and gzip-compresses it; it does not encrypt the local archive or run the encrypted-export sanitizer.
- The same function writes the archive and manifest using atomicWriteFile().
- backupManager.atomicWriteFile() around line 48 opens temporary files with mode 0600, fsyncs, renames and best-effort fsyncs the directory. Directory creation uses default process umask permissions; no explicit 0700 mode was found in this helper.
- The state includes user password_hash verifiers and private user/session/security/audit information. Encrypted export uses a separate AES-256-GCM envelope, but local backup bundles are plain gzip plus hashes.

### Impact
Local backup confidentiality relies on filesystem ACLs/permissions and underlying volume encryption. If the backup directory is copied, synced, exposed through a weak host account, or stored on an unencrypted device, password verifiers and private state may be available for offline inspection/cracking. No exposed backup or credential compromise was observed.

### Solution
Define two protected backup classes:
1. **Local recovery snapshots:** preserve full restore state but encrypt at rest using a securely managed OS keystore/KMS key or a separately managed Owner recovery key; enforce directory mode/ACL (0700 where supported) and file mode 0600; do not store the decryption key beside the archive.
2. **Owner-exported encrypted backups:** retain the AES-256-GCM envelope and explicit recovery passphrase flow.

If encryption cannot be enabled immediately, require verified encrypted-volume protection and strict OS ACLs, and warn/fail backup readiness when the storage protection cannot be established. Do not silently remove password hashes or other required identity state.

### Alternative
Keep gzip snapshots only on a verified encrypted filesystem/volume with explicit ACL checks and no cloud-sync/shared-folder placement. This is a weaker platform-dependent fallback and must be clearly marked.

### Dependencies/security/data
Cross-OS key storage adapters, key recovery/rotation policy, local directory ACL verification, backup format versioning, restore compatibility and disk-encryption capability detection. Preserve all existing backups; do not rewrite old archives without a verified migration plan.

### Verification
- Inspect file/directory permissions on Linux, Windows and macOS test environments.
- Verify local backup bytes are encrypted (no recognizable plaintext JSON/password_hash strings) when encryption mode is enabled.
- Verify keys are not stored beside backup files or included in state.
- Restore encrypted local snapshot in an isolated environment and verify identity/password verifier preservation.
- Simulate unavailable keystore/key loss; fail safely and never overwrite/delete old backups.
- Confirm cloud-sync/shared-directory policy and user-visible backup protection status.

**Approval:** local backup format, key management and platform ACL changes require Owner approval. No change made.  
**Exact next action:** decide whether local snapshots must be encrypted by application-level key or whether verified encrypted-volume/OS ACL protection is acceptable for the first release.

## 3. RE-096/097 refinement

- Keep password_hash only as a protected credential verifier under the approved backup confidentiality policy; do not classify it as a live reusable token.
- Expand the central secret registry to include the source-referenced DATABASE_URL, IBM_QUANTUM_TOKEN, IONQ_API_KEY and RECURSIVE_EARTH_OWNER_CLAIM_SECRET after Owner/service classification.
- Keep secret_env_var and api_key_secret as metadata/enum fields; do not strip them blindly if they are required to restore connector configuration.
- Add field-level synthetic tests so credential metadata, secret values and request-only fields are treated differently.

## 4. Cycle acceptance and preservation

Source-only inspection. No password hashes, passphrases, environment values, credentials, backups, user data or runtime state were read. No tests run; no source, backup, database, permission, canonical-root or protected-descendant changes.

RE-098 has root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. RE-096/097 are refined with a field classification. No issue is marked fixed.

**Next cycle:** Cycle 85 — inspect backup path creation, directory permissions, symlink/path traversal defenses and filesystem adapter portability across OSes; keep all operations read-only.
