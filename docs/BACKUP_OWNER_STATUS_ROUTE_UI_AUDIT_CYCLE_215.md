# Recursive Earth — Cycle 215 Owner Backup Status Route and UI Audit

**Cycle:** 215  
**Date:** 7 December 2026  
**Repository:** `afekaye/Recursive-earth-`  
**Canonical ledger branch:** `docs/recursive-earth-500-cycle-ledger-2026-12-06`  
**Inspected ledger checkpoint:** `69e59e1d83a498eeb9506685cfdaa1593eaf4611`  
**Application baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Scope:** read-only audit; no UI, route, backup, source, database, financial, permission or production mutation.

## 1. Objective

Map the existing Owner backup status route, response contract, backing store methods and Owner UI. Identify where the capacity, full-inventory and degraded-durability states from Cycle 214 can be surfaced without exposing filesystem paths, secrets or backup internals to non-Owner users.

## 2. Files and exact source locations inspected

| File | Relevant location | Inspection |
|---|---|---|
| `server.ts` | lines 1613–1617 | `GET /api/owner/backups` route and Owner guards |
| `server/store.ts` | lines 8552–8574 | `getBackupStatusSnapshot()` response construction |
| `src/types/recursiveEarth.ts` | lines 1259–1325 | verification, manifest, quarantine and status types |
| `src/components/OwnerAuthorityView.tsx` | lines 118–129, 721–920, 928 onward | status loading, backup status panel, manifest/quarantine display and encrypted recovery status |
| `server/backupManager.ts` | lines 246 onward and 348 onward | quarantine metadata listing and manifest listing |
| `docs/BACKUP_CAPACITY_AND_INTEGRITY_RECONCILER_DESIGN.md` | sections 2–6 | proposed capacity states, inventory classifications, Owner visibility and dependencies |
| `docs/BACKUP_NO_OVERWRITE_PLATFORM_COMPATIBILITY_AUDIT.md` | sections 3–7 | durability, orphan-pair, capacity and platform blockers |

All paths and line locations refer to the inspected source revision; line locations must be refreshed if source changes.

## 3. Existing route and authorization

The current status endpoint is:

`GET /api/owner/backups`

It is registered with both `requireAuth` and `requireOwner`, then returns `store.getBackupStatusSnapshot()`. The inspected route does not accept a user-supplied filesystem path or backup-directory argument.

The Owner UI loads this endpoint as part of its governance-panel initialization and stores the response in `backupStatus`.

**Positive control:** the route is Owner-gated at the server boundary. The UI is not the security boundary. No change to route permissions is proposed.

## 4. Existing response contract

The current `BackupSystemStatus` includes:

- primary state-file existence and byte size;
- last-good existence and byte size;
- last persistence timestamp and error;
- persistence-blocked-on-corruption flag;
- last recovery event;
- parseable backup manifests;
- parseable quarantine metadata;
- last encrypted export and restore timestamps;
- active staged-import count;
- audit-archive status;
- unresolved sync-conflict count.

The status snapshot does **not** currently provide:

- filesystem total, used, available or backup-root bytes;
- capacity state, threshold, reserve or pause reason;
- recent backup growth rate or estimated time to reserve;
- a complete inventory of every archive, manifest, temporary artifact and unknown entry;
- counts for orphan archives, orphan manifests, malformed manifests, hash mismatches, invalid archives, temporary aliases, path collisions or symlinks;
- a scan ID, inventory hash, scan timestamp or reconciliation result;
- a typed durability state distinguishing durable, platform-degraded, uncertain and failed publication;
- platform/filesystem capability evidence for hard-link or directory-fsync support.

## 5. Existing inventory limitations

`listBackupManifests()` enumerates manifest sidecars and skips malformed/unreadable sidecars. It does not enumerate the backup directory as a complete inventory and therefore cannot, by itself, discover orphan archives or classify arbitrary temporary/unknown files.

