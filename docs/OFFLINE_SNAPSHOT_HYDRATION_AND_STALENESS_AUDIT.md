# Offline Snapshot Hydration and Staleness Audit

**Cycle:** 135  
**Scope:** validation and freshness of browser-cached Recursive Earth ecosystem snapshots before applying them to application state.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`.  
**Method:** read-only inspection of `src/App.tsx`, `src/lib/offlineSync.ts`, type declarations and existing offline persistence tests. No browser storage was read or changed; no sync, provider call, financial mutation or account operation was performed.

## Executive result

The IndexedDB envelope reader checks that a snapshot has a `data` property and a string `saved_at`, but the application casts the payload to `EcosystemSnapshot` and applies it directly to React state without runtime validation. The cached timestamp is displayed as `lastSyncedAt`, but no maximum age, revision/freshness rule, or stale-financial-data restriction is applied before displaying the snapshot.

Two distinct issues are documented below. Neither establishes that a malformed or stale snapshot has actually caused a production incident.

## Finding RE-225 — cached ecosystem payload lacks runtime schema validation

### Evidence

- `src/lib/offlineSync.ts` blob `5c2e9fcdde96cc8904ac60a535406dcec0709e8f`, lines 158–179: `loadOfflineSnapshot<T>()` retrieves an `OfflineSnapshotRecord<T>`; it checks only that the record owns a `data` property and that `saved_at` is a string, then returns `record.data` as generic type `T`.
- `src/App.tsx` blob `e8768b5032441361b394fa0307e70eda5b26eef1`, lines 355–395: the offline fallback calls `loadOfflineSnapshot<EcosystemSnapshot>()` and directly applies required collections such as `sectors`, `descendants`, `quantum_experiments`, `hardware_profiles` and `reverse_engineering_cases` to application state. Optional fields use a mixture of fallback defaults and nested property access.
- `tests/offlineSyncPersistence.test.ts` blob `8d398eaf53339da1e6b9b3563e7e0835b6cf1dea`: tests distinguish unavailable storage from a missing snapshot and test queue ordering, but do not test malformed nested ecosystem payloads or state-hydration rejection.
- TypeScript generic arguments and interfaces do not validate values read from IndexedDB at runtime.

### Root cause and impact

The storage layer validates the outer record envelope but trusts the serialized payload. The hydration caller treats a compile-time type assertion as runtime proof. Corruption, an older incompatible snapshot, a partially written/imported record, or same-origin tampering can therefore put unexpected values into application state. Components may fail while reading nested objects/arrays, render inconsistent state, or present invalid cached values. No actual corrupt record or UI failure was observed.

### Preferred remediation

1. Treat IndexedDB payloads as `unknown` until a version-aware runtime validator accepts them.
2. Define a complete, versioned `EcosystemSnapshot` schema, including nested sector, descendant, quantum, RECOIN, relationship, loan, desktop preference and optional-module structures.
3. Validate identity binding: the embedded user identity must match the authenticated current user and the snapshot key; reject mismatches without changing the current session or permissions.
4. Validate collection types, required fields, enums, safe integer/number bounds, timestamps, IDs, cross-record references and supported schema version. Do not silently default required financial or authorization fields.
5. Validate before any React state setter is called. Apply the snapshot as one validated hydration result; on failure, preserve the stored bytes, avoid partial state application and show a clear recovery-required status.
6. Keep server-side authorization authoritative. Cached role, policy or capability values may inform offline display only; they must never grant access or authorize writes.
7. Add read-only compatibility handling for legacy versions and quarantine metadata. Do not rewrite, delete or migrate an invalid record automatically.

### Alternative

If a complete validator cannot be safely delivered in one release, hydrate only a small explicitly validated non-sensitive subset (for example, window layout and basic read-only catalogue metadata) and withhold malformed/unsupported modules. Keep RECOIN, identity, permissions, Owner policy and all consequential operations unavailable until a validated authoritative state is obtained.

### Dependencies and verification

Dependencies: approved schema/version contract, inventory of all fields consumed by UI modules, runtime validation library or audited pure validators, legacy compatibility fixtures, and browser test harness.

Acceptance tests: null, primitive, empty object, missing required arrays, wrong nested types, unknown enum/version, malformed timestamps, invalid IDs/references, numeric overflow/fractions, RECOIN invariant violations, mismatched user identity/key, unknown optional fields, legacy valid fixtures and valid current fixtures. Assert that invalid snapshots cause zero state setters/partial hydration, stored bytes remain unchanged, server auth remains intact, and UI presents a safe recovery state. Verify valid legacy/current snapshots preserve intended read-only functionality.

**Approval/status:** Owner approval required before changing stored snapshot format, migration/quarantine behavior, financial/offline availability, or application hydration semantics. Inspected; investigated; solution designed; awaiting approval; not implemented; not runtime-tested; not independently verified.

## Finding RE-226 — offline snapshot freshness is not bounded or represented as non-authoritative

### Evidence

- `src/lib/offlineSync.ts` blob `5c2e9fcdde96cc8904ac60a535406dcec0709e8f`, lines 145–179: each snapshot has `saved_at`, and reads return it, but no age or freshness policy is applied in the storage layer.
- `src/App.tsx` blob `e8768b5032441361b394fa0307e70eda5b26eef1`, lines 355–407: if online loading fails, a found cached snapshot is applied and `lastSyncedAt` is set to `cached.saved_at`; the banner says the app is reading an “authorized local snapshot.” No maximum age, stale marker, revision comparison or financial-data suppression is performed in this path.
- The ecosystem snapshot includes RECOIN state and wallet projections; the fallback applies `recoin_state`, wallets, contribution/value/ULVEES and economic-intelligence data when present.
- No snapshot expiry/freshness test is present in `tests/offlineSyncPersistence.test.ts`.

### Root cause and impact

The snapshot timestamp is metadata for display, not an enforced freshness control. A snapshot may be shown after an arbitrarily long offline interval or after material policy/account/financial changes elsewhere. This can mislead the user about current balances, permissions, policies, sector status or pending work. This audit does not establish that cached state bypasses server-side write authorization; it does not. The risk is stale or unverified information being mistaken for current authoritative state.

### Preferred remediation

1. Add a versioned freshness policy per data class rather than one blanket TTL: identity/authorization/policy, RECOIN balances/ledger, operational state and low-risk catalogue content have different sensitivity.
2. Mark all offline-hydrated state explicitly as cached, timestamped and non-authoritative. Display its age and last confirmed server revision.
3. For RECOIN, loans, treasury/reserve, permissions, Owner policy and other consequential state, label balances/status as unverified and disable any action or UI affordance that could imply the cached value is currently spendable/authorized. Require a fresh server-confirmed revision before consequential actions.
4. Define stale thresholds with the Owner; when exceeded, retain the snapshot for recovery but withhold or visibly downgrade the affected module. Never delete a stale snapshot merely because it is old.
5. Detect clock rollback/invalid timestamps and missing server revision. Do not infer freshness from local wall-clock time alone.
6. Keep every write server-authorized and revision-checked. Offline cache freshness must not become an authorization mechanism.

### Alternative

If reliable freshness cannot be established offline, show the snapshot in a read-only “last known state” mode with explicit age and module-specific unavailable states. Preserve it for user review and recovery, but do not show it as current or actionable.

### Dependencies and verification

Dependencies: Owner-approved per-domain freshness thresholds, authoritative server revision semantics, UI state contract for cached/unverified data, and a test clock.

Acceptance tests: fresh/near-threshold/expired snapshots, clock rollback, missing or regressed revision, long offline periods, account switch, permission/policy change after snapshot, changed RECOIN balance on server, and re-connect reconciliation. Assert no cached RECOIN value is represented as confirmed spendable value; no cached policy grants permissions; no consequential action is accepted without server authorization and current revision; stale data is preserved rather than deleted.

**Approval/status:** Owner approval required for freshness thresholds, module availability and consequential UI behavior. Inspected; investigated; solution designed; awaiting approval; not implemented; not runtime-tested; not independently verified.

## Cross-reference and non-duplication

- RE-154 remains the authoritative finding for global offline mutation queue records not being bound to their originating user. This audit re-confirmed the queue is globally listed but does not create a second issue or count RE-154 again.
- RE-224 concerns browser-origin storage durability/eviction, not payload schema or freshness.
- RE-221 concerns AI provider structured-output validation; RE-225 concerns local cached ecosystem payload hydration. They share the broad principle of runtime validation but have different ingress boundaries, data, callers and remediation.
- RE-118/RE-119 concern server startup/state recovery validation. They do not validate browser IndexedDB snapshots; no overlap is claimed as a duplicate.

## Cycle result and safety

**Deliverable:** `docs/OFFLINE_SNAPSHOT_HYDRATION_AND_STALENESS_AUDIT.md`.

**Status:** two distinct findings investigated and given preferred/alternative remediation, dependencies, security/data implications, implementation steps and measurable independent-verification criteria. Both await Owner approval for product/data-handling changes. No source code, browser storage, server state, database, backup, user data, permission, cloud-sync setting, canonical root, protected descendant or RECOIN balance was changed. No runtime tests or browser simulations were executed.

**Exact next action:** inspect offline queue creation, persistence and account-switch lifecycle against RE-154, then determine whether a new distinct queue durability/replay issue exists beyond the already-documented global actor-binding defect. Do not replay, delete, migrate or mutate queued records.
