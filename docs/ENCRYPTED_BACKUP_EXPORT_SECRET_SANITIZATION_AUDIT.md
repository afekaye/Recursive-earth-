# Recursive Earth — Encrypted Backup Export Sanitization and Secret-Leak Audit

**Cycle:** 111  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only sanitizer review. No backup export or secret access performed.

## 1. Positive controls verified

- Encrypted export uses AES-256-GCM with AAD bound to format/schema/backup ID/timestamp/plaintext hash/compressed hash/counts.
- Scrypt uses random 32-byte salt, random 12-byte IV and bounded KDF parameters; derived key buffer is zeroed in finally.
- Encrypted export requires a recovery passphrase of at least 12 non-whitespace characters.
- The sanitizer removes several exact secret-key names and scans serialized JSON for a configured list of runtime environment secret values.
- Decryption verifies GCM authentication and plaintext/compressed/ciphertext hashes.

## 2. RE-159 — Owner claim secret is absent from the runtime export secret scan

### Root cause/evidence
server/backupManager.ts defines RUNTIME_ENV_SECRET_NAMES with GEMINI_API_KEY, Supabase keys/tokens/URL, SESSION_SECRET, RECURSIVE_EARTH_OWNER_PASSCODE, RECURSIVE_EARTH_IP_VAULT_SECRET and RECURSIVE_EARTH_SIGNING_SECRET. It does not include RECURSIVE_EARTH_OWNER_CLAIM_SECRET, which is used by the Owner claim flow in server.ts.

The exact forbidden-key regex also does not match owner_claim_secret or ownerClaimSecret.

### Impact
If an Owner claim secret is ever accidentally copied into state under an unrecognized field name, the runtime secret scan will not detect it and the key sanitizer may not remove it. No such value was found or exported in this read-only review.

### Solution
Maintain a central, versioned secret inventory shared by runtime configuration and backup sanitizer. Include every Owner claim/passcode/session/signing/IP-vault/Supabase/Gemini secret. Add explicit forbidden patterns for owner_claim_secret and related aliases. Fail export if any known secret value is found.

### Alternative
Never allow runtime secrets into application state at all; enforce this with state schema and runtime secret scanning.

### Dependencies/security/data
Central secret registry, env-name inventory, sanitizer tests and safe redaction audit.

### Verification
Set synthetic values for every known secret environment variable; embed each value under varied nested field names; sanitizer must remove known secret fields or abort export. Verify no actual environment secret is printed or copied into test artifacts.

**Approval:** sanitizer source changes require Owner review.  
**Exact next action:** centralize environment secret inventory and add Owner claim secret to the test matrix.

## 3. RE-160 — Exact-key sanitizer does not cover generic credential and key aliases

### Root cause/evidence
FORBIDDEN_EXPORT_KEY_REGEX is anchored to a limited list of exact field names. It includes session/access/refresh tokens, API keys, service-role keys, signing/vault secrets, server credentials and private keys. It does not match common aliases such as auth_token, oauth_token, id_token, authorization, password_hash, passwordHash, encryption_key, hmac_key, jwt_secret or owner_claim_secret.

User password_hash is present in the application user model. It is a credential verifier, not plaintext, and appears to be retained in the encrypted backup to preserve account continuity. This should be an explicit policy decision rather than an accidental omission.

### Impact
New or nested credential fields may be exported unless they exactly match the current list or one of the small runtime secret values. Password hashes may be exposed if an encrypted backup passphrase is weak or the backup is mishandled.

### Solution
Create a typed export policy by field classification:
- always exclude bearer/access/refresh/ID/OAuth tokens, authorization headers, private keys, signing keys, passwords and runtime secrets;
- preserve password hashes only if Owner explicitly approves account-continuity semantics, and only inside strongly encrypted backups;
- reject unknown credential-like field names by default;
- produce a redaction manifest listing field paths/counts, never values;
- keep a strict allowlist for fields permitted in exported state.