`listQuarantinedFiles()` enumerates `.meta.json` entries and skips malformed/unreadable metadata. It is a parseable metadata view, not a complete inventory of quarantine-directory contents.

The existing response is therefore a useful operational summary, but its manifest count must not be described as the count of every archive or every recovery-capable artifact.

This revalidates existing RE-329/RE-331 findings. No duplicate primary issue ID is created.

## 6. Existing Owner UI mapping

The Owner backup panel currently displays:

- primary and last-good byte sizes and existence;
- parseable archive count;
- quarantine metadata count;
- last atomic flush time;
- write-locked, persistence-warning or nominal atomic-flush label;
- persistence error text;
- last recovery event and details;
- backup manifest rows and verification state;
- quarantine filename, size, shortened SHA-256, timestamp and reason;
- encrypted export/restore timestamps and staged-import count.

The panel does not yet render the Cycle 214 capacity states, reserve calculation, full artifact inventory, reconciliation scan evidence, growth forecast or typed publication-durability status because those fields are not present in the current status contract.

The UI already has a natural insertion point: the existing Owner-only backup status panel. No new public endpoint is necessary for an initial Owner-only presentation.

## 7. Path and secret exposure assessment

The inspected `BackupSystemStatus`, `BackupManifest` and `QuarantinedFileInfo` contracts contain filenames and diagnostic metadata, but no explicit absolute filesystem-root field.

The current route is Owner-gated. The UI displays Owner diagnostics, including persistence and recovery messages. These must remain behind the existing server-side Owner authorization. Any future public or non-Owner status must use a separate minimal DTO and must not forward raw filesystem errors, path details, manifest notes, actor emails, hashes or quarantine diagnostics.

The future inventory scanner should return stable item identifiers and safe display labels to the UI; raw paths and filesystem metadata should remain Owner-only and should not be placed in public status responses.

No actual production API response or live filesystem contents were requested or read in this audit.

## 8. Findings and mandatory resolution register

### RE-261 — capacity monitoring and pause-new-backup

**Status:** Revalidated; open.  
**Evidence:** status contract has no capacity or reserve fields; the Owner panel has no capacity state or pause reason.  
**Root cause:** capacity sensing and backup admission control have not been implemented.  
**Remedy:** implement the Cycle 214 non-destructive capacity adapter, reserve calculation, warning/critical/paused/unknown states and typed backup admission result. Preserve all existing backup files; never prune or overwrite.  
**Alternative:** until reliable capacity sensing exists, do not claim sufficient capacity; pause non-critical backup creation and fail closed when a required pre-operation or pre-restore backup cannot be proven safe.  
**Dependencies:** Owner approval of thresholds/reserve policy; exact-platform filesystem validation; RE-356 durability classification; PR #37 review.  
**Security/data implications:** no path disclosure to non-Owners; no backup deletion or mutation; required backup failure must abort the protected operation before state mutation.  
**Approval:** required before threshold/policy or source implementation changes.  
**Acceptance:** injected capacity states, including unknown and ENOSPC, produce the specified typed response; no existing archive or manifest changes; UI accurately shows the state and blocked operation.  
**Next action:** after Owner approval and preservation/durability gates, implement the read-only capacity adapter first.

### RE-329 / RE-331 — incomplete artifact inventory and Owner visibility

