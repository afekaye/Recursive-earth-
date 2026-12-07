# Recursive Earth — Cycle 250: Offline grant-state validation

Date: 2026-12-07  
Base: `c957fde5a922c20a481f4db46c7ec0af7e3afa60` (Cycle 248 prototype head)  
Branch: `prototype/cycle-250-offline-grant-state-validation-2026-12-07`  
Scope: isolated SQLite reference model, synthetic fixtures, tests and documentation only.

## Finding and root cause

The Cycle 248 model accepted caller-supplied `grant_valid` and `grant_revoked` booleans. It looked up a prior idempotency receipt whenever `grant_revoked` was false, even when `grant_valid` was false. That conflated an authentic expired grant with invalid signature, wrong subject, wrong scope and malformed grant states.

## Resolution implemented in the isolated model

- Replaced boolean grant flags and caller-supplied decision objects with opaque grant tokens checked by an injected `GrantVerifier` interface; only the verifier returns immutable `GrantValidation` decision data.
- Recognizes explicit states: valid, expired, revoked, invalid_signature, wrong_subject, wrong_scope and malformed.
- Binds the verifier decision to grant ID, authenticated principal, mutation ID, transaction ID, endpoint, method and canonical mutation fingerprint.
- Rejects malformed, unknown, revoked, invalid-signature, wrong-subject and wrong-scope states before opening the receipt lookup transaction.
- Permits an authentic, exactly bound expired grant to retrieve only its exact previously committed result; it cannot authorize a new effect.
- Keeps valid grants required for new execution and conflicting transaction reuse rejected.
- Rejects verifier exceptions and unavailable/malformed verifier results fail-closed.
- Explicitly closes SQLite connections in read/write paths and tests.

## Security qualification

`GrantValidation` is a trusted-verifier output contract, not a cryptographic signature. The model accepts opaque tokens and calls the injected verifier; it does not accept the decision object directly from the request. The tests use a synthetic token map only. Production must inject a server-side verifier that validates signature, key lifecycle, revocation, principal, exact mutation scope, expiry and replay policy. Never deserialize a client-supplied GrantValidation object as trusted evidence. No cryptographic trust is claimed.

## Verification performed locally

Python 3.13.5:
- `python -W error::ResourceWarning -m unittest -v test_durable_offline_idempotency.py`: **17 passed, 0 failures, 0 errors** on the final verifier-injection implementation.
- `python -W error::ResourceWarning -m py_compile durable_offline_idempotency.py test_durable_offline_idempotency.py`: **passed**.
- First exact-head GitHub Actions run `47913721777` failed: 16 tests ran, with 7 errors because seven legacy test calls still used the removed boolean API. This was a test-harness defect, not a production failure.
- Corrective action: tests now issue opaque synthetic tokens through a dedicated test verifier; all model calls use `grant_token`. The model requires an injected verifier and fails closed if it raises.
- The final local strict run passed all 17 tests with ResourceWarnings treated as errors. A new exact-head GitHub Actions run is required; the earlier failed run is retained as evidence and not counted as success.

## Data, dependency and approval boundary

Synthetic temporary SQLite database only. No production source, SQL, Supabase, application database, queue contents, credentials, backups, wallets, permissions, canonical roots, protected descendants, deployment or release changed. No Owner approval is required for this isolated model. Production integration, grant issuer/verifier, key custody, revocation service, schema/backend choice, migration/backfill, retention policy and multi-instance durability require separate Owner approval and independent security review.

## Remaining limitations and next action

The verifier interface is injected and trusted by the model; this prototype does not implement cryptographic signature validation or prove verifier correctness. Production must supply a server-side verifier and must never accept a client-created decision object. Next: verify the GitHub Actions run on the exact final head and independently review the final diff. Keep Draft/unmerged and do not count Cycle 250 as accepted until exact-head CI and independent review are complete.
