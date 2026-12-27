# Owner proof multi-target local transaction design

Status: implementation specification only; no production route is enabled by this document.

## 1. Current baseline and constraints

At PR #355's base lineage, `RecursiveEarthStore.getNativeOwnerProofLedger()` injects the exact retained store-directory capability and the same `NativeStoreTransactionCoordinator` used by primary / `.last-good` persistence. Do not create a second proof directory, coordinator, pathname fallback, or independent lock.

The coordinator accepts at most eight publish/remove operations in one journal. A restore proof effect needs three publish entries in that same journal:

1. the primary store file;
2. the `.last-good` file;
3. the immutable Owner effect receipt.

The current proof payload is version 2 and binds one `targetIdentity` and one `expectedPredecessorSha256`. The current `commitLocalEffectWithReceipt()` accepts one target plus receipt. Do not silently reinterpret an existing v2 single-target proof as a multi-target proof.

PR #301's first-durable-receipt retry semantics remain required. PR #308's same-coordinator journal, exact predecessor CAS and roll-forward recovery remain required. PR #339's session/one-time proof gating remains a design input, but its separate proof-directory transaction authority is rejected because it cannot make the store effect and proof receipt one atomic local transaction.

## 2. Canonical target-set contract

Introduce a versioned multi-target API alongside the existing single-target API. Keep the single-target API and v2 payload behavior backward compatible.

The multi-target request contains 1–7 target entries. Each entry has:

- a validated single path component `name` (no slash, dot segments, reserved journal/staging names, or `.owner-proof-*` namespace);
- `expectedCurrentSha256`, either null for exact absence or a lowercase SHA-256 digest;
- immutable result `bytes`.

Reject duplicate names before reading or writing anything. Sort entries by bytewise UTF-8 name order; never depend on caller order. Enforce the coordinator's per-entry and aggregate journal/file bounds before reserving the transaction.

Derive three domain-separated canonical digests from the sorted descriptors:

- **target-set identity:** hash of the format/version tag and sorted target names;
- **predecessor-set digest:** hash of the format/version tag and sorted pairs `(name, expectedCurrentSha256)`;
- **result-set digest:** hash of the format/version tag and sorted tuples `(name, expectedCurrentSha256, resultSha256, resultByteLength)`.

Canonical encoding must have a fixed field order, UTF-8 encoding, explicit null representation, lowercase digest encoding and no whitespace. Include a domain-separation prefix such as `RE-OWNER-PROOF-TARGET-SET-V1\n` before each canonical payload. Publish test vectors so another implementation can independently reproduce every digest.

The multi-target proof payload must use a new explicit format version (v3), with the aggregate target-set identity and predecessor-set digest bound by the signature. Do not change the meaning of v2 fields or accept a v2 signature for a v3 request. The immutable receipt records the sorted per-target names, predecessor digests, result digests and byte lengths, plus the aggregate result-set digest. Validate the full receipt schema and its payload binding before treating it as completed.

## 3. Commit and retry algorithm

1. Validate proof signature, issue/reservation/consume chain, expiry, operation, archive ID, manifest digest and v3 aggregate scope.
2. Validate and sort all target descriptors; compute target-set identity and predecessor-set digest; require exact equality with the signed v3 payload.
3. Read every target through the retained store-directory capability. A target already containing its requested result without the matching immutable receipt is ambiguous and must remain `pending_unknown`; never manufacture a receipt around pre-existing bytes.
4. Build the immutable receipt with the canonical per-target result descriptors and aggregate result-set digest.
5. Call the injected store coordinator exactly once with all target entries and the receipt entry. Each target uses its own exact `expectedCurrentSha256`; the receipt uses exact absence. The coordinator's journal is the sole roll-forward authority.
6. A pre-intent CAS conflict may be reconciled only by validating the complete winning receipt and every target's exact bytes/digest. An uncertain post-intent error must propagate and retain the coordinator recovery fence; do not report success before recovery.
7. On retry, recover the coordinator first. Return `already_recorded` only if the immutable receipt, proof payload digest, target-set identity, predecessor-set digest, every result digest and every byte length match exactly. Preserve the first durable `completedAtMs` as PR #301 requires.
8. `status()` must verify the signed issue and consumed marker, receipt schema, all aggregate digests, and the actual bytes of every named target through the same retained directory capability. A missing or mismatched target is not `completed`; return a fail-closed state (`pending_unknown` for an unresolved/incomplete effect, `corrupt` for contradictory or malformed evidence).

