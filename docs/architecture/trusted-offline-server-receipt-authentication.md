# Trusted Offline Server Receipt — Issuer Authentication and Verification Design

**Status:** Design proposal only; not production implementation or authorization to activate receipt-based settlement.  
**Scope:** Existing Recursive Earth offline outbox and reconciliation path.  
**Baseline:** PR #258 head `d5d1af8878d906dde5dfb2778e1cae8ec6806603`.

## 1. Current finding

The isolated outbox proof of concept defines a receipt with `receiptId`, `ownerUserId`, `transactionId`, `payloadHash`, `status: committed`, and `durable: true`. Its structural validator rejects malformed objects, accessors, proxies, unexpected keys, and inconsistent queue state.

That is useful input hardening, but it does **not authenticate the issuer**. A caller able to construct an object with those fields can also set `durable: true`. The current receipt object has no issuer identity, key identifier, cryptographic signature, audience, or authoritative server-side lookup. Therefore, the proof of concept must not be treated as proof that a server committed a mutation, and it must not authorize financial settlement.

The live store's `processed_tx_receipts` currently records actor, transaction fingerprint, endpoint, method, commit time and revision. That is useful server-side evidence, but it is not yet a signed, independently verifiable receipt contract.

## 2. Trust boundary and authority

1. The authenticated server is the only receipt issuer. Browser code, offline queue records, caller-supplied JSON, and local storage are never issuers.
2. The signing private key remains server-side in an Owner-approved secret-management boundary. It must never be placed in the browser bundle, repository, local snapshot, log, or downloadable project archive.
3. A receipt is created only after the server has durably committed the mutation. A failed or uncertain persistence outcome produces no committed receipt.
4. The receipt is an acknowledgement of a specific committed mutation. It is not an instruction to mint, transfer, settle, or alter RECOIN balances.
5. Server-side verification and authoritative receipt lookup are mandatory. Client-side signature checking may improve early rejection but cannot replace server verification.
6. No external issuer, cloud provider, webhook, or remote key URL is trusted by default. Additional issuers require separate Owner approval and an explicit trust record.

## 3. Proposed signed receipt envelope

Use a versioned, allow-listed schema. Suggested fields:

| Field | Purpose |
|---|---|
| `schema_version` | Receipt contract version |
| `issuer_id` | Stable identifier for the Recursive Earth server issuer |
| `key_id` | Identifies the configured public verification key |
| `audience` | Exact relying service / application scope |
| `receipt_id` | Globally unique, immutable receipt identifier |
| `owner_user_id` | Authenticated account to which the mutation belongs |
| `transaction_id` | Client-generated idempotency identity |
| `request_fingerprint` | SHA-256 of canonical actor-bound request fields |
| `operation` | Allow-listed domain operation |
| `endpoint` and `method` | Exact permitted route and HTTP method |
| `status` | Fixed value `committed` only after durable commit |
| `commit_revision` | Server revision at the commit boundary |
| `committed_at` | Server-generated UTC timestamp |
| `signature` | Signature over the canonical envelope excluding this field |

The request fingerprint must bind the authenticated actor ID, operation, endpoint, method, base revision, transaction ID, and canonical payload. Do not rely on a client-supplied fingerprint. The server recomputes it from the authenticated request and validated payload.

## 4. Issuer authentication

- Prefer Ed25519 signatures using the platform's supported cryptographic library.
- Sign a deterministic UTF-8 serialization with a fixed field order or a rigorously specified canonical JSON encoding. Reject duplicate keys, unknown fields, non-JSON values, and ambiguous encodings before verification.
- The verifier accepts only the configured algorithm; it must not trust an algorithm name supplied by the receipt.
- Resolve `issuer_id` and `key_id` through a server-controlled allow-list. Never follow receipt-provided `jku`, `x5u`, or arbitrary key URLs.
- Keep private keys in the approved server secret boundary. Public verification keys and key status may be configured separately, but changes to trusted issuers/keys require Owner-controlled review.
- Support rotation by retaining old public keys for verification of already-issued receipts. A revoked key is rejected according to an explicit revocation policy; do not silently replace a key under an existing key ID.
- Use strict timestamp parsing and bounded clock-skew checks for issuance time. Do not use expiry as a substitute for authoritative receipt persistence.

## 5. Server-side verification sequence

For any request that attempts to acknowledge or settle a queued operation:

