# Audit-Archive Index, Chunk Validation and Recovery Audit

**Cycle:** 182  
**Scope:** audit archive index/chunk schemas, deduplication trust, chunk/index write ordering, orphan discovery, index reconstruction and read failure isolation.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `archiveOverflowAuditEntries()`, `readAuditArchiveIndex()`, `readArchivedAuditEntries()`, `readAuditArchiveSummary()` and `atomicWriteFile()`. No live archive file was opened, created, hashed, repaired or modified.

## Positive controls confirmed

- `atomicWriteFile()` writes to a unique temporary file with mode 0600, loops until all bytes are written, fsyncs the file, renames atomically, and best-effort fsyncs the containing directory.
- New audit chunks are SHA-256 hashed, written atomically, read back and hash-verified before index update.
- The archive index is also written atomically and hash-verified before the archive writer reports success.
- The active audit-log overflow is retained when `archiveOverflowAuditEntries()` reports failure.
- The reader rejects path traversal in chunk filenames, verifies each chunk hash against the index, and reports missing or mismatched chunks.
- These controls protect against many accidental write/corruption cases; they do not yet make the multi-file chunk+index operation a recoverable transaction.

## Finding RE-281 — deduplication trusts recent archive chunks without verifying their hashes

**Root cause:** before archiving a new overflow batch, `archiveOverflowAuditEntries()` reads up to the 25 most recent indexed chunk files and adds their entry IDs to `knownIds`. This deduplication pass validates the filename but does not compare the chunk file's actual SHA-256 with the hash stored in the index. Later, the normal archive reader does verify the hash and skips a mismatched chunk.

**Impact/evidence:** if a recent chunk is corrupted but remains parseable and contains IDs matching the current active overflow, the dedupe pass can treat those IDs as already archived. If all overflow IDs are considered known, it returns `ok: true` with zero new entries. The caller then trims active audit state to the 500-entry ceiling. The later reader detects the chunk hash mismatch and skips the corrupted chunk, so the original active entries can be lost from the verified archive view. This is a conditional but real data-loss path confirmed by control-flow inspection; no archive was read or corrupted.

**Preferred solution:** verify each candidate chunk's SHA-256 against its indexed metadata before trusting any contained IDs for deduplication. If a recent chunk is missing, malformed or hash-mismatched, abort archival with `ok: false`, preserve all active overflow records, and surface an Owner-visible integrity error. Never use unverified archive content as proof that an active record is already preserved.

**Alternative:** maintain a separate durable, integrity-verified ID manifest for deduplication, updated transactionally with the chunk index. This adds a second consistency surface and must be covered by the same recovery protocol.

**Dependencies/resources:** Owner-approved archive integrity contract; per-chunk schema validation; fault-injection tests; safe recovery procedure for already-corrupted indexes/chunks.

**Security/data implications:** this is a direct audit-evidence preservation risk. Do not trim active records on unverified deduplication. Do not overwrite, delete or quarantine existing archive chunks during remediation without Owner approval.

**Verification criteria:** create synthetic valid and corrupted recent chunks; if a hash mismatch exists, archiving returns failure and active overflow remains byte-for-byte unchanged; valid duplicate chunks deduplicate only after verified hash; corrupted chunk cannot suppress a new active record; restart preserves both source and archive evidence; independent ID/count comparison confirms no missing entries.

**Approval/status:** archive algorithm change requires Owner approval before source implementation. Inspected; unsafe dedupe trust confirmed statically; preferred/alternative solutions designed; no archive/source changes or runtime tests; not independently verified.

## Finding RE-282 — chunk/index writes are not a recoverable transaction and orphan chunks are not reconciled

**Root cause:** archive writer creates and verifies a chunk file first, then writes and verifies the shared `audit-index.json`. If index update fails after the chunk write, the function returns failure and the active state is correctly retained, but the newly written chunk remains on disk without an index entry. The reader enumerates only indexed chunks; no orphan scan/reconciliation or index reconstruction path was found. The index reader validates only top-level format and that `chunks` is an array; per-chunk metadata and count consistency are not comprehensively validated.

**Impact/evidence:** orphan chunk files are invisible to normal archive reads/status and may be written again on retry, causing duplicate disk use. If the index itself becomes malformed/unreadable, the archive reader cannot reconstruct the index from independently verified chunk files. This creates a single-point-of-failure and recovery gap, though active logs are retained when the writer reports failure. No write failure was induced.

**Preferred solution:** implement a recovery scanner that enumerates candidate chunk files without modifying them, validates filename pattern, JSON schema, chunk ID, entry count, stable IDs and SHA-256, and produces a proposed reconciliation report. Only after explicit Owner approval should a rebuilt index be atomically written from verified chunks. For normal writes, use a small transaction journal/manifest with states `chunk_prepared`, `chunk_verified`, `index_committed`; recovery can safely finish or report each interrupted phase. Never delete orphan chunks automatically.

**Alternative:** write a versioned immutable index snapshot and a separate append-only index journal, then compact the index only after verified reconciliation. This improves recoverability but adds complexity and storage overhead.

**Dependencies/resources:** Owner-approved repair procedure; schema validator; archive scanner; transaction journal; read-only preview and explicit Owner commit; backup/preservation assurance for index repair.

**Security/data implications:** all original chunks and active logs must remain intact. Recovery must not infer missing data, silently drop unrecognized chunks, or trust filenames alone. Do not automatically rebuild or replace the index in production.

**Verification criteria:**
1. Inject failure after chunk write but before index write; active audit logs remain intact and orphan chunk is detected by read-only scanner.
2. Retry does not create unbounded duplicate chunks; verified orphan can be reconciled only through approved recovery.
3. Corrupt/missing index produces a complete proposed inventory and does not mutate files.
4. Rebuilt index includes only schema-valid, hash-verified chunks and preserves every stable entry ID/count.
5. Malformed per-chunk metadata, invalid filenames, count mismatch and malformed JSON are isolated and reported without aborting unrelated chunk discovery.
6. Restart after every transaction phase recovers or reports the exact state without deleting source evidence.
7. Independent review compares index, chunk files and active audit entries for duplicates and omissions.

**Approval/status:** any index reconstruction or production repair requires explicit Owner approval. Inspected; orphan/recovery gap confirmed statically; solution and alternative designed; no archive access or runtime tests; not independently verified.

## Revalidation — existing findings, not new IDs

- **RE-280:** read API returns `ok: true` even when chunks are skipped/errors are present; RE-282 adds the writer/index recovery side, not a duplicate.
- **RE-279:** archived history still lacks cursor pagination.
- **RE-272:** security incidents are truncated without archival.
- **RE-261:** backup pruning conflict remains; no backup operation occurred.

## Remediation register and cycle acceptance

- RE-281: inspected; unverified deduplication trust can suppress active records; solution designed; Owner approval required.
- RE-282: inspected; chunk/index partial-commit and orphan-recovery gap confirmed; read-only scan plus approved index reconstruction designed; Owner approval required.
- Positive atomic-write and active-overflow-preservation controls retained.
- No archive files were opened or changed, no backups created/deleted, no source/state/database changes, and no runtime tests.
- **Exact next action:** Cycle 183 — audit local state write transaction ordering and audit/backup interactions around archive compaction, including primary/last-good state consistency after archive success/failure. Read-only; do not invoke persistence or backup operations.
- **Meaningful cycles completed:** 123
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** two distinct archive integrity/recovery weaknesses have root causes, evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. No unverified correction or archive operation is claimed.
