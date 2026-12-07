# Offline Snapshot Durability and Failure-Reporting Audit — Cycle 134

**Finding:** RE-224 — local offline snapshots are best-effort IndexedDB records, not guaranteed durable recovery points; the active save API collapses all storage failures into a boolean, preventing callers and operators from distinguishing quota exhaustion, blocked upgrades, transaction aborts, security errors or unavailable storage. Browser-managed eviction and persistence status are not surfaced.

## Objective

Inspect the active offline snapshot persistence path, its desktop and ecosystem callers, and existing tests. Determine what is guaranteed by the IndexedDB transaction and what remains unverified or unavailable. This cycle is read-only; no stored snapshot, queue entry, account data, database, backup or permission was changed.

## Evidence and root cause

- `src/lib/offlineSync.ts`, blob `5c2e9fcdde96cc8904ac60a535406dcec0709e8f`:
  - Lines 12–18 define read outcomes as found/missing/unavailable, and line 20 reduces errors to an `Error.message` or a generic browser-storage message.
  - Lines 104–135 implement a single-store readwrite transaction. The write promise resolves on transaction `complete` and rejects on `error`/`abort`, which is the correct minimum completion boundary for this write.
  - Lines 138–149 catch every save failure and return only `false`. The original failure category and cause are discarded.
  - Lines 152–174 preserve the distinction between a missing snapshot and an unavailable/malformed read, but return the raw underlying error message.
  - No call to `navigator.storage.persist()` or `navigator.storage.estimate()` exists in the inspected module.
- `src/App.tsx`, blob `e8768b5032441361b394fa0307e70eda5b26eef1`, lines 338–353: the active ecosystem refresh reports a generic local snapshot warning when save returns false. It cannot classify quota, blocked, security, abort or transient failures.
- `src/components/desktop/DesktopEnvironment.tsx`, blob `edf0466e844272e5d5706a2acba6a3163c30c905`, lines 394–418: desktop snapshot writes are serialized and the caller reports a generic failure, but cannot preserve diagnostic cause or distinguish retryable from non-retryable failures.
- `tests/offlineSyncPersistence.test.ts`, blob `8d398eaf53339da1e6b9b3563e7e0835b6cf1dea`: tests cover IndexedDB being undefined and deterministic queue ordering. They do not simulate quota errors, blocked database opens/upgrades, transaction aborts, interrupted writes, browser eviction, persistence permission denial, or successful round-trip durability using a real/fake IndexedDB implementation.

**Root cause:** the persistence layer has a useful transaction-completion gate, but its public save contract collapses distinct failure states to `boolean`. In addition, IndexedDB storage is browser-managed and may be evicted under storage pressure or user/browser policy. The current implementation does not request persistent storage, expose quota estimates, or record whether persistence was granted. A successful IndexedDB transaction therefore confirms that the browser completed that transaction; it does not establish a permanent backup or guarantee that the browser will retain the record indefinitely.

## What is and is not established

- **Established:** the inspected write promise resolves only after transaction completion; transaction error/abort rejects; the active desktop and ecosystem callers receive a boolean and show generic warnings on save failure.
- **Not established:** whether current supported browsers grant persistent storage, how much quota is available for the user's origin, whether any particular browser will evict this origin, or whether real crash/restart recovery works on the target Android/desktop device matrix.
- **Not observed:** an actual quota failure, eviction, lost snapshot, data corruption or production incident.
- **Isolation note:** active callers construct user-qualified keys (`snapshot_<user.id>` and `window_state_<user.id>`). The generic persistence API accepts arbitrary keys and does not itself enforce a user namespace or validate caller ownership. This audit does not claim a cross-user disclosure; the required guarantee depends on caller discipline and correct account-scoped access at every call site.

## Remediation

**Preferred:** replace the boolean save result with a discriminated result contract, for example `saved`, `quota_exceeded`, `blocked`, `unavailable`, `aborted`, `security_error` and `unknown_error`, carrying a safe bounded diagnostic code (not sensitive payloads). Preserve transaction-complete as the success criterion. Callers should present truthful user-facing recovery status and bounded retry guidance without overwriting the last valid snapshot on failure.