**Status:** Revalidated; open.  
**Evidence:** manifest and quarantine listing functions skip malformed metadata and do not inventory all directory entries; status contract exposes only parseable lists.  
**Root cause:** operational listing is based on parseable sidecars rather than a complete, non-destructive filesystem inventory.  
**Remedy:** implement a read-only scanner using safe directory resolution and `lstat`; classify archives, manifests, temporary artifacts, quarantine entries, malformed metadata, orphan pairs, collisions, symlinks and unknown entries. Produce scan ID, timestamp, inventory hash and classification counts.  
**Alternative:** if a platform cannot safely enumerate a directory or inspect file types, return an explicit incomplete/unknown scan state and preserve all entries.  
**Dependencies:** filesystem adapter validation; Cycle 214 classification contract; Owner-only response DTO.  
**Security/data implications:** do not follow symlinks or paths outside the approved root; do not move, rename, repair or delete files; raw paths remain Owner-only.  
**Approval:** required before source implementation or any repair action.  
**Acceptance:** fixture-based tests for every classification; scanner leaves all bytes and directory entries unchanged; repeat scans are stable for unchanged inventory; non-Owner responses reveal no filesystem details.  
**Next action:** implement only the read-only scanner after approval; keep recovery proposals separate from inventory.

### RE-356 / RE-160 — degraded durability is not represented in the current status contract

**Status:** Revalidated; open.  
**Evidence:** current status exposes persistence error and last flush time, but no typed durability result. The separate PR #37 audit found that its proposed directory-fsync helper suppresses all directory-fsync errors.  
**Root cause:** write completion, file-content verification and directory-entry durability are not represented as distinct machine-readable outcomes.  
**Remedy:** define typed durability outcomes such as `durable`, `platform_degraded`, `uncertain` and `failed`; distinguish documented unsupported-operation errors from genuine I/O errors; propagate EIO, ENOSPC, permission and unknown failures. Surface the status in the Owner panel.  
**Alternative:** keep PR #37 Draft/unmerged and do not claim fully durable backup publication on an unverified filesystem.  
**Dependencies:** exact-platform hard-link/directory-fsync tests; PR #37 review; Owner approval for code changes.  
**Security/data implications:** do not weaken no-overwrite publication; do not delete an archive to hide a partial pair; preserve original files and fail closed for required backups when durability is uncertain.  
**Approval:** required before code changes or PR merge.  
**Acceptance:** injected unsupported, EIO, ENOSPC, permission and unknown errors produce correct distinct outcomes; restart/read-back checks verify publication; UI never labels uncertain publication as fully durable.  
**Next action:** resolve RE-356 and platform compatibility before wiring a durable status into production.

## 9. Recommended status presentation — design only

A future Owner-only panel should have four separate groups:

1. **State durability:** primary/last-good status, last successful flush, typed durability outcome and current write lock.
2. **Capacity:** total/used/free bytes, reserve, capacity state, growth trend and pause reason.
3. **Artifact integrity:** complete inventory counts, verified pairs, orphan/malformed/damaged/temp/quarantined counts and latest scan ID/time/hash.
4. **Recovery readiness:** verified restorable backup count, last verification, active staged imports and explicit blocked operations.

Do not combine "parseable manifest count" with "total backup inventory". Do not label a backup "verified" merely because its manifest exists. Do not report a durable backup when directory-entry durability is uncertain.

## 10. Verification and acceptance

- Repository and ledger branch refs were re-fetched before this audit.
- Actual source and type definitions were inspected at the paths listed above.
- Route authorization was confirmed statically from the route declaration.
- No tests were run; no live API request was made; no filesystem scan or backup operation was performed.
- No source, route, UI, test, database/Supabase, financial, permission, backup or production state was changed.
- This is static source/document inspection, not runtime or platform verification.

**Cycle acceptance:** the existing Owner status route, authorization boundary, response fields, inventory implementation, UI rendering points and missing capacity/inventory/durability fields are mapped. RE-261, RE-329, RE-331, RE-356 and RE-160 have evidence, root cause, remedy, alternatives, dependencies, security/data implications, approval status and measurable acceptance criteria. This is a distinct read-only implementation-planning deliverable.

**Accepted cycle records after this entry:** 158 / 500.

**Next cycle:** Cycle 216 — inspect the Owner policy-mutation and pre-operation backup call sites to determine whether required-backup failures can be ignored before protected state changes. Read-only; do not invoke routes, create backups or change policy/state.
