# Recursive Earth — Encrypted Export Sanitization and Credential-Leak Review

**Cycle:** 82  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source review. No export was generated and no secret values were read or printed.

## 1. Positive controls verified

In `server/backupManager.ts` blob `9d104e748da7a49322f725c874537427a22600b8`:
- export validates state structure before serialization;
- recursively removes keys matching FORBIDDEN_EXPORT_KEY_REGEX;
- checks serialized output for values of a fixed list of runtime environment secrets currently set in process.env (only values at least 8 characters);
- aborts export if a listed runtime secret value is found;
- encrypted export then applies scrypt and AES-256-GCM.

No runtime secret values were accessed or displayed during this review.

## 2. RE-096 — Export sanitizer uses a narrow exact-key denylist and partial runtime-secret inventory

### Root cause and evidence
- FORBIDDEN_EXPORT_KEY_REGEX is anchored to exact key names and currently covers selected forms such as session_tokens, api_keys, service_role_key, access_tokens, refresh_tokens, private_keys and env_secrets.
- It does not explicitly cover several common credential-bearing key names such as `auth_token`, `bearer_token`, `jwt`, `authorization`, `cookie`, generic `secret` or `credential` variants. Because the regex is anchored, a compound key such as `user_auth_token` is not guaranteed to match.
- RUNTIME_ENV_SECRET_NAMES is a fixed list (GEMINI_API_KEY, selected Supabase keys, SESSION_SECRET, Owner passcode, IP vault and signing secrets). The value scan only checks variables currently set in the process and only if length >=8.
- The recursive function inspects object keys but does not classify or inspect arbitrary string values for JWT, PEM, bearer or encoded credential patterns.

### Impact
If a future/current state object stores credential material under a key outside the denylist, or a token value is present but its environment variable is not in the fixed list, the sanitizer may retain it in the encrypted export. AES-256-GCM protects the bundle at rest/in transit when the recovery secret is strong, but it does not make accidental inclusion harmless if a bundle is later shared or a recovery secret is compromised.

This is a sanitizer coverage gap; this audit did not find or demonstrate an actual leaked token in current state.

### Solution
Replace a broad, brittle denylist with a schema-aware export classification:
1. enumerate every persisted field and classify it as required restore data, private user data, credential verifier, ephemeral session, runtime secret or forbidden export material;
2. use explicit allowlisted export DTOs for each top-level state domain, preserving required identity/Owner recovery material only under the approved encrypted-backup policy;
3. always exclude live access/refresh/bearer tokens, cookies, authorization headers, API keys, service-role keys, signing secrets and private keys;
4. detect likely JWT/PEM/bearer patterns in string values and abort with a field path only (never log the value);
5. build the runtime secret-name inventory from a centrally maintained schema/registry, not an ad hoc partial list;
6. distinguish fields intentionally retained for restore (e.g. salted password verifiers) from live reusable credentials and document why.

### Alternative
Expand and normalize the recursive key matcher (case, separators, compound prefixes/suffixes) plus value-pattern scanning. This is less robust than an explicit schema allowlist and requires careful false-positive handling.

### Dependencies/security/data
State field inventory, restore compatibility matrix, credential classification, privacy review, test fixtures and Owner decision on whether password hashes/session metadata should be included in encrypted Owner backups. Do not silently remove required identity data; do not export raw credentials.

### Verification
Create synthetic nested state fixtures containing auth_token, bearer_token, JWT, cookie, authorization, API key, private key, environment secret, password verifier and harmless text. Assert live tokens/secrets are removed or export is aborted; required restore identity fields remain according to policy; false positives are documented; logs contain only field paths and never values. Verify decrypt/restore of a valid sanitized fixture preserves expected record counts and Owner identity.

**Approval:** export format/field policy changes require Owner review. No change made.  
**Exact next action:** inventory persisted credential-bearing fields and agree the allowlist/denylist policy before altering export behavior.

## 3. Additional note — secret scanning should not create a new leak

Any sanitizer failure must identify the field path and secret category only. It must never print matched secret values, partial token values, passphrases or raw serialized state into application logs, audit records or CI output.

## 4. Cycle acceptance and preservation

Read-only source inspection only. No real encrypted export, backup, passphrase, environment secret, token, credential or user data accessed. No tests run; no source, state, database, backup, permission, canonical root or protected descendant changed.

RE-096 has root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Existing AES-GCM protections remain positive controls.

**Next cycle:** Cycle 83 — inventory actual persisted credential field names and environment-secret references from source only, then build synthetic sanitizer tests to measure the denylist's coverage without reading runtime values.
