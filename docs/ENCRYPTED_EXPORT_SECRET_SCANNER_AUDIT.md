# Recursive Earth — Encrypted Export Sanitization and Secret-Leak Prevention Audit

**Cycle:** 113  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source/configuration audit. No environment secret values were read, no export was generated, and no user state was modified.

## 1. Evidence inspected

- `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`:
  - `FORBIDDEN_EXPORT_KEY_REGEX` is anchored to exact property names.
  - `RUNTIME_ENV_SECRET_NAMES` contains nine fixed names: GEMINI_API_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY, SUPABASE_ACCESS_TOKEN, SUPABASE_DB_URL, SESSION_SECRET, RECURSIVE_EARTH_OWNER_PASSCODE, RECURSIVE_EARTH_IP_VAULT_SECRET and RECURSIVE_EARTH_SIGNING_SECRET.
  - `stripForbiddenExportKeys` recursively strips matching property names.
  - `sanitizeStateForEncryptedExport` validates the original state, clones/strips it, serializes JSON, and checks only the listed current environment values when their trimmed length is at least eight characters.
  - Sanitization does not perform a second structural validation after keys are removed.
  - Export error text reports the environment variable name but does not echo the secret value.
- Runtime environment references inspected without reading values:
  - `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`;
  - `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`;
  - `server/security.ts`, blob `56a6032d9ed2dad5121737139d649e19261c70ae`;
  - `server/ipProtection.ts`, blob `e20812dbf688ba3ac82c7253a2e6c1e7e392d6cc`;
  - `server/gemini.ts`, blob `49f6844a2bb2b8e225ec49905a7b709f557e7e63`;
  - `server/quantumEngine.ts`, blob `673e52b18258e2a7f64e569c80b821132e3067ec`;
  - `vite.config.ts`, blob `db258d0252e548dc7e7c2ef336449207e617a33a`.
- Additional runtime environment names found in source but absent from the export secret list include `RECURSIVE_EARTH_OWNER_CLAIM_SECRET`, `DATABASE_URL`, `IBM_QUANTUM_TOKEN` and `IONQ_API_KEY`. `AWS_BRAKET_ROLE_ARN` is a sensitive infrastructure identifier, although not itself an API secret.
- Persisted `StoredUser.password_hash` is a salted scrypt verifier, not a plaintext password. It remains in the encrypted state to preserve account restoration. `owner_passkeys` currently stores metadata only, not credential private keys.
- `ws1_ws2_hardening.test.ts`, blob `7cf1b90aea6643c3f66468e8c3c8f52ebb370eb8`, contains project ZIP exclusions and encrypted backup import/restore tests, but no direct tests of `sanitizeStateForEncryptedExport`, the runtime secret inventory or nested secret false negatives.

## 2. RE-181 — Runtime secret inventory still omits credentials (revalidation of earlier RE-097)

### Root cause and evidence

The fixed `RUNTIME_ENV_SECRET_NAMES` list does not include:
- `RECURSIVE_EARTH_OWNER_CLAIM_SECRET` — used by Owner first-run claim authorization;
- `DATABASE_URL` — can contain database username/password credentials;
- `IBM_QUANTUM_TOKEN` — configured as the IBM Quantum adapter credential;
- `IONQ_API_KEY` — configured as the IonQ adapter credential.

The quantum adapter resolves provider credentials dynamically through `spec.env_secret_name`, so the scanner's fixed list can drift from the provider registry. `AWS_BRAKET_ROLE_ARN` is also present as a cloud role identifier and may merit metadata redaction.

### Impact

If one of these values is copied into persisted state, audit detail or user metadata, the current environment-value scan will not detect it. This is a false-negative path; no environment value was read or found in a backup.

### Solution

Create a single server-side secret registry that classifies all runtime variables as secret, sensitive identifier, public configuration or non-sensitive setting. Use it for runtime configuration, health reporting and encrypted-export scanning. Include all current secret names and require every newly added provider credential to register itself with this central policy. Never log secret values.

### Alternative

Maintain a generated allowlist derived from typed provider/configuration declarations and fail CI when any secret-bearing environment reference is not represented in the export scanner registry.

### Dependencies/security/data implications

Requires central secret classification, dynamic quantum-provider integration and CI consistency checks. Do not serialize the secret registry's values into backups. The encrypted export must continue preserving only the necessary account verifier hashes under encryption.

### Verification

For each registered secret name, inject a unique synthetic value into a test environment and place it in nested state, audit detail and user metadata. Assert export aborts without echoing the value. Add a CI test that compares all statically/dynamically referenced secret environment names with the registry.

**Approval:** sanitizer and central secret-registry changes require Owner review.  
**Exact next action:** produce a complete source-derived secret inventory and a generated consistency test.

## 3. RE-182 — Exact-key matching and direct substring checks miss nested/renamed/encoded credential material

### Root cause and evidence

The forbidden-key regex is anchored to exact names. It can match `api_key`, `private_key`, `access_token` and several specific variants, but it does not match common variants such as `ionq_api_key`, `ibm_quantum_token`, `owner_claim_secret`, `database_url`, `private_key_pem`, `oauth_client_secret`, `client_secret` or prefixed/suffixed names. The value scanner only searches the JSON serialization for the current values of the nine listed environment variables; it skips values shorter than eight characters and does not normalize/decode values before comparison.

Arbitrary strings in audit logs, error details, notes, descriptions, user-provided metadata and nested payloads are recursively traversed as objects but are not scanned for general credential patterns.

### Impact

