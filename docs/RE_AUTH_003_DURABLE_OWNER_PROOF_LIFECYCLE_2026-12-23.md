# RE-AUTH-003 — durable Owner proof lifecycle (2026-12-23)

Status: a descriptor-backed append-only ledger and adapter wrappers are implemented on the separate PR #298 branch. Production integration remains blocked on a secret-backed signer provider and an effect adapter that writes a durable receipt in the same authority as the protected operation.

## State machine

- RESERVED: an immutable nonce-reservation record and an authorization-reservation record are published with no-replace semantics. The record binds authorization ID, nonce, principal, provider, session-binding hash, operation, archive ID, generation, manifest digest, expiry and policy version.
- ISSUED: the canonical payload is signed by an injected signer. Only key ID, signature and payload digest are stored; private key material is not serialized.
- CONSUMED: a no-replace consume marker is created only after live session/role/provider/revocation revalidation, exact scope comparison, expiry check and signature verification. Concurrent consumers race on one immutable marker; only the first creates it. A later caller receives already_consumed and must not perform the effect.
- PENDING_UNKNOWN: a consume marker exists but no durable effect receipt exists. This is a deny-and-reconcile state, never permission to retry the effect blindly.
- COMPLETED: an immutable effect receipt binds the authorization ID and payload digest to effect ID, target identity, result digest, completion time and outcome.

## Durability protocol

- Every artifact is written to a private stage file, file-synced, atomically published with no-replace, and followed by directory sync.
- The ledger directory is service-private and exclusively flocked for each state publication.
- Interrupted internal stage files are reconciled under the same directory lock using descriptor enumeration and typed pinned deletion outcomes.
- A partial or mismatched immutable record is treated as conflict/corruption; the ledger does not overwrite it.
- Key rotation requires the injected signer/verifier to retain verification for historical key IDs while new issues use the current key ID.

## Crash and concurrency interpretation

| Crash point | Durable observation | Required behavior |
|---|---|---|
| Before nonce reservation publish | No reservation | No proof exists |
| After nonce reservation, before authorization reservation | Orphan nonce reservation | Never reuse nonce; manual reconciliation |
| After authorization reservation, before signature publication | RESERVED | Revalidate and issue only under the same exact scope |
| After signature publication | ISSUED | Verify exact payload and signature before use |
| During concurrent consume | One immutable consume marker | Only creator may perform effect |
| After consume, before protected effect receipt | PENDING_UNKNOWN | Deny replay; reconcile effect by effect ID / target identity |
| After effect, before receipt publication | PENDING_UNKNOWN | Reconcile from the protected operation's own durable journal; do not repeat effect |
| After receipt publication and directory sync | COMPLETED | Return existing receipt idempotently |
| Corrupt, mismatched or missing referenced records | CORRUPT / conflict | Fail closed; no overwrite |

## Integration blockers

- The module exposes signer injection; no production signing-key provider or key rotation configuration is selected here.
- The adapter wrappers revalidate the current session before issue and consume, but no production archive/restore route yet invokes them.
- The protected operation must accept authorization ID as an idempotency key and write its durable effect receipt in the same journal/authority as the effect. The separate ledger receipt alone cannot make an unrelated external effect atomic.
- No Supabase schema, RLS, secret, permission or production state was changed.
- Independent Agent 2 review is still required on the exact PR head.
