# Offline Snapshot Persistence Durability and Eviction Audit

**Cycle:** 134  
**Scope:** Recursive Earth browser-side offline snapshot and mutation-queue persistence.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`.  
**Method:** Read-only inspection of source and existing tests. No browser storage was opened or changed; no queue was replayed; no sync was activated.

## Executive result

The current IndexedDB helpers correctly wait for transaction completion before reporting a successful write, and snapshot reads distinguish a missing record from unavailable storage. Those are useful controls. They do not, however, establish durable retention against browser-origin eviction, device storage pressure, profile cleanup, or browser data deletion. The application does not request persistent origin storage or surface quota/persistence status.

**Finding RE-224 — offline recovery data is stored in best-effort browser storage without a persistence/eviction assurance contract.**

This finding concerns the durability of the local recovery substrate. It is not evidence that a browser has evicted Recursive Earth data or that a user has lost data.

## Evidence

- `src/lib/offlineSync.ts`: database `recursive_earth_offline_v1` version 1 stores snapshots and queued mutations in separate object stores.
- `writeStore()` resolves on IndexedDB transaction `complete`; it does not request a strict durability hint or verify post-commit data by reading it back.
- `saveOfflineSnapshot()` catches all failures and returns only `false`, losing the distinction between quota exhaustion, blocked/open failure, transaction abort, and other errors.
- `enqueueOfflineMutation()`, `clearOfflineMutation()`, and `updateOfflineMutation()` propagate write failures, but the UI does not provide a general storage-health/quota/persistence status contract.
- No `navigator.storage.persist()`, `navigator.storage.persisted()`, or `navigator.storage.estimate()` use was found in the inspected offline storage module or application entry point.
- `src/App.tsx` saves ecosystem snapshots under a per-user key (`snapshot_<user-id>`) and warns if snapshot save returns false. The pending mutation queue is read globally through `listOfflineMutations()`.
- `tests/offlineSyncPersistence.test.ts` covers IndexedDB unavailability and queue ordering. It does not exercise quota errors, transaction abort after queued writes, origin persistence denial, browser eviction, storage exhaustion, or recovery after a cleared origin.

## Root cause

The persistence abstraction treats IndexedDB transaction completion as sufficient evidence for local recovery readiness, while browser-origin storage remains subject to browser/device policy. No origin-persistence request, quota monitoring, storage-health state, export/recovery path, or documented data-loss boundary is integrated with the offline queue and snapshot lifecycle.

The queue's lack of originating-user binding is already tracked as RE-154 and is not recounted here. The current audit re-confirms that `mutation_queue` uses the global object-store key path `id`, and the list API returns all queue entries without an actor filter. RE-154 remains the authoritative issue for cross-account replay isolation.

## Impact and boundaries

- A browser may evict best-effort origin data under storage pressure or user/browser cleanup. The app cannot promise that queued offline work survives such events.
- Quota exhaustion can prevent new snapshots or queue writes. A failed snapshot save is only surfaced as a boolean warning; the reason is not retained in a structured status.
- A successful IndexedDB transaction completion is not a cross-browser guarantee against later eviction or physical-device failure.
- The application must not tell users that offline changes are safely backed up merely because a write transaction completed.
- No automatic cleanup/retention policy should delete pending queue entries or recovery snapshots to make room without explicit, transparent, policy-governed handling.

## Preferred remediation

Implement a versioned offline-storage health and durability contract, without changing existing stored records in place:

1. **Capability detection:** detect IndexedDB availability and support for StorageManager APIs and transaction durability options. Unsupported capabilities must be represented explicitly, not treated as success.
2. **Persistence request:** after an appropriate user-visible interaction and consent/UX review, call `navigator.storage.persist()` where supported; record the actual `persisted()` result. A granted result is a stronger browser retention signal, not a backup or absolute durability guarantee.
3. **Quota telemetry:** call `navigator.storage.estimate()` where available; record usage/quota and classify quota-related failures. Do not log snapshot contents or sensitive queue payloads.
4. **Transaction durability:** request `durability: 'strict'` for critical queue writes only where the browser supports it; fall back explicitly to the documented default and disclose the reduced guarantee. Keep transaction-completion handling and add failure injection for abort/error paths.
5. **Structured outcomes:** replace the snapshot boolean-only result with a backward-compatible discriminated outcome such as saved, unavailable, quota_exceeded, aborted, or unsupported. Preserve callers' ability to fail closed; do not silently downgrade.
6. **Recovery/export:** design a user-controlled, integrity-checked offline recovery export for pending queue entries and essential local checkpoints. Exclude credentials, bearer tokens, and unrelated sensitive records. Any export/import format, retention policy, encryption/key handling, or data movement requires Owner approval.
7. **User-visible truthfulness:** distinguish “saved to browser storage”, “persistent storage granted”, “exported backup verified”, and “server synchronized”. Never conflate these states.
8. **Preserve existing records:** additive versioned migration only after compatibility tests; no clearing, pruning, or overwriting existing snapshots/queue records as part of rollout.

## Alternative

If reliable browser retention cannot be obtained on a target platform, provide an explicitly supported user-initiated export/recovery workflow and mark the local queue as best-effort until an approved durable local application adapter is available. For managed desktop deployments, evaluate a platform-native durable store behind the same interface, but do not claim browser and native storage equivalence without platform tests.

## Dependencies and resources

- Browser/device support matrix for IndexedDB durability hints and StorageManager APIs.
- Product decision on when to request persistent storage and how to explain denial.
- Owner approval for storage-format changes, exports/imports, encryption, retention and any native storage adapter.
- Browser automation across supported desktop/mobile engines and real low-storage test profiles.
- A deterministic IndexedDB test adapter or browser automation harness capable of quota/abort/eviction simulation.

## Security and data-preservation implications

- Pending mutations may contain sensitive application payloads. Storage-health telemetry must contain metadata only; never copy payloads into logs or diagnostics.
- Recovery exports must be actor-bound, integrity-checked, encrypted where appropriate, and imported only after schema/version/ownership validation.
- Do not add an automated eviction/cleanup routine that deletes pending mutations.
- Preserve existing IndexedDB databases and records. Any migration must be additive and rollback-aware.
- RE-154 account isolation remains a separate mandatory blocker: no queue export/import or replay improvement may make cross-account replay possible.

## Implementation sequence

1. Define storage-health and durability states and document the user-facing guarantee.
2. Add capability detection and quota/persistence telemetry without reading or changing existing records.
3. Add strict-durability transaction options behind feature detection for critical writes.
4. Introduce structured write outcomes while preserving current callers and failure semantics.
5. Add controlled export/recovery design and threat model; obtain Owner approval before implementation.
6. Add browser tests for persistence granted/denied/unsupported, quota exhaustion, transaction abort, browser restart, origin eviction simulation, and export/import integrity.
7. Test multi-account queue isolation as part of RE-154 remediation; do not count this repeated evidence as a new issue.
8. Roll out additively only after all supported browser/device tests pass; verify old records remain readable and no queue entries disappear.

## Acceptance and independent verification

- Persistence capability is reported accurately for each browser.
- Storage quota and quota-related failures are classified without exposing payloads.
- Critical writes use strict durability where supported and explicitly disclose fallback behavior.
- A failed/aborted write never reports saved; pending mutations are not silently deleted.
- A simulated origin eviction is detected as unavailable/missing recovery state, never as a successful empty queue.
- Export/import round trips preserve exact record IDs and payload hashes, reject tampering and wrong-account imports, and never include authentication secrets.
- Existing v1 records remain readable after additive migration.
- Cross-account queue isolation passes separate-user, account-switch, logout/login, and replay tests.
- User-facing status distinguishes local transaction completion from persistent-origin grant, verified export, and server synchronization.

## Approval and status

**Owner approval required:** storage format/schema changes, persistent-storage request UX, recovery export/import, encryption/key handling, retention/cleanup policy, native storage adapters, and any data migration.

**Status:** inspected; investigated; remediation designed; awaiting Owner approval for persistence-contract/product changes; not implemented; not runtime-tested; not independently verified. No browser storage, application source, database, backup, user data, permission, cloud-sync setting, canonical root, descendant, or RECOIN balance was changed.

**Exact next action:** inspect offline snapshot hydration and application state application for runtime schema validation and stale/corrupt-record handling, then reconcile with existing snapshot validation findings before deciding whether a distinct Cycle 135 is justified.