A secret stored under a benign or unrecognized field name, a short credential, or an escaped/encoded representation can pass the sanitizer. Exact key filtering alone does not establish that all nested credential material has been removed.

### Solution

Use a two-layer export policy:
1. A schema-aware field classification registry that identifies secret, credential verifier, encrypted secret, public key, identifier and ordinary data.
2. A value scanner that inspects string leaves in the original object before serialization for known secret values and high-confidence credential patterns (Bearer tokens, database URLs with credentials, PEM private-key blocks, provider API-key formats and signing material).

Normalize safely for detection (JSON escape decoding, URL/base64/hex representations where appropriate), keep a bounded scan size and never echo detected values. Treat uncertain matches as export-blocking and provide a safe field path in the error.

### Alternative

Use a strict export allowlist of state fields, with an explicit encrypted-only exception for fields required for account restoration. This is stronger than a broad denylist but requires ongoing schema maintenance.

### Dependencies/security/data implications

Requires a typed field sensitivity registry, safe value-pattern rules, redacted diagnostics and false-positive tests. Do not remove fields required for account recovery without Owner approval. Keep `password_hash` only inside the authenticated encrypted payload; never include plaintext passwords or live session tokens.

### Verification

Test nested fields with known secret values under benign names, prefix/suffix variants, short values, JSON-escaped strings, URL-encoded/base64/hex forms, Bearer tokens and PEM blocks. Assert no secret is included in serialized plaintext and no error/log contains the secret. Verify legitimate ordinary notes and non-secret identifiers remain exportable.

**Approval:** export policy changes require Owner review.  
**Exact next action:** design a typed sensitivity registry and redacted recursive string scanner.

## 4. RE-183 — Sanitized state is not revalidated after forbidden fields are removed

### Root cause and evidence

`sanitizeStateForEncryptedExport` runs `hasValidBackupStructure(state)` before cloning and stripping. It does not run the structural validator again on the sanitized object before computing hashes/counts and returning it.

### Impact

If a future schema adds a required field whose name matches the forbidden-key policy, or if the policy is broadened, sanitization can remove a required field and still produce an encrypted bundle. The export could be cryptographically valid but semantically incomplete or unrestorable.

### Solution

Run the full current export-state validator after sanitization, including required collections, owner identity, descendant lineage, RECOIN accounting invariants and version-specific migration rules. Return an explicit failure if any required data was removed. Maintain an allowlist for sensitive fields intentionally retained only inside the encrypted envelope.

### Alternative

Build the sanitized export through a typed serializer that selects approved fields and validates the output type at compile time and runtime.

### Dependencies/security/data implications

Requires export-specific schema validation and tests. Preserve all source state; sanitization must operate on a clone only.

### Verification

Inject forbidden-key names into required and optional nested locations. Assert the export aborts if sanitization would invalidate required state, and succeeds only when the resulting state passes the full export validator. Verify the source object is byte/value unchanged.

**Approval:** export serializer/validator changes require Owner review.  
**Exact next action:** define the full post-sanitization invariant set and add a non-mutating validator.

## 5. RE-184 — Secret-sanitization behavior has no direct automated regression tests

### Root cause and evidence

The inspected test suite contains no direct import/use of `sanitizeStateForEncryptedExport` and no tests for the nine-name runtime inventory, missing environment names, short secrets, nested user metadata, audit-log strings, encoded values or post-sanitization validation.

### Impact

Future changes to persisted state, provider integrations or environment configuration can silently introduce a new export secret path without CI detecting it.

### Solution

Add isolated tests with synthetic credentials and a test-only environment registry. Include:
- every registered secret environment name;
- dynamic provider credential names;
- exact and variant field names;
- nested arrays/objects and audit/user text;
- short/escaped/encoded values;
- explicit preservation of `password_hash` only in encrypted output;
- no secret value in error messages;
- post-sanitization structural validation;
- source-state immutability.

### Alternative

Add a dedicated export-security test module and require it in the existing Bun test workflow, separate from live credentials and network services.

### Dependencies/security/data implications

Test-only synthetic values, controlled process environment restoration and CI integration. Never load production .env files or real credentials into tests.

### Verification

Run the new test module and full existing test suite in CI. Include a deliberate failing test branch to prove the workflow blocks a regression, then restore the passing fixture. Record exact test count and results.

**Approval:** test/CI changes require review; no workflow or test file changed in this cycle.  
**Exact next action:** prepare synthetic secret fixtures and a CI regression-test proposal.

## 6. Export and credential-preservation policy observations

- Encrypted export is Owner-only in the store method and returns the AES-256-GCM encrypted bundle, not plaintext state.
- The export failure path records the environment variable name but does not echo the secret value.
- `password_hash` is a salted scrypt verifier required for account restoration; it is sensitive and must remain only inside the encrypted bundle. It is not equivalent to a plaintext password.
- `owner_passkeys` currently contains metadata only; no private passkey material was observed in the inspected type.
- The project ZIP is a separate export path and must continue excluding runtime state, environment files and backups; this audit does not broaden that archive's inclusion policy.

## 7. Cycle acceptance and preservation

Read-only source and test inspection. No environment secret values were read, no export generated, no user state or backup accessed, no code/test/CI change made, and no database, permission, canonical-root or protected-descendant operation occurred. No tests run.

RE-181–184 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action.

**Next cycle:** Cycle 114 — inspect audit-log, error and health-report serialization for credential, personal-data and internal-path disclosure; verify Owner-only diagnostics are redacted before client responses and persistent logs. No secret values or live logs accessed.
