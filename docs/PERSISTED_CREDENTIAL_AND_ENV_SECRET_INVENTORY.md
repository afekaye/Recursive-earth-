# Recursive Earth — Persisted Credential Field and Runtime Secret Inventory

**Cycle:** 83  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Source-only inventory. No environment values, tokens, credentials or live state were read.

## 1. Runtime environment names found in source

Static scan of `process.env` references in six current-main files produced:

| File | Environment names referenced |
|---|---|
| server.ts | RECURSIVE_EARTH_TRUST_PROXY_HOPS, GEMINI_API_KEY, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_DB_URL, DATABASE_URL, SUPABASE_ACCESS_TOKEN, IBM_QUANTUM_TOKEN, AWS_BRAKET_ROLE_ARN, IONQ_API_KEY, NODE_ENV |
| server/store.ts | RECURSIVE_EARTH_OWNER_EMAIL, RECURSIVE_EARTH_DATA_FILE, RECURSIVE_EARTH_BACKUP_ROOT, RECURSIVE_EARTH_OWNER_PASSCODE, RECURSIVE_EARTH_OWNER_CLAIM_SECRET, GEMINI_API_KEY |
| server/security.ts | SESSION_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY |
| server/supabaseSync.ts | No direct process.env reference in this file |
| server/gemini.ts | GEMINI_API_KEY |
| server/backupManager.ts | No direct process.env reference in this file |

This is a source inventory, not a report of which variables are configured in any environment.

## 2. RE-097 — Runtime secret scan list omits several source-referenced credential variables

### Root cause and evidence
`RUNTIME_ENV_SECRET_NAMES` in backupManager.ts includes GEMINI_API_KEY, selected Supabase keys, SESSION_SECRET, RECURSIVE_EARTH_OWNER_PASSCODE, RECURSIVE_EARTH_IP_VAULT_SECRET and RECURSIVE_EARTH_SIGNING_SECRET.

Comparing it with the source inventory shows these referenced values are not included in the runtime scan list:
- `DATABASE_URL`;
- `IBM_QUANTUM_TOKEN`;
- `IONQ_API_KEY`;
- `RECURSIVE_EARTH_OWNER_CLAIM_SECRET`.

`SUPABASE_DB_URL`, `SUPABASE_ACCESS_TOKEN`, service-role and anon keys are already listed. `AWS_BRAKET_ROLE_ARN` is a role identifier and should be classified separately from a secret.

### Impact
If any omitted runtime credential value is accidentally copied into persisted state under a field name not removed by the key sanitizer, the current environment-value scan will not detect it. No such value was found in this audit; runtime values were not read.

### Solution
Maintain a central typed secret registry used by runtime configuration and export sanitization. Classify each variable as secret, identifier, endpoint or non-sensitive setting. Require every secret-bearing env name to be covered by the sanitizer registry and a synthetic test. Add the four omitted secret candidates above after confirming their classification with the service owners.

### Alternative
Keep the existing fixed list but add an automated source scan that fails CI whenever a new secret-classified process.env reference is not registered. Less robust than a shared registry.

### Dependencies/security/data
Environment variable classification, provider inventory, secret registry, synthetic tests and Owner review. Never log variable values. Do not include AWS role ARN as a secret by default; assess whether its disclosure has any deployment-specific sensitivity.

### Verification
- Static scan enumerates all process.env names in server source.
- Secret registry covers every classified credential.
- A synthetic state containing each secret value causes export abort or removal.
- Non-secret identifiers/configuration remain according to policy.
- No actual environment value is printed or included in CI artifacts.

**Approval:** export sanitizer changes require Owner review. No change made.  
**Exact next action:** agree classification for DATABASE_URL, IBM_QUANTUM_TOKEN, IONQ_API_KEY and RECURSIVE_EARTH_OWNER_CLAIM_SECRET; then add them to the central registry and synthetic tests.

## 3. Persisted credential-bearing field names found

Static field-name scan found:
- `password_hash` (multiple user/Owner state fields);
- `api_key_secret` and `secret_env_var` in provider/configuration metadata;
- `credential_configured` flags;
- `credentials` objects in auth/provider handling;
- request-only fields such as `password`, `new_password`, `claim_secret` in methods/routes.

Important distinctions:
- `password_hash` is a credential verifier, not plaintext password; it may be required for Owner-approved encrypted restore. Decide its treatment explicitly rather than deleting it blindly.
- `secret_env_var` appears to be a reference/name, not the secret value; classify as configuration metadata.
- `api_key_secret` field names need schema inspection to determine whether they hold an environment variable name or actual secret.
- request-only fields must never be copied into persistent state or audit logs.

**Exact next action:** inspect the declared types and assignment paths for these fields; classify persisted versus request-only and required-for-restore versus forbidden.

## 4. Cycle acceptance and preservation

Source-only scan of six files. No environment values, secrets, tokens, credentials, state payloads or encrypted exports were read. No tests run; no source, data, database, backup, permission, canonical root or protected descendant changed.

RE-097 has root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. RE-096 remains open.

**Next cycle:** Cycle 84 — inspect actual type/assignment paths for password_hash, api_key_secret, secret_env_var and credentials; decide which are safe metadata, protected verifiers or live secrets, without exposing values.