### Alternative
Export a sanitized account snapshot without password hashes and require users to reset credentials after restore; this trades continuity for reduced credential exposure and requires Owner approval.

### Dependencies/security/data
User identity continuity, encrypted backup policy, recovery flow RE-142, secret inventory and schema evolution.

### Verification
Nested aliases, camelCase/snake_case, arrays, mixed-case names, unknown credential-like keys and password hashes must match the approved policy. Confirm no token/private key/authorization value survives export; confirm restore behavior for retained/omitted password hashes.

**Approval:** credential export policy requires explicit Owner approval.  
**Exact next action:** define whether password hashes are retained in encrypted backups and add a strict allowlist/redaction manifest.

## 4. RE-161 — JSON round-trip can silently coerce invalid state during export

### Root cause/evidence
sanitizeStateForEncryptedExport() clones state using JSON.parse(JSON.stringify(state)). JSON serialization drops undefined object fields and converts NaN/Infinity to null. hasValidBackupStructure() performs only structural checks and does not deeply validate RECOIN numeric fields/policy values before serialization.

### Impact
An invalid in-memory numeric field can be silently converted to null in the exported backup. The backup can then pass hash/authentication checks while representing a different state from the original runtime state. This could conceal RE-112/113 data corruption.

### Solution
Validate the full typed/domain state before serialization. Reject non-finite numbers, undefined required fields, unsupported values, malformed dates and inconsistent financial invariants. Canonicalize deterministically and compare an explicit source-state hash with the serialized representation. Do not silently normalize financial fields.

### Alternative
Use a schema-aware canonical serializer that rejects unsupported/non-finite values and emits a validation report.

### Dependencies/security/data
Domain schemas, RE-109/112/156 validation, canonical serialization and versioned migration rules.

### Verification
Test NaN, ±Infinity, undefined required fields, invalid timestamps, circular references, duplicate IDs and inconsistent balances. Export must fail before creating ciphertext and leave source state untouched.

**Approval:** export schema/validation changes require Owner review.  
**Exact next action:** add a strict export validation gate before JSON serialization.

## 5. RE-162 — Runtime secret scanning is an explicit allowlist, not a complete secret detector

### Root cause/evidence
The sanitizer checks only the listed RUNTIME_ENV_SECRET_NAMES values (when length >=8) by substring search in rawJson. It does not inspect all environment variables, detect PEM/JWT formats generically or recognize arbitrary custom secret names.

### Impact
A newly introduced secret environment variable may be omitted from the scan list. An unrecognized token/private key may be exported if it is stored under an unrecognized key name.

### Solution
Use the central secret registry from RE-159 and add pattern-based detection for private-key blocks, JWT-like values, bearer authorization headers and known provider token formats. Pattern detection is a secondary safety net; the typed allowlist remains primary. Never include raw secret values in logs.

### Alternative
Keep secrets entirely outside the application state model and require a strict allowlist for exportable state fields.

### Dependencies/security/data
Central secret inventory, secret format classifiers, test fixtures and false-positive handling.

### Verification
Synthetic PEM, JWT, bearer token, provider secret and custom env secret fixtures must be excluded or cause export refusal. No test uses production secrets.

**Approval:** secret classification/export policy requires Owner review.  
**Exact next action:** define the complete runtime secret inventory and generic pattern tests.

## 6. Cycle acceptance and preservation

Read-only source review of backupManager.ts, server.ts and user state types. No export, decryption, backup file, environment secret, credential, account, database, permission, canonical root or protected descendant was accessed or changed.

RE-159–RE-162 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Existing AES-GCM/AAD/hash/KDF controls are documented as positive controls.

**Next cycle:** Cycle 112 — inspect encrypted backup import's secret sanitization and credential restoration semantics, including password hashes, revoked sessions and owner claim state; ensure restore cannot re-enable revoked sessions or reset Owner claim unexpectedly. No import/restore operation.
