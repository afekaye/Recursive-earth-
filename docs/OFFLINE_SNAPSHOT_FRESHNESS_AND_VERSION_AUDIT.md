# Offline Snapshot Freshness, Version Binding and Cache-Invalidation Audit

**Cycle:** 192  
**Scope:** IndexedDB snapshot identity, schema/version metadata, server revision binding, freshness/TTL, stale fallback, cache invalidation and overwrite safety.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `saveOfflineSnapshot()`, `loadOfflineSnapshot()`, `OfflineSnapshotRecord`, `apiRequest()`, AuthGate and repository call-site search. No snapshot was saved, loaded, restored, deleted or submitted; no server state was changed.

## Positive controls confirmed

- Snapshot writes resolve only after the IndexedDB readwrite transaction completes.
- Storage errors return `false` from save and a distinct `unavailable` result from load.
- The reader distinguishes a missing snapshot from an unavailable/malformed record.
- `apiRequest()` always uses the server fetch path; no automatic stale-snapshot fallback or snapshot-to-server restore path was found in the inspected API helper.
- No active `saveOfflineSnapshot()` or `loadOfflineSnapshot()` application call site was found; the helper currently appears unintegrated.

## Finding RE-302 — offline snapshots have no user identity, schema version, server revision or freshness contract

**Root cause:** `OfflineSnapshotRecord` stores only `key`, arbitrary `data` and `saved_at`. `saveOfflineSnapshot()` accepts arbitrary data and key without account binding, schema version, server revision, source checkpoint or byte limit. `loadOfflineSnapshot()` checks only for a data property and string `saved_at`; it does not validate timestamp format/age, compare against a current server revision, validate the data schema or scope the record to the authenticated user. No snapshot deletion/expiry/compaction API was found.

**Impact/evidence:** if a future consumer uses a shared key such as an ecosystem overview, one browser account could load another account's snapshot; stale data can be presented without an age/revision warning; and a future restore/sync consumer could submit stale state unless it adds its own compare-and-swap guard. No direct server overwrite path was found in the current helper, so this is a latent cache-integrity/privacy risk rather than a confirmed current server-state overwrite.

**Preferred solution:** define a versioned, user-scoped snapshot envelope containing user ID, dataset/key, schema version, server revision/ETag, source timestamp, local save time, integrity hash and expiry policy. On load, verify identity, schema, hash and age; label stale data explicitly and never treat it as authoritative. Any future write-back must use server-side compare-and-swap against the recorded revision and require conflict review—never blind overwrite. Add Owner/user-controlled invalidation and non-destructive export before expiry.

**Alternative:** keep snapshots read-only and disable restoration/write-back entirely until the versioned envelope and conflict protocol are approved. If a snapshot is stale or belongs to another account, refuse to load it into the active account and preserve it in a quarantined namespace for owner review.

**Dependencies/resources:** Owner-approved offline snapshot policy; stable user ID; versioned schema registry; server revision/ETag contract; RE-300 account-scoped queue design; RE-299 offline reconciliation; data export/quarantine UI.

**Security/data implications:** do not delete existing snapshots during migration or account switching. Do not store bearer tokens or credentials in snapshot data. Preserve the distinction between cached, stale, verified-current and server-authoritative state. No snapshot or user data was accessed.

**Verification criteria:**
1. Snapshot created by User A cannot be loaded by User B.
2. Unknown schema version, invalid hash, malformed timestamp or expired snapshot is rejected/clearly marked.
3. Server revision mismatch results in stale/conflict status, never silent overwrite.
4. Same revision and schema produce deterministic load.
5. A future restore/write-back uses server compare-and-swap and returns conflict if newer server state exists.
6. Account logout/switch isolates snapshots without deleting them.
7. Snapshot byte/key quotas and expiry are enforced non-destructively.
8. Tests cover unavailable IndexedDB, malformed record, stale version, schema migration, account switch and crash/restart.

**Approval/status:** snapshot schema, retention and restore behavior require explicit Owner approval. Inspected; missing identity/version/freshness contract confirmed statically; preferred/disabled-write-back alternatives designed; no snapshot/source/state operation or runtime test; not independently verified.

## Remediation register and cycle acceptance

- RE-302: inspected; snapshot helper lacks user scope, schema/server revision, freshness and expiry contract; versioned read-only snapshot design and disabled-write-back alternative documented; Owner approval required.
- RE-300 queue identity issue remains separate; RE-299 RECOIN offline reconciliation remains absent.
- No snapshot was read/written/deleted, no restore/sync/network operation occurred, and no source/state/database/Supabase/production change was made.
- **Exact next action:** Cycle 193 — audit offline queue and snapshot integration coverage, application startup behavior, stale-state indicators and UI messaging to determine whether users can mistake cached or missing data for current authoritative data. Read-only; do not load or alter stored snapshots.
- **Meaningful cycles completed:** 134
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** a distinct offline snapshot privacy/freshness weakness has root cause, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Current dormant status and absence of direct server overwrite are explicitly stated.