Add an optional capability-detection layer:
1. Feature-detect `navigator.storage.estimate()` and report approximate usage/quota without treating estimates as guarantees.
2. Request `navigator.storage.persist()` only through a transparent, Owner-approved/user-consented policy; record granted/denied/unsupported separately.
3. Do not repeatedly prompt, silently request permission, or imply persistence is guaranteed when denied or unsupported.
4. Keep snapshots and mutation queues in separate stores; never clear either to recover quota automatically.
5. Add versioned snapshot metadata, checksum/integrity validation and a last-known-good strategy only after Owner approval of format and storage/retention behavior.
6. Keep per-user keying explicit and test that one authenticated user's reads/writes cannot access another user's snapshot.

**Alternative if persistent-storage permission is unavailable:** treat browser storage as a recoverable cache, not the sole copy of authoritative data. Require an approved independent backup/checkpoint route before claiming durable offline recovery. Where no approved independent destination exists, surface a clear limitation and ask the user to export/secure a backup through an approved process; do not activate cloud sync or upload data without authorization.

## Dependencies and approval

Owner approval is required before changing snapshot schema, adding checksum/last-known-good records, changing retention/cleanup, requesting persistent-storage permission on behalf of the app, or introducing another backup destination. Dependencies include supported browser behavior, a tested IndexedDB test harness, an agreed data classification/retention policy, and a user-facing policy for persistence permission and quota warnings.

## Measurable acceptance criteria

1. Successful save resolves only after transaction completion and a read-after-write round trip returns the exact snapshot.
2. Quota, blocked, unavailable, security, abort and unknown errors produce distinct typed outcomes without leaking snapshot contents or secrets.
3. Every failed write leaves the previously committed snapshot byte-for-byte/logically unchanged.
4. Browser quota estimates are labeled approximate; unsupported APIs and denied persistence permission remain explicit states.
5. Persistent-storage permission is requested only under the approved transparent policy; denial does not block safe operation or falsely imply guaranteed durability.
6. Tests cover interrupted/open-blocked transactions, quota failures, aborts, corrupted records, concurrent writes, browser restart simulations, and no silent empty/missing substitution.
7. Cross-user tests prove keys and authorization cannot expose one user's snapshot to another; no credentials or unrelated sensitive records are included in diagnostic output.
8. Supported Android and desktop browsers are tested with a documented matrix; actual device/browser results are recorded separately from unit tests.
9. Existing offline queue ordering, pending mutations, user snapshots, and desktop window snapshots remain intact across failures; no automatic deletion or pruning is introduced.

## Mandatory fix-or-solution status

- **Root cause/evidence:** documented above from current main-branch source and tests.
- **Immediate correction:** not applied. Changing persistence contracts, permission requests and backup/retention semantics requires Owner approval.
- **Actionable alternative:** typed failure outcomes plus optional capability detection; if durable browser storage is unavailable, classify IndexedDB as cache and require an approved independent backup before claiming durable recovery.
- **Containment:** current callers already warn when writes fail; retain that behavior. Until an approved implementation is available, describe local IndexedDB snapshots as best-effort browser storage, not guaranteed permanent backups. Do not delete, clear, overwrite or auto-prune any stored record.
- **Approval blocker:** Owner decision on persistent-storage request policy, snapshot integrity/last-known-good format, and independent backup destination.
- **Next action:** obtain approval for the typed result contract and storage-capability UX; then implement a test-only adapter first and validate transaction/error behavior before touching the production storage contract.
- **Verification:** static source inspection only. No runtime tests, builds, browser quota tests, eviction simulations or device tests were executed.
- **Change boundary:** documentation only; no production source, IndexedDB contents, SQL/Supabase, database, backup, permission, canonical root, descendant or RECOIN balance was changed.

**Cycle acceptance:** distinct persistence durability/failure observability gap with root cause, evidence, alternatives, dependencies, security/data implications, measurable tests, approval blocker and next action.
