# Authentication Password Input and Password-Hash Format Audit

**Cycle:** 175  
**Scope:** password and Owner-claim input validation, Unicode/UTF-8 byte bounds, synchronous scrypt cost, stored hash format and migration compatibility.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected the local hash/verify functions, Owner claim, login, Owner password update and account provisioning paths. No password, claim secret or credential value was submitted or read; no scrypt load test or authentication attempt was run.

## Positive controls confirmed

- Password hashes use a fresh random 16-byte salt and a 64-byte scrypt derived key.
- Verification checks the hash algorithm marker and uses timing-safe comparison of derived and stored bytes.
- Owner claim requires a configured claim secret and timing-safe byte comparison before it reaches password hashing.
- Login uses generic invalid-credential responses for unknown local accounts and invalid local passwords (with distinct suspended-account policy response).
- Password fields are type-checked as strings at the HTTP boundary.

## Revalidation — RE-253 input bounds and synchronous KDF (not a new finding)

- `hashSecret()` and `verifySecret()` use synchronous `crypto.scryptSync`.
- Owner claim, login verification, Owner-managed password reset and account creation do not enforce a maximum UTF-8 password byte length before hashing/verification.
- Minimum length checks use JavaScript string `.length`, not a documented UTF-8 byte/code-point policy.
- The general JSON parser permits up to 10 MB before route authentication/rate limiting, as documented in RE-254/RE-171.
- These observations expand the affected call-site inventory for RE-253 but share its existing root cause: unbounded synchronous password KDF input and no bounded execution policy. They are not assigned a duplicate finding ID.

**Existing remedy remains:** enforce a documented maximum UTF-8 byte length at every password entry point before scrypt; retain compatibility with existing password hashes; move KDF work to async scrypt or a bounded worker pool with explicit memory/concurrency limits; ensure pre-auth admission controls execute before expensive work. Owner approval is required before password policy or KDF behavior changes.

## Finding RE-269 — stored scrypt hash format omits work-factor and format-version metadata

**Root cause:** `hashSecret()` serializes hashes as `scrypt$<salt-hex>$<derived-hex>`. `verifySecret()` accepts exactly three fields and invokes Node's scrypt implementation using implicit default parameters. The persisted record does not identify the work factor (N), block size (r), parallelization (p), derived-key length or format version.

**Impact/evidence:** future security upgrades to the scrypt work factor or algorithm implementation cannot be selected per stored hash. Changing implicit defaults would make existing hashes unverifiable unless the old parameters are separately hard-coded. Keeping the current defaults forever avoids that immediate compatibility break but prevents a controlled per-user migration path. This is a hash lifecycle/upgradeability weakness, not evidence that current hashes are directly reversible or that the present work factor has been broken.

**Preferred solution:** introduce a versioned password-hash envelope that records algorithm and explicit validated parameters, salt and derived-key length. Keep a legacy verifier for the existing three-field format using the exact current parameter profile. On successful authentication, rehash legacy entries with the approved current profile and persist the upgrade durably; do not force a password reset. Reject unknown versions and out-of-policy parameters before invoking the KDF.

**Alternative:** retain the legacy storage format but pin the exact current scrypt parameters in code and add a separate user-level migration flag/metadata. This reduces immediate format change but still leaves future algorithm/parameter transitions less explicit and harder to audit.

**Dependencies/resources:** Owner-approved password-hash profile; explicit Node/runtime compatibility baseline; migration design; bounded async KDF implementation from RE-253; test vectors for legacy and new formats.

**Security/data implications:** never rehash or overwrite a user's stored hash until a successful password verification and durable commit. Preserve legacy verification indefinitely until migration coverage is measured. Do not log or export plaintext passwords, salts or derived hashes. A failed migration must leave the original hash usable.

**Verification criteria:**
1. Legacy three-field scrypt hashes verify with the exact pinned legacy parameters.
2. New versioned hashes record validated parameters and verify with those parameters.
3. Unknown versions, malformed fields, oversized salts, invalid hex and out-of-policy work factors are rejected before expensive KDF allocation.
4. Successful legacy login upgrades the hash atomically; failed login does not mutate it.
5. Interrupted/failed persistence preserves the previous usable hash and never reports a successful credential update.
6. Unicode and maximum UTF-8 byte-length cases are tested consistently across claim, login, user creation and password reset.
7. Async/worker KDF concurrency and memory ceilings are load-tested in an isolated environment.
8. Full authentication, Owner authority, session invalidation and persistence regression suites pass.

**Approval/status:** password policy, KDF profile, hash format and migration behavior require explicit Owner approval. Inspected; metadata omission confirmed statically; preferred/alternative solutions designed; no source/credential/state changes or runtime tests; not independently verified.

## Remediation register and cycle acceptance

- RE-269: inspected; implicit scrypt parameter/version format confirmed statically; migration solution designed; Owner approval required.
- RE-253: revalidated across claim, login, account creation and password reset; no duplicate ID.
- RE-254/RE-171: pre-parser resource-admission weakness revalidated as a dependency; no duplicate ID.
- No credential values were read/submitted; no KDF benchmark, auth request, password update or database operation occurred.
- **Exact next action:** Cycle 176 — audit authentication failure logging, error messages, audit-event privacy and sensitive-field redaction across local and Supabase login/claim flows. Read-only source review; do not submit credentials or inspect logs containing personal data.
- **Meaningful cycles completed:** 116
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** a distinct password-hash lifecycle weakness has root cause, evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Related input-bound issues are revalidated without duplicate counting.
