# Project ZIP Writer Size, Offset and Finalization Audit

**Cycle:** 156  
**Scope:** ZIP writer raw-byte/file-count ceilings, actual read sizes, filename-length fields, 32-bit ZIP fields and end-of-central-directory consistency.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only source analysis. No ZIP was generated; no project file was modified.

## Finding RE-243 — total archive size ceiling is enforced on pre-read lstat sizes, not actual bytes consumed

### Evidence

- server/projectArchive.ts blob f50a2bcab1b9209ab1675ce4a0ce711e556b9266:
  - Lines 20–21 define MAX_ARCHIVE_FILES=10,000 and MAX_ARCHIVE_RAW_BYTES=128 MiB.
  - Lines 123–128 add lstat.size to totalRawBytes and enforce the 128 MiB ceiling during collection.
  - Lines 158–160 later call fs.readFileSync(item.absolutePath), but do not compare raw.length to item.size or re-enforce the cumulative limit using actual bytes read.
  - Lines 238–250 report rawBytes from the earlier walkState.totalRawBytes rather than actual consumed bytes.
- Collection and reading are separate phases, and the source tree can change between them. This is also related to RE-241's path replacement race, but this finding concerns content-size/byte accounting even when the replacement remains a regular file.
- The file count ceiling is 10,000, below ZIP's 16-bit entry-count maximum. With the 128 MiB raw limit honored, the 32-bit size/offset fields are comfortably bounded for realistic path lengths. The 16-bit filename-length write will throw on an out-of-range value rather than silently truncate. No independent ZIP64/offset overflow was demonstrated under the intended 128 MiB limit.

### Root cause

The writer trusts lstat metadata collected earlier, then reads each file into memory later without verifying that the opened file is the same object or that its actual bytes match the preflight size. A file that grows or is replaced after collection can exceed the configured 128 MiB ceiling, and the returned rawBytes value under-reports the bytes actually consumed.

### Impact

A concurrent/local writer can cause the archive generator to read and buffer substantially more data than the 128 MiB safety ceiling, increasing memory pressure or causing process exhaustion. If actual data exceeds 32-bit ZIP size/offset limits, Buffer field writes may throw after the large read/allocation. The file count remains bounded, but the raw-byte/memory limit can be bypassed. No oversized file was created or read in this audit.

## Preferred remediation

1. Open each file once with a no-follow handle and validate regular-file type and file identity via fstat; reuse the handle for the read (also addresses RE-241).
2. Compare opened-handle size/device/inode/mtime with collected metadata before reading; fail if any differ.
3. Enforce a per-file ceiling and cumulative actual-byte ceiling while reading. Use bounded streaming or bounded descriptor reads; do not call unbounded readFileSync on an untrusted live path.
4. After reading, compare actual byte count with expected size and re-check handle metadata. If content changed during read, discard the candidate and fail closed.
5. Track actualRawBytes from consumed bytes and return that value; never report the preflight estimate as actual.
6. Before writing ZIP headers, explicitly validate:
   - file count <= 65,535;
   - UTF-8 filename byte length <= 65,535;
   - compressed/uncompressed sizes <= 0xFFFFFFFF;
   - local-header offsets and central-directory size/offset <= 0xFFFFFFFF;
   - total ZIP buffer length and actual raw bytes within configured ceilings.
7. Keep 128 MiB and 10,000-file ceilings or lower them based on memory budgets; do not raise them without platform measurements.
8. If a limit or metadata check fails, abort before returning any archive buffer; no partial ZIP should be returned.

### Alternative

Generate from an immutable read-only snapshot with a precomputed manifest and bounded stream reader. This reduces live-tree mutation races but costs temporary storage and still requires actual-byte ceilings and ZIP field validation.

## Verification

- Deterministically mutate a file between collection and read via an injected filesystem adapter/test hook: same path/same regular file grows beyond 128 MiB; replace with a larger regular file; shrink/change mtime; assert fail closed and no buffer returned.
- Simulate reads that exceed the configured cumulative limit and per-file limit; assert bounded memory and immediate abort.
- Test exact boundaries for 10,000/10,001 files, 65,535/65,536 filename bytes, 0xFFFFFFFF/0x100000000 sizes and offsets using metadata fixtures without allocating huge buffers.
- Parse generated small ZIP fixtures and verify local/central header sizes, CRC, entry count, offsets and EOCD consistency.
- Assert reported rawBytes equals actual consumed bytes.
- Re-run RE-240/241/242 disposable tests: session exclusion, symlink swap rejection and safe entry names.
- Ensure no source file or backup changes during test.

## Cross-reference

- RE-240: session/runtime artifact exclusion.
- RE-241: path identity and symlink TOCTOU.
- RE-242: cross-platform entry-name traversal.
- RE-243: actual read-size/byte-budget bypass; distinct content-size control failure.

## Approval and status

**Owner approval required:** ZIP writer refactor, bounded streaming/read adapter, safety ceilings and any snapshot approach.

**Status:** actual-byte accounting gap confirmed by source inspection; no oversized read or ZIP generation executed; preferred/alternative remediation designed; no code changes; no runtime tests; not independently verified.

**Exact next action:** Owner review of handle-based bounded ZIP reading and size ceilings. After approval, implement deterministic filesystem-adapter tests in a disposable project tree before any live project archive is generated.