Do not use the receipt's own assertion `atomicCommit: true` as a substitute for checking the coordinator recovery and the complete target set.

## 4. Crash qualification

Use a fresh process (not merely a new object) and a fresh descriptor/coordinator for recovery. Inject termination at:

- before journal intent publication;
- after durable journal intent;
- after target 0 publication;
- after target 1 publication;
- after the final protected target publication;
- after immutable receipt publication;
- after target directory sync;
- after journal unlink but before directory sync;
- after journal removal and before caller acknowledgement.

For every post-intent boundary, prove that recovery either rolls forward the entire target set plus receipt or fails closed while preserving the journal/staged evidence. No state may report completed with only a subset of target files. Include stale predecessor, absent-vs-present CAS, same-result pre-existing target, receipt collision, duplicate target name, invalid target component, digest/length mismatch, and retry-after-clock-advance tests.

The integration seam must be explicitly test-only (e.g. injected fixture/coordinator and temporary store root). It must not activate, register, or enable the production restore-confirm endpoint.

## 5. Key rotation, retirement and revocation

The PR #339 environment signer currently treats a missing key ID and an invalid signature alike by returning false. Its keyring is a plain map of key ID to key material, so it cannot express an auditable retired/revoked lifecycle.

The intended policy is:

- **active:** may sign new proofs and verify existing proofs;
- **retired:** may not sign new proofs, but remains verification-capable for proofs issued while it was active, until the documented retention horizon;
- **revoked:** must reject all proofs under that key ID, including otherwise valid historical signatures;
- **unknown:** fail closed; never fall back to the active key or try another key.

Represent status separately from key material, and require exactly one active key ID. Validate every configured entry, reject duplicate IDs and malformed status/key combinations, and never log or return secret bytes. Retiring a key must not erase it from verification material. Revocation must be explicit and must be rechecked at consume/status time; it must not be silently inferred from expiry or absence. Unknown and revoked may both be externally reported as invalid, but internal diagnostics/tests must distinguish them without exposing secrets. Do not automatically revoke or prune retired keys.

Test: active issue; rotation to a new active key while old retired proofs remain verifiable; retired key cannot issue; revoked old key invalidates its old proof at consume and status; unknown key fails closed; missing active key and multiple active keys fail startup.

## 6. Directory boundary

Primary, `.last-good`, proof lifecycle records and immutable effect receipt must remain under the same retained store root and exact coordinator. Therefore this three-entry local group does not need a cross-directory participant protocol.

The staged encrypted import directory is read-only evidence during the local commit. Its cleanup is a separate idempotent descriptor-relative post-success operation. The staged-import in-memory map still needs a durable reconstruction/index protocol for process-restart discovery; this transaction design does not solve that gap.

A cross-directory participant protocol is required only for a future operation that actually mutates more than one retained root (for example store root plus backup/archive root). Such a protocol needs durable prepare/commit/abort records, stable participant identities, exact mount/restart-epoch qualification, coordinator decision recovery and crash tests. Do not simulate atomicity by coordinating two independent local journals.

## 7. Acceptance and safety gates

- Preserve PR #320–#355 heads, branches and histories.
- Keep all related PRs DRAFT / OPEN / UNMERGED until exact-head CI, genuine independent Agent 2 review and Owner acceptance.
- No production restore route activation, live signer provisioning, production Owner operation, deployment, Supabase mutation, migration, secret/permission change, protected-record mutation, backup deletion or RECOIN transaction without separate explicit authorization.
- Report accepted-cycle count separately from measured whole-platform completion. This design document is not an accepted cycle, implementation, independent review, or production integration.
