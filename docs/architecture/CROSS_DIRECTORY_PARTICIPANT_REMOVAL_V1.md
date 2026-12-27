# Cross-directory participant-journal removal protocol (design gate)

Status: **design only; implementation and migration are not yet qualified**.

Base implementation: PR #387 exact HEAD `590388a8d072a03b54f7a747fadaf7923a609fc4`.

## 1. Current capability boundary

The native global transaction coordinator already persists one global intent and rolls participant journals forward under the shared coordinator lock. Each participant journal currently supports immutable staged payloads and replacement-only operations.

The native store transaction coordinator has a separate version-2 journal for same-directory publish and pinned tombstone removal. That local removal journal binds a deletion to exact native identity v3, preserves a tombstone on uncertain outcomes, and publishes a removal receipt. It is not itself a cross-directory transaction: it does not bind a source participant to a destination participant's durable receipt.

Application quarantine in `server/backupManager.ts` still performs a source move/copy and publishes metadata separately. Encrypted import staging still uses path-based `mkdtempSync` and `atomicWriteFile`. Neither lifecycle is migrated by this design document.

## 2. Required participant-journal v2 operation model

The next protocol version must be explicit and backward-compatible:

- `publish`: destination name, immutable staged payload locator, expected predecessor digest, result digest, and byte length.
- `remove`: source name, exact native identity-v3 tuple, expected source digest/length, deterministic tombstone and removal-receipt locators, and one or more explicit destination dependencies.
- Every operation is bound to participant ID, epoch ID, transaction ID, journal sequence, and predecessor journal digest.
- Identity values that exceed JavaScript's safe integer range are canonical decimal strings. Nanoseconds are range checked. No lossy Number conversion is permitted.
- Unknown versions, operation kinds, fields, duplicate names, reserved names, malformed dependencies, and digest mismatches fail closed.

A removal dependency names the destination participant ID and exact applied-journal digest. It is not enough to name a path, a transaction ID, or a loosely matching destination file.

## 3. Cross-directory commit ordering

The global intent is the durable commit decision. Roll-forward must be dependency ordered:

1. Validate every participant record, reopened directory identity, policy digest, predecessor journal and prepared journal before publishing the global intent.
2. Publish and fsync the global intent under the shared coordinator fence.
3. Apply destination `publish` operations. Verify each destination through its pinned descriptor, expected digest, byte length and exact readback.
4. Append the destination participant's applied journal and publish its immutable participant receipt. The receipt must bind the exact applied-journal digest and operation result-set digest.
5. Only after every dependency receipt is durably present and revalidated may the source participant's `remove` operation begin.
6. Move the exact source inode to a deterministic same-directory tombstone using the descriptor-relative pinned operation. Fsync the source directory. Remove only the pinned tombstone. Fsync again. Publish and fsync the deterministic removal receipt.
7. Append the source participant's applied journal and publish its participant receipt.
8. Publish the terminal global receipt only after all participant receipts validate against the intent.

Recovery repeats the same ordering. It must never process a source-removal participant before validating its named destination receipt. A retry must not create a second logical transaction or use a new random tombstone/receipt locator.

## 4. Idempotency and crash-replay contract

The operation ID and tombstone/receipt names are deterministic from the transaction ID and operation index. Recovery must distinguish:

- source still present with exact identity and digest: removal may proceed, but only after destination receipt validation;
- source absent with a valid matching removal receipt: removal is complete;
- source absent without a matching durable receipt: uncertain; preserve state and stop;
- tombstone present with exact identity: continue the same removal;
- tombstone and original name both present: conflict; preserve both and stop;
- original name replaced by another inode or bytes: conflict; never unlink the replacement;
- destination absent or digest-mismatched: do not remove source;
- destination receipt absent, malformed, or for another journal: do not remove source;
- directory removal requested while non-empty: preserve the tombstone and fail closed.

A crash after destination publication but before its participant receipt leaves the source untouched. A crash after the destination receipt but before source removal allows recovery to resume the source operation. A crash after tombstone rename, tombstone unlink, or removal-receipt staging is resolved only by the deterministic local transaction journal and its exact identity-bound receipt. A crash after source participant receipt but before the terminal global receipt reconstructs only the terminal receipt; it does not repeat destructive work.

No blind cleanup is allowed for uncertain stage, tombstone, journal, or receipt artifacts. Conflicts remain discoverable for Owner-directed reconciliation.

## 5. Locking and participant identity

- The existing application-wide coordinator directory is injected into every participant store. Do not create a staging-only lock namespace.
- Acquire the shared global coordinator fence before participant locks.
- Participant locks follow the protocol's stable participant-ID order for reads and journal publication.
- The dependency ordering above governs effects and receipts; it must not be inferred from lexicographic participant ordering.
- Reopened participant roots must match durable directory identity v5 and policy digest. Mount identity is requalified for the live epoch and is not persisted as a reboot-stable identifier.
- A failed or ambiguous unlock poisons the in-process shared fence. Fresh-process recovery is required.

## 6. Quarantine migration gate

Before application quarantine is switched over, tests must cover:

- source and quarantine destination are distinct registered participants;
- source descriptor-pinned read and SHA-256/length verification;
- destination payload and metadata publication with no-replace/CAS semantics;
- destination readback and durable participant receipt before source removal;
- exact source identity v3 capture and revalidation;
- all crash points before/after global intent, destination publish, destination receipt, tombstone rename, tombstone unlink, removal receipt, source participant receipt and terminal receipt;
- destination collision, source replacement, symlink substitution, stale inode, missing receipt, malformed journal, non-empty directory and repeated recovery;
- a second fresh process can recover after SIGKILL and a successor writer remains fenced until recovery completes.

Until this matrix passes, retain the existing source data and do not migrate destructive cleanup.

## 7. Encrypted import staging migration gate

Encrypted import staging is a distinct participant lifecycle. It requires:

- descriptor-relative creation of a private child directory under an already-open staging-root capability;
- authenticated metadata bound to backup ID, verification transaction ID, plaintext digest, byte length, schema version and owner/policy context;
- descriptor-pinned creation, fsync, readback, hash and exact identity validation for the staged payload;
- durable startup enumeration and reconstruction from the journal/metadata, not PID or mtime alone;
- cleanup represented as an identity-bound participant removal operation with a deterministic receipt;
- non-destructive handling of unknown, malformed, active, conflicting or uncertain stages;
- fresh-process crash tests at every publication and cleanup boundary.

Do not return a path that later code reopens as authority. Return a capability/opaque stage handle or a strictly validated locator that is always resolved through the retained descriptor.

## 8. Governance

This document does not authorize production writes, Supabase migrations, deployments, secrets/permission changes, protected-data changes, backup deletion or RECOIN transactions. PR #387 and all earlier PRs remain open/draft/unmerged. No history rewrite, rebase, force-push or merge is permitted by this work.

Independent Agent 2 review and Owner acceptance are separate required gates. Passing CI is evidence for the tested code only; it does not imply acceptance of this design or completion of either migration.
