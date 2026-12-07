# Descendant Version-History, Metadata and Lineage Growth Audit

**Cycle:** 198  
**Scope:** descendant version-history growth, untrusted metadata bounds, protected-resource/module arrays, generation depth and lineage-path amplification, plus backup/state validation limits.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source/test inspection.  
**Method:** inspected `server/store.ts`, `server.ts`, `server/backupManager.ts`, `src/types/recursiveEarth.ts`, and descendant access/role tests. No oversized request was submitted, no descendant was modified, and no state, backup, database or production operation occurred.

## Positive controls confirmed

- Express standard JSON parsing has a 10 MB request limit; the larger 64 MB parser is reserved for the Owner backup-import preview route.
- Create/policy routes filter some values by primitive type and normalize permission flags to strict booleans.
- Backup state validation checks that descendant `version_history` and `lineage_path` are non-empty arrays.
- The Owner backup import has separate raw/ciphertext/plaintext size limits in the existing backup manager.

These controls are not per-field or cumulative descendant-data limits. A 10 MB request ceiling still permits large repeated mutations, and the inspected state validator does not enforce array depth/count or serialized descendant size.

## Finding RE-317 — descendant version history and changelog data grow without bounds

**Root cause/evidence:** `evolveDescendantVersion()` trims but does not length-limit `new_version` or `changelog`, then unshifts a new `version_history` entry on every call. There is no maximum entry count, cumulative byte budget, duplicate-version rule, or archival policy in the inspected method. The HTTP route checks only that `new_version` is a non-empty string and passes the changelog through. The type defines unrestricted strings. Backup validation checks only that `version_history` is a non-empty array.

**Impact:** repeated authorized version releases can grow the global JSON state, backups, serialization cost and restore time indefinitely. A single near-limit changelog can add a large durable record; repeated entries amplify storage and CPU costs. This is a static growth risk; no oversized input was sent.

**Preferred solution:** define an Owner-approved versioning contract: strict UTF-8 byte limits for version labels/changelogs, validated version syntax or documented label rules, bounded per-entry metadata, and a durable append-only version-event archive with stable IDs and integrity receipts. Keep the full history retrievable; do not delete older versions to enforce an active-window limit. Add rate/volume limits for repeated release operations and Owner telemetry for growth.

**Alternative:** until the archive exists, enforce small per-field byte limits and a conservative maximum active history count while preserving overflow in a non-destructive local archive. If archive persistence fails, reject the version mutation rather than dropping history.

**Dependencies/resources:** Owner approval for version format/retention; archive format and atomic commit support; field-byte validator shared by API and store; backup/restore compatibility; rate-limit policy.

**Security/data implications:** protect global state availability and preserve immutable release provenance. No historical version or changelog should be deleted or rewritten.

**Verification criteria:** isolated tests reject overlong UTF-8 version/changelog fields before mutation; repeated evolution remains within active-state budgets while every version remains retrievable by ID; archive/index hashes and read-back verify; restart and backup/restore preserve full history; invalid/duplicate versions follow the approved contract; failure injection never drops history or reports success.

**Status:** inspected; unbounded history and field lengths confirmed statically; preferred/alternative remedies designed; no oversized input or runtime test; not independently verified; Owner approval required.

## Finding RE-318 — descendant metadata arrays and lineage depth have no cumulative bounds

**Root cause/evidence:**
- `createDescendant()` accepts `protected_resources` and `modules` arrays without count/byte limits; name, purpose and runtime are trimmed or defaulted but not length-limited. The route filters array element types but does not cap array length or individual string size.
- `updateDescendantPolicy()` maps and trims every supplied `protected_resources` entry without count or byte limits.
- When a parent is supplied, `generation_number` is set to parent generation + 1 and `lineage_path` copies the entire parent path and appends one new string. No maximum generation, ancestry depth or path-byte budget is enforced.
- Backup validation verifies only that `lineage_path` is a non-empty array; it does not validate maximum depth, element length or total serialized size.

**Impact:** a valid 10 MB request can introduce a large metadata array, and repeated descendant creation can create progressively deeper lineage paths whose copied arrays produce superlinear aggregate state growth. Large metadata also increases every full-state persistence and backup. No oversized payload or deep chain was created.

**Preferred solution:** apply a shared schema validator at both route and store boundaries with explicit UTF-8 byte ceilings, array item-count limits, per-item length limits, and a maximum serialized descendant record budget. Model ancestry primarily through immutable parent IDs and a verifiable lineage registry; derive a bounded display path rather than copying the full path into every generation. Define a maximum operational depth or an Owner-approved exception path, preserving the full ancestry in the registry.

**Alternative:** retain the existing embedded path for compatibility but reject new generations once a conservative Owner-approved depth/byte threshold is reached; keep existing descendants untouched and offer a staged, non-destructive migration proposal for future versions.

**Dependencies/resources:** Owner approval for schema/compatibility/depth policy; shared validator; migration and backward-compatibility plan; isolated state/backup budget tests; lineage integrity and access-control regression tests.

**Security/data implications:** prevent resource exhaustion without deleting existing descendants, lineage or backups. Parent IDs and lineage metadata remain protected by current visibility rules; validation errors must not disclose hidden parent details.

**Verification criteria:** route and direct-store tests reject oversized names/purpose/runtime, oversized arrays/items and excessive lineage depth; accepted descendants stay within serialized byte budget; parent-ID lineage reconstruction exactly matches existing valid paths; access/export/bridge/RE authorization remains unchanged; backup validation rejects malformed/over-budget new records without mutating existing data; restart preserves the full lineage.

**Status:** inspected; missing cumulative limits confirmed statically; preferred/alternative remedies designed; no oversized input or runtime test; not independently verified; Owner approval required.

## Revalidation — parser and backup controls

- The standard Express JSON parser is limited to 10 MB; the 64 MB parser is selected only for Owner backup-import preview.
- Backup state validation checks descendant arrays exist and are non-empty, but not their maximum sizes/depth.
- Existing backup import limits do not prevent ordinary descendant creation/evolution requests from repeatedly expanding local state.
- No prior issue was reclassified as fixed; RE-271 untrusted login identifier retention and RE-312/313 persistence gaps remain open and distinct.

## Test coverage and limitations

- Inspected `tests/descendantAccessPolicy.test.ts` and `tests/roleCapabilityAccess.test.ts`; these cover visibility and strict permission behavior, not version-history count/byte limits, metadata array budgets, lineage-depth bounds or backup amplification.
- No local tests were run: only read-only GitHub access was available. No oversized request, deep lineage, backup, or mutation was executed.

## Remediation register and acceptance

- **RE-317:** unbounded version-history count and version/changelog lengths; immutable version archive, strict byte limits and release-volume controls designed; Owner approval required.
- **RE-318:** unbounded descendant metadata arrays and copied lineage depth; shared schema/byte validator and parent-ID lineage registry designed; Owner approval required.
- RE-271, RE-312/313 remain open; no duplicate IDs.
- No source/state/descendant/lineage/version/backup/database/Supabase/production changes occurred.
- **Next task:** Cycle 199 — read-only audit of backup and restore handling for descendant histories/lineage, including whether restore validation verifies referenced parents, generation continuity, version ordering and total resource budgets. Do not import, restore, or modify backups.

**Meaningful-cycle result:** two distinct state-growth and validation findings with root causes, evidence, preferred/alternative remedies, dependencies, security/data implications, Owner approval status and measurable verification criteria.

**Cycle acceptance:** accepted as a read-only audit deliverable. No issue is represented as fixed; no runtime test or independent verification is claimed.
