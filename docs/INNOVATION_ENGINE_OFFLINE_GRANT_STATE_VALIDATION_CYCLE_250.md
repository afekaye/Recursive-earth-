# Recursive Earth — Cycle 250: Offline grant-state validation

Date: 2026-12-07  
Base: `c957fde5a922c20a481f4db46c7ec0af7e3afa60` (Cycle 248 prototype head)  
Branch: `prototype/cycle-250-offline-grant-state-validation-2026-12-07`  
Scope: isolated SQLite reference model, synthetic fixtures, tests and documentation only.

## Finding and root cause

The Cycle 248 model accepted caller-supplied `grant_valid` and `grant_revoked` booleans. It looked up a prior idempotency receipt whenever `grant_revoked` was false, even when `grant_valid` was false. That conflated an authentic expired grant with invalid signature, wrong subject, wrong scope and malformed grant states.

## Resolution implemented in the isolated model

- Replaced boolean grant flags with immutable `GrantValidation` decision data.
- Recognizes explicit states: valid, expired, revoked, invalid_signature, wrong_subject, wrong_scope and malformed.
- Binds the verifier decision to grant ID, authenticated principal, mutation ID, transaction ID, endpoint, method and canonical mutation fingerprint.
- Rejects malformed, unknown, revoked, invalid-signature, wrong-subject and wrong-scope states before opening the receipt lookup transaction.
- Permits an authentic, exactly bound expired grant to retrieve only its exact previously committed result; it cannot authorize a new effect.
- Keeps valid grants required for new execution and conflicting transaction reuse rejected.
- Explicitly closes SQLite connections in read/write paths and tests.

## Security qualification

`GrantValidation` is a trusted-verifier output contract, not a cryptographic signature. The prototype's tests construct synthetic decisions. Production must inject a server-side verifier that validates signature, key lifecycle, revocation, principal, exact mutation scope, expiry and replay policy before producing this decision. Never deserialize a client-supplied GrantValidation object as trusted evidence. No cryptographic trust is claimed.

## Verification performed locally

Python 3.13.5:
- `python -W error::ResourceWarning -m unittest -v test_durable_offline_idempotency.py`: **16 passed, 0 failures, 0 errors** on the initial corrected suite.
- `python -W error::ResourceWarning -m py_compile durable_offline_idempotency.py test_durable_offline_idempotency.py`: **passed** before the final six CI regression cases were appended.
- The first local attempt exposed three test-fixture construction errors; the helper was corrected. A subsequent strict ResourceWarning run passed after explicit SQLite connection closure.
- Seven additional adversarial tests were then added for invalid signature, wrong subject, wrong scope, fingerprint mismatch, missing/malformed grant, and transaction-binding mismatch. All seven adversarial tests passed in the final local strict run; exact-head GitHub Actions CI remains pending.

## Data, dependency and approval boundary

Synthetic temporary SQLite database only. No production source, SQL, Supabase, application database, queue contents, credentials, backups, wallets, permissions, canonical roots, protected descendants, deployment or release changed. No Owner approval is required for this isolated model. Production integration, grant issuer/verifier, key custody, revocation service, schema/backend choice, migration/backfill, retention policy and multi-instance durability require separate Owner approval and independent security review.

## Remaining limitations and next action

The decision object is a model contract and can be forged by code that bypasses the trusted verifier boundary. Production must not accept it from a client or general caller. Next: rerun the full updated suite with ResourceWarnings treated as errors, inspect the exact branch diff, then verify the GitHub Actions run on the exact final head. Keep Draft/unmerged and do not count Cycle 250 as accepted until exact-head CI and independent review are complete.
