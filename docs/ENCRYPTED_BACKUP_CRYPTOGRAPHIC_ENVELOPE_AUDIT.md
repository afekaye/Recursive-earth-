# Recursive Earth — Encrypted Backup Cryptographic Envelope Audit

**Cycle:** 81  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only cryptographic source review. No passphrases, live bundles or backup files were used.

## 1. Positive cryptographic controls verified

Current-main `server/backupManager.ts` blob `9d104e748da7a49322f725c874537427a22600b8`:
- export requires at least 12 non-whitespace passphrase characters;
- derives a 32-byte key with scrypt;
- uses a random 32-byte salt and 12-byte IV;
- encrypts with AES-256-GCM;
- sets AAD over format, schema version, backup ID, creation time, plaintext/compressed hashes and record counts;
- stores an authentication tag and SHA-256 values for plaintext, compressed data and ciphertext;
- zeroes the derived key buffer in finally;
- import checks envelope size, ciphertext size, plaintext output ceiling, scrypt parameter bounds, hex lengths, ciphertext hash, GCM authentication, compressed hash, bounded gzip output, plaintext hash, JSON structure and record counts;
- staging writes are isolated and read-back hash-verified.

These controls are meaningful and must be preserved.

## 2. RE-094 — AAD binding is optional within the current encrypted-backup schema

### Root cause and evidence
createEncryptedBackupBundle() always emits `crypto.aad_bound: true` and sets AAD before encryption. During import, the required-field validation does not require `aad_bound === true`; decryption only calls decipher.setAAD() when the flag is truthy. The format and schema version remain `recursive-earth-encrypted-backup-v1` / `1.0.0`.

Thus the same current schema accepts a bundle with AAD omitted/false and performs unauthenticated-metadata GCM decryption for that compatibility path. In a legacy no-AAD bundle, fields such as backup_id and created_at are not authenticated by the GCM tag. The post-decryption hashes/counts validate payload integrity but do not prove those metadata fields' provenance.

### Impact
Backup identity and creation metadata can be modified in legacy no-AAD envelopes without changing the encrypted payload. This weakens provenance and restore audit attribution. No forged bundle or tampering event was observed.

### Solution
For the current schema version, require `aad_bound === true` and include the flag plus relevant crypto/KDF metadata in the canonical AAD. If legacy no-AAD backups must remain importable, give them an explicit legacy schema/version and display a clear “metadata not authenticated” warning; require Owner confirmation before restore. Never silently treat a legacy envelope as equivalent to an AAD-bound envelope.

### Alternative
Reject all no-AAD envelopes and require a verified re-export from an authorized source, if backward compatibility policy allows.

### Dependencies/security/data
Format versioning, legacy backup inventory, compatibility tests, restore warning UI and Owner decision on legacy support. Preserve original bundles; do not rewrite them.

### Verification
- Current v1.0.0 with aad_bound missing/false must be rejected.
- Current AAD-bound envelope: tampering backup_id, created_at, counts, hashes or schema metadata must fail GCM authentication.
- Legacy envelope (if explicitly supported) must be labelled metadata-untrusted and require explicit Owner confirmation.
- Valid current envelope decrypts and validates successfully.
- No plaintext or passphrase is logged.

**Approval:** format/restore compatibility changes require Owner review. No change made.  
**Exact next action:** decide whether any legacy no-AAD bundles must be supported; then define versioned strict AAD contract.

## 3. RE-095 — Import uses synchronous scrypt with a broad attacker-controlled parameter range

### Root cause and evidence
The importer accepts scrypt parameters within ranges N=16,384..131,072, r=1..16, p=1..8 and calls `crypto.scryptSync()` with a fixed 64 MiB maxmem. The function is synchronous, so derivation blocks the Node.js event loop while processing the import. Parameters are bounded but not restricted to the exact profile used by the exporter.

### Impact
A crafted but syntactically valid bundle can request a high-cost derivation within accepted bounds, consuming CPU and blocking other requests in the process. The endpoint is Owner-protected, which reduces exposure, but an untrusted backup file may still be supplied by an Owner. No resource-exhaustion test or incident was observed.

### Solution
- Use asynchronous `crypto.scrypt()` so key derivation does not block the event loop.
- Allow-list known KDF profiles for each supported schema version rather than accepting a broad range.
- Enforce a strict resource budget (maxmem, N/r/p, timeout/cancellation and concurrent import limit).
- Reject unknown profiles before expensive derivation.
- Keep the existing input/ciphertext/plaintext size limits and GCM authentication.

### Alternative
Retain synchronous derivation only in a dedicated isolated worker with strict CPU/memory limits and bounded queue; do not run it on the main request event loop.

### Dependencies/security/data
Node runtime compatibility, async API refactor, worker/resource quotas, import concurrency limit and performance tests. Never weaken the passphrase requirement or GCM authentication.

### Verification
Test every allow-listed profile; reject high/unknown parameter combinations before KDF invocation; concurrent imports do not starve health/auth endpoints; timeout/cancellation cleans resources; successful import still verifies AAD, GCM tag, hashes, structure and counts.

**Approval:** cryptographic/import code changes require Owner review. No change made.  
**Exact next action:** create an isolated KDF profile and concurrency benchmark using synthetic bundles; no real backup or secret.

## 4. Cycle acceptance and preservation

Read-only source inspection only. No passphrase, real encrypted backup, live file, staging directory, token or production request used. No tests run. No code, data, database, backup, permissions, secrets, canonical roots or protected descendants changed.

RE-094 and RE-095 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Existing AES-GCM/AAD/hash/size-limit controls are recorded as positive controls.

**Next cycle:** Cycle 82 — inspect encrypted backup export sanitization and secret-leak detection, including whether sensitive credentials, session tokens or API keys can enter an export through nested or encoded state.