1. Authenticate the current session and derive the actor ID from the server session, never from the receipt.
2. Validate the request and recompute its canonical fingerprint.
3. Load the receipt by `receipt_id` from the authoritative server receipt store. A client-provided receipt object alone is insufficient.
4. Confirm the record exists, is committed, and was issued by an enabled trusted issuer/key.
5. Verify the cryptographic signature against the configured public key and exact audience.
6. Compare receipt actor, transaction ID, operation, endpoint, method, fingerprint, and commit revision with the authenticated request and authoritative stored mutation.
7. Confirm the receipt ID is not bound to another actor or transaction and that the transaction is not associated with a conflicting fingerprint.
8. Only then acknowledge the corresponding outbox item. Exact replay of the same receipt for the same committed transaction is idempotent; any changed binding is a conflict requiring review.
9. Record an append-only verification/audit outcome without changing protected history or performing a financial transaction.

If the authoritative receipt store is unavailable, verification returns a retryable/unavailable result and does not acknowledge the queue item.

## 6. Durable commit and receipt issuance

The mutation and its receipt record must share one durable commit boundary:

- Validate authorization and mutation semantics before staging.
- Stage the domain mutation, idempotency record, and receipt data together.
- Commit them atomically where the storage provider supports transactions.
- For the existing file-backed store, use the established atomic persistence contract and emit the signed receipt only after the primary state commit is positively confirmed. A backup-promotion warning must remain distinguishable from failure of the primary commit.
- If the commit outcome is uncertain, return a retryable result and require authoritative transaction lookup on retry. Never fabricate a new receipt to make the client appear successful.
- Persist receipt ID uniqueness and transaction/fingerprint uniqueness. A duplicate exact request returns the original receipt; a different payload under the same actor/transaction ID is a conflict.

## 7. Failure and replay behavior

| Condition | Required result |
|---|---|
| Missing receipt or unknown receipt ID | No acknowledgement; retry / review |
| Invalid signature, unknown issuer or key | Reject; security audit event |
| Revoked signing key | Reject; security audit event |
| Wrong audience or actor | Reject; no queue deletion |
| Wrong transaction, operation, route, method or fingerprint | Conflict; preserve queue entry |
| Same receipt replayed for same committed request | Idempotent success |
| Same receipt ID bound to another request | Reject and flag |
| Server commit failed or uncertain | No committed receipt |
| Receipt store unavailable | Fail closed; preserve queue |
| Malformed or legacy unsigned receipt | Quarantine / Owner review; never auto-upgrade to trusted |

## 8. Required tests before implementation can be accepted

- Valid server-signed receipt verifies with the configured issuer key.
- Single-byte changes to every signed field invalidate the signature.
- Client-forged `durable: true` and structurally valid unsigned receipts are rejected.
- Unknown issuer, unknown key ID, algorithm substitution, revoked key, wrong audience and unapproved key rotation are rejected.
- Wrong authenticated actor, transaction ID, operation, endpoint, method, base revision or request fingerprint are rejected.
- Duplicate receipt IDs and conflicting transaction fingerprints are rejected.
- Exact receipt replay is idempotent across process restart.
- Mutation persistence failure, receipt persistence failure, and crash/failure injection at every commit boundary never yield a false committed receipt.
- Receipt-store outage leaves the local queue intact and reports retry-required.
- No client bundle, source map, archive, log, or snapshot contains a signing private key.
- RECOIN balances and ledger entries remain unchanged by receipt verification alone.

## 9. Explicit non-goals and gates

This document does not implement a signer, add a trusted issuer, create or rotate credentials, change the live receipt store, enable cloud sync, alter a database, or authorize RECOIN settlement. Implementation requires a separate isolated PR, exact-head CI, failure-injection tests, independent security review, and explicit Owner approval before any production, database, credential, permission, or financial action.

## 10. Remediation register entry

- **Finding:** Receipt shape validation is not issuer authentication.
- **Root cause:** The proof-of-concept receipt contains caller-assertable fields and has no signature or authoritative issuer lookup.
- **Risk:** A forged but structurally valid receipt could be mistaken for proof of durable server commit if connected directly to settlement logic.
- **Required solution:** Server-side trusted issuer, signed versioned envelope, authoritative receipt persistence/lookup, actor/request binding, and fail-closed verification as specified above.
- **Alternatives:** Server-only receipt lookup without client signatures (simpler, requires authoritative online lookup); signed receipts plus server lookup (recommended defense in depth); third-party issuer (not permitted without explicit Owner approval).
- **Status:** Design documented; implementation not started; production use prohibited.
- **Acceptance:** All tests in Section 8 pass; independent security review approves the issuer and key lifecycle; no financial or production changes without separate authorization.
