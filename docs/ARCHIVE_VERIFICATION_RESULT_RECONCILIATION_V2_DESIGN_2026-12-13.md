# Archive verification result reconciliation v2 — PR #209 design gate

Status: design/acceptance contract only. Test/development scope. No production caller, Owner session adapter, key custody, deployment, database, or permission changes.

Parent checkpoint: PR #208 exact head `78911c6d697d592f5d0d958cb9a1ec378b6cbcfe`.

## 1. Problem statement

The v2 nonce journal durably consumes a one-use capability before snapshot verification begins. A process crash after the nonce record is durable but before a verification outcome is returned leaves the caller uncertain. The current ledger proves consumption and replay prevention; it does not prove success or failure.

The system MUST NOT infer `verified` from nonce consumption, and MUST NOT infer `failed` merely because a response was lost or a process restarted.

## 2. Authoritative state model

The nonce ledger remains the authority for one-use authorization consumption. A separate append-only outcome ledger records operation progress/results and is keyed by both `authorizationId` and the consumed `capabilitySha256`.

Externally visible states:

- `pending`: the authorization is durably consumed, with no terminal outcome record.
- `verified`: a terminal record binds the authorization to a successful verification receipt and the exact archive/snapshot identity.
- `failed`: a terminal record binds the authorization to a completed verification failure with a stable, bounded failure code and evidence digest.
- `unresolved`: an integrity, sequence, identity, or journal-consistency problem prevents a trustworthy status answer. This is fail-closed and MUST NOT be presented as `failed`.

The persisted outcome ledger need only append terminal records. `pending` is derived by joining a valid consumed nonce record with the absence of a matching terminal outcome. It is not a mutable in-place status field.

## 3. Proposed terminal record

Canonical ordered fields (exact schema to be implemented and tested):

- `version`, `sequence`
- `authorizationId`, `nonce`, `capabilitySha256`
- `ownerSubject`, `sessionBindingSha256`, `keyId`
- `archiveId`, `snapshotId`, `expectedGeneration`, `expectedManifestSha256`
- `outcome` (`verified` or `failed`)
- `completedAt`
- `verificationReceiptSha256` (required for verified)
- `failureCode` and `failureEvidenceSha256` (required for failed; no raw sensitive error text)
- `previousHash`, `hash`

Hash-chain validation, strict duplicate-key rejection, exact field ordering, bounded record size/count, private descriptor-relative file access, create-exclusive staging, complete write, file sync, no-replace publication and directory sync MUST match the nonce journal's durability discipline.

A terminal record may be appended only after verification has completed and its result is known. A crash before the terminal record is durably published leaves the operation pending/unresolved, never successful by inference.

## 4. Crash and recovery semantics

| Crash/failure boundary | Required recovered state |
|---|---|
| Before nonce consumption is durably published | No consumed authorization; no verification result |
| After nonce consumption, before verification starts | pending |
| During verification, before a trustworthy result exists | pending |
| After verification returns, before terminal outcome is durable | pending |
| After terminal record file sync but before publish | unresolved if staging remains; never terminal success |
| After publish but before outcome-directory sync | unresolved until recovery can prove publication durability |
| After outcome-directory sync | verified or failed, according to validated terminal record |
| Corrupt, duplicated, missing, reordered, mismatched or tampered records | unresolved; service fails closed |

No old nonce may be replayed to complete a pending operation. Any retry/reconciliation operation requires a separately signed, short-lived Owner authorization and must bind to the original authorization ID, capability hash, archive ID, generation and manifest digest.

Automatic re-verification after restart is NOT assumed. It may be considered only if the implementation proves the exact immutable archive identity and defines idempotent semantics; otherwise pending remains pending for explicit Owner-directed reconciliation.

## 5. Status-query authorization

Do not add an unauthenticated `archive.status` endpoint that accepts only an authorization ID.

A status query must require a distinct, short-lived signed status authorization with:
- operation `archive.status`;
- exact `authorizationId` and `capabilitySha256` scope;
- canonical Owner subject, issuer, audience, key ID and archive ID;
- session-binding digest;
- issued/expiry bounds and a freshness nonce. The current implementation selects a bounded read-only replay policy: the same signed status authorization may be reused only until its short expiry (maximum 30 seconds), because the query is scoped to the exact authorization ID and capability digest and cannot consume, complete, retry, or mutate either ledger. A replay may observe the legitimate transition from `pending` to a terminal state; after a terminal record is durable, repeated reads must return the same receipt. This policy is test-qualified only and still requires independent security review before production use.

The test helper can validate a configured Ed25519 signature and binding fields only. It cannot claim live Owner-session authentication. Production session validation and signer custody/rotation/revocation remain separate approval gates.

A status query is read-only and MUST NOT consume, complete, retry, or mutate the target verification operation. Any reconciliation action is a separate, explicitly authorized operation.

## 6. Acceptance tests required before implementation is considered qualified

1. Normal success appends exactly one verified terminal outcome bound to the consumed nonce record and exact snapshot digest.
2. Completed verification failure appends exactly one failed outcome with bounded code/evidence digest.
3. Crash at every boundary in Section 4 recovers to the specified state.
4. Repeated status queries are deterministic and read-only.
5. Status query rejects missing/invalid signatures, wrong Owner, wrong audience/issuer/key, expired authorization, mismatched authorization ID/hash/archive scope, altered session binding and duplicate JSON keys.
6. Outcome record tampering, truncation, duplicate sequence, sequence gap, hash-chain mismatch, duplicate terminal record and nonce/outcome cross-ledger mismatch return unresolved/fail closed.
7. Repeated terminal append is idempotently rejected or returns the identical already-validated terminal receipt; it never creates a second outcome.
8. Concurrent status reads during append never observe a partially published terminal record.
9. Restart after a durable terminal append returns the same terminal receipt.
10. Existing PR #206–#208 snapshot, capability, IPC, systemd and application checks remain green at the exact PR #209 head.

## 7. Implementation sequence

A. Implement a separate descriptor-backed `capability-outcome-v2` append-only ledger and strict reader.
B. Add deterministic cross-ledger join validation: every outcome must match exactly one consumed authorization and its capability hash; every consumed authorization without an outcome is pending.
C. Add a separately scoped signed status authorization; no unauthenticated lookup.
D. Append terminal outcome only after snapshot verification result is fully determined.
E. Add crash/failure injection and restart/systemd qualification.
F. Review concurrency model. The current PR #207/208 journal mutex is process-local; do not claim multi-process safety. Either prove a single-writer process invariant or add descriptor-backed cross-process fencing before claiming that property.

## 8. Explicit non-goals / blockers

- No production Owner-session lookup or authentication.
- No production signer/private-key custody, rotation, revocation or HSM integration.
- No production IPC caller, app route, deployment, database/schema, permission, protected-root or descendant changes.
- No RECOIN activity.
- No claim of full lost-response recovery until durable outcome status and separately authenticated status queries pass all acceptance tests.

## 9. Exit criteria

This design gate is complete only when the implementation and adversarial tests satisfy every required acceptance criterion, the exact-head native/systemd and application workflows pass, and an independent review confirms that nonce consumption, terminal result, status authorization and Owner authority remain distinct. Until then PR #209 is not a production-readiness claim.
