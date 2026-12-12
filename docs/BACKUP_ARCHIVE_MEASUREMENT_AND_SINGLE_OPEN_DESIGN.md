# Backup Archive Measurement and Single-Open Reader Design

**Status:** supplemental design and read-only measurement procedure; no production implementation.
**Target:** existing draft PR #146 branch `docs/persistence-archive-remediation-contract-2026-12-11`.
**Reviewed main:** `b26e12c1ec15377759ac540bac60be9c15c77473`.
**Reviewed source:** `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`.
**Guardrails:** do not modify production state, backup files, backup retention, databases, canonical roots, descendants, credentials, permissions or deployment. Do not choose a production size limit until the measurement and host-budget evidence is available.

## 1. Measurement status and evidence

The current backup manifest schema already records:

- `raw_bytes`: serialized JSON byte length before gzip.
- `compressed_bytes`: gzip archive byte length.
- `trigger` and `created_at`: cohort and time-window metadata.

The current backup writer uses JSON serialization followed by gzip level 6. These fields are suitable for a first-pass size distribution, but they are claims in manifest metadata. A read-only measurement must compare `compressed_bytes` with the actual archive's `lstat` size and separately report missing, symlinked, non-regular or mismatched files.

**No production backup directory or manifest collection was available during this repository review.** Consequently, there are no measured production percentiles, largest legitimate archive, or host memory/CPU figures in this document. Repository source and synthetic fixtures are not substitutes for that evidence.

## 2. Read-only manifest measurement

Run the following on the trusted host that holds the real backup directory, with a read-only account and the exact backup directory supplied by the Owner/operator. It reads manifest sidecars and archive metadata only; it never opens or parses archive payloads, never writes to the backup directory, and does not print actor emails, state content, wallet data, descendant data, or backup identifiers.

```bash
node --input-type=module - /absolute/path/to/backup-directory <<'NODE'
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
if (!dir || !path.isAbsolute(dir)) {
  throw new Error('Supply the absolute backup directory as the first argument.');
}

const records = [];
// This is a ceiling for tiny metadata sidecars in this read-only tool,
// not a production compressed-archive or plaintext limit.
const MAX_MANIFEST_BYTES = 1024 * 1024;
const noFollow = fs.constants.O_NOFOLLOW ?? 0;
const anomalies = {
  malformed_manifest: 0,
  symlink_manifest: 0,
  missing_archive: 0,
  symlink_archive: 0,
  non_regular_archive: 0,
  compressed_size_mismatch: 0,
  invalid_size_fields: 0,
};

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const index = Math.max(0, Math.ceil(p * sorted.length) - 1);
  return sorted[index];
}

for (const name of fs.readdirSync(dir)) {
  if (!name.endsWith('.manifest.json')) continue;
  const manifestPath = path.join(dir, name);
  let manifestStat;
  try {
    const manifestFd = fs.openSync(manifestPath, fs.constants.O_RDONLY | noFollow);
    let manifestText;
    try {
      manifestStat = fs.fstatSync(manifestFd);
      if (!manifestStat.isFile() || manifestStat.size > MAX_MANIFEST_BYTES) {
        anomalies.malformed_manifest++;
        continue;
      }
      manifestText = fs.readFileSync(manifestFd, { encoding: 'utf8' });
    } finally {
      fs.closeSync(manifestFd);
    }
    const m = JSON.parse(manifestText);
    if (
      !Number.isSafeInteger(m.raw_bytes) || m.raw_bytes < 0 ||
      !Number.isSafeInteger(m.compressed_bytes) || m.compressed_bytes <= 0 ||
      typeof m.created_at !== 'string' ||
      typeof m.trigger !== 'string' ||
      typeof m.archive_filename !== 'string' ||
      path.basename(m.archive_filename) !== m.archive_filename
    ) {
      anomalies.invalid_size_fields++;
      continue;
    }

    const archivePath = path.join(dir, m.archive_filename);
    let archiveStat;
    let archiveFd;
    try {
      archiveFd = fs.openSync(archivePath, fs.constants.O_RDONLY | noFollow);
      archiveStat = fs.fstatSync(archiveFd);
    } catch (error) {
      if (error?.code === 'ELOOP') anomalies.symlink_archive++;
      else if (error?.code === 'ENOENT') anomalies.missing_archive++;
      else anomalies.non_regular_archive++;
      continue;
    } finally {
      if (archiveFd !== undefined) fs.closeSync(archiveFd);
    }
    if (!archiveStat.isFile()) {
      anomalies.non_regular_archive++;
      continue;
    }
    if (archiveStat.size !== m.compressed_bytes) {
      anomalies.compressed_size_mismatch++;
      continue;
    }

    records.push({
      raw: m.raw_bytes,
      compressed: archiveStat.size,
      ratio: m.raw_bytes / archiveStat.size,
      trigger: m.trigger,
      createdAt: m.created_at,
    });
  } catch {
    anomalies.malformed_manifest++;
  }
}

function summarize(rows) {
  const raw = rows.map(x => x.raw).sort((a,b) => a-b);
  const compressed = rows.map(x => x.compressed).sort((a,b) => a-b);
  const ratio = rows.map(x => x.ratio).sort((a,b) => a-b);
  const dates = rows.map(x => x.createdAt).sort();
  return {
    count: rows.length,
    first_created_at: dates[0] ?? null,
    last_created_at: dates.at(-1) ?? null,
    raw_bytes: {
      min: raw[0] ?? null, p50: percentile(raw,.50),
      p90: percentile(raw,.90), p95: percentile(raw,.95),
      p99: percentile(raw,.99), max: raw.at(-1) ?? null,
    },
    compressed_bytes: {
      min: compressed[0] ?? null, p50: percentile(compressed,.50),
      p90: percentile(compressed,.90), p95: percentile(compressed,.95),
      p99: percentile(compressed,.99), max: compressed.at(-1) ?? null,
    },
    raw_to_compressed_ratio: {
      p50: percentile(ratio,.50), p95: percentile(ratio,.95),
      max: ratio.at(-1) ?? null,
    },
  };
}

const cohorts = {};
for (const row of records) {
  (cohorts[row.trigger] ??= []).push(row);
}
console.log(JSON.stringify({
  measurement: 'manifest plus lstat metadata; no archive payload opened',
  valid_archives: records.length,
  all: summarize(records),
  by_trigger: Object.fromEntries(
    Object.entries(cohorts).map(([trigger, rows]) => [trigger, summarize(rows)])
  ),
  anomalies,
}, null, 2));
NODE
```

### Measurement acceptance

1. Run against the actual backup directory without changing its contents.
2. Record the collection date, host/runtime version, backup directory identity (not a user path in public reports), observation window and whether all backup volumes were included.
3. Include every retained legitimate archive, not just recent or manually created backups. Separate manual, pre-operation and any other trigger cohorts.
4. Resolve anomalous manifests/files before using their sizes as evidence. Do not silently count a manifest-only record as a valid archive.
5. Capture a second measurement after the next normal backup interval to detect growth. Keep the output aggregate-only.
6. Preserve the aggregate report as evidence; do not publish raw manifests or archive contents.

For a useful tail estimate, target at least 100 valid archives where available. If fewer exist, report the sample count and observed maximum, and treat the tail percentile as weak evidence rather than a guarantee. Include a time-window comparison so an older small backup population cannot hide recent growth.

## 3. Host resource budget — required measurements

The archive size ceiling must be constrained by both legitimate workload and the actual deployment envelope. Collect these from the host/runtime under representative load:

| Budget input | Required evidence | Why it matters |
|---|---|---|
| Memory limit | Container/cgroup or process memory limit | Hard upper bound |
| Baseline RSS | Idle and normal-workload RSS, preferably p50/p95/p99 over a representative interval | Memory already consumed by the application |
| Available headroom | Limit minus observed high-water RSS minus an explicit emergency reserve | Memory available to archive work |
| Restore concurrency | Enforced maximum number of simultaneous verifications/restores | Multiplies per-restore memory and I/O |
| CPU budget | Restore CPU time and wall-clock time for largest representative valid archive | Prevents decompression/parse denial of service |
| Temporary disk budget | Available disk, quota and cleanup behavior for isolated spool files | Streaming decompression moves pressure from RAM to disk |
| Legitimate size distribution | Section 2 report, split by trigger and time | Establishes expected compressed and raw sizes |
| Parse amplification | Peak RSS while parsing the largest valid JSON state | JSON strings and object graphs can greatly exceed file size |

Do not equate the compressed archive cap with the plaintext cap. Do not assume the encrypted-import 128 MiB plaintext constant is automatically the correct archive-restore limit; it belongs to a different code path and main currently has no corresponding archive decompression ceiling.


### Read-only Linux host snapshot commands

Run on the same host/container that performs backup verification and restore. These commands inspect resource limits and current usage only; they do not change cgroups, process limits, files or backup contents.

```bash
printf '%s\\n' '--- runtime ---'
node --version
uname -a

printf '%s\\n' '--- process memory (replace PID with the Recursive Earth server PID) ---'
PID='<server-pid>'
ps -o pid,rss,vsz,%cpu,%mem,etime,cmd -p "$PID"
grep -E '^(VmRSS|VmHWM|VmSize|Threads):' "/proc/$PID/status"

printf '%s\\n' '--- cgroup v2 memory ---'
if [ -r /sys/fs/cgroup/memory.max ]; then
  cat /sys/fs/cgroup/memory.max
  cat /sys/fs/cgroup/memory.current
  cat /sys/fs/cgroup/memory.peak 2>/dev/null || true
fi

printf '%s\\n' '--- cgroup v1 memory (if applicable) ---'
for f in /sys/fs/cgroup/memory/memory.limit_in_bytes /sys/fs/cgroup/memory/memory.usage_in_bytes; do
  if [ -r "$f" ]; then printf '%s: ' "$f"; cat "$f"; fi
done

printf '%s\\n' '--- filesystem capacity for configured restore staging volume ---'
df -B1 -P '<restore-staging-directory>'
```

For a container, record both the container cgroup limit and the host-level context; do not treat host free memory as the container's available budget. For a non-Linux host, collect the equivalent process/container memory limit, high-water RSS, filesystem quota and runtime version using the platform's native read-only tools.

The snapshot above is only a point-in-time baseline. To measure restore cost, run the approved synthetic benchmark in an isolated staging environment and sample process RSS, cgroup memory, CPU time and staging-volume free space during each restore. Do not benchmark by repeatedly restoring or rewriting production backups. Record the workload identity, archive fixture size, concurrency and runtime version with each measurement.

### Budget derivation rule

Choose limits only after these measurements exist:

- `C_limit` (compressed bytes): above the observed legitimate maximum with documented growth/headroom, but below the maximum input and processing burden allowed by the host budget.
- `P_limit` (decompressed bytes): derived independently from legitimate raw-state sizes and measured parse/restore memory, disk and CPU budgets.
- `R_limit` (peak per-restore RSS): a measured admission-control budget that leaves the emergency reserve untouched.
- `N_restore`: initially serialize restore/verification work to one operation unless measurements demonstrate safe concurrency.
- `T_limit`: a measured wall-clock/CPU deadline based on the largest valid archive plus documented operational headroom.

A candidate policy is acceptable only if the largest known legitimate backup plus documented growth allowance fits all four resource budgets. If the legitimate maximum and safe host budget conflict, do not truncate or prune backups; report the capacity conflict and propose storage/host capacity expansion or an approved archive format change.

## 4. Proposed bounded, single-open archive reader

Implement only after separate Owner approval. This is the proposed processing contract, not production code.

### 4.1 Manifest phase

- Open the manifest under a small, separately documented manifest-size ceiling.
- Reject symlink/non-regular manifest files where supported.
- Validate backup ID, exact expected archive basename, schema/version, digest formats and safe integer byte counts.
- Reject declared compressed size above `C_limit` before opening the archive.
- Do not trust manifest sizes as actual file metadata; compare them to descriptor metadata after archive open.

### 4.2 Archive open and identity

- Resolve the archive path only from the validated backup directory plus validated basename.
- Open once, read-only, requesting no-follow semantics where the platform supports them.
- Immediately call `fstat` on that descriptor. Require a regular file and reject a size above `C_limit` before reading any archive bytes.
- Keep the same descriptor open through the complete compressed-byte hash and decompression pass.
- Do not use `existsSync`, `stat(path)`, `readFileSync(path)`, or a second path-based open as the authority for archive identity.
- Read no more than the initial descriptor size. Require exactly that many bytes; compare descriptor identity/size/timestamps before and after where meaningful.
- A pathname replacement after open must not redirect the reader. In-place mutation must fail digest and/or descriptor-stability checks. Document weaker identity guarantees on platforms where device/inode metadata or no-follow flags are unavailable.

### 4.3 One byte stream, two bounded hashes

Use one pipeline from the opened descriptor:

1. Bounded compressed-byte reader (fixed-size chunks).
2. A pass-through hashing transform for SHA-256 of the exact compressed bytes.
3. Streaming gzip decompressor.
4. A plaintext byte-counting transform that aborts immediately when `P_limit` would be exceeded and hashes the exact plaintext bytes.
5. A private, exclusive-created temporary spool file on a configured trusted staging volume, with restrictive permissions and cleanup in all error paths.

After stream completion, compare compressed length/hash and plaintext length/hash with the manifest. Only then parse and validate the staged plaintext. The restore candidate remains untrusted and must not be published or replace canonical state until all checks pass.

The archive descriptor is opened once. The temporary plaintext spool is a separate file created by the reader; it is not a second open of the archive. Never reopen the archive pathname to restore.

### 4.4 Parse and restore

- Enforce the plaintext ceiling before parsing.
- Prefer a streaming JSON parser with explicit maximum nesting depth, token/string length and collection/record limits if a reviewed dependency is approved.
- If the existing `JSON.parse` path is retained, measure its peak RSS on representative largest-state fixtures and include string allocation plus object-graph amplification in `R_limit`. Do not claim streaming decompression alone bounds parse memory.
- Validate state schema, Owner identity invariants, record counts, lineage and ledger invariants using existing validators.
- Keep the validated candidate detached from live state. Return a structured result such as `verified`, `invalid`, `oversized`, `changed_during_read`, `io_error`, or `resource_limit`.
- Delete the temporary spool on success and every failure path. Do not mutate or prune the source archive.

## 5. Fault-injection and integration test matrix

All tests use synthetic fixtures and isolated temporary directories. They must instrument file opens and reads; do not use the live backup directory.

| Test | Injection / setup | Required assertion |
|---|---|---|
| At compressed limit | Valid archive whose exact descriptor size equals `C_limit` | Accepted if all other checks pass |
| One byte over | Valid archive one byte above `C_limit` | Rejected after `fstat`, before archive read/allocation |
| Sparse oversized file | Sparse regular file with logical size above limit | Rejected by descriptor size without reading its contents |
| Manifest claims small, file large | Manifest/file size mismatch | Rejected before stream consumption |
| Manifest claims large, file small | Manifest/file size mismatch | Rejected |
| Truncated gzip | Valid gzip truncated at multiple offsets | Structured invalid result; no candidate publication |
| Corrupt gzip/CRC | Flip header, body and trailer bytes | Rejected; no candidate publication |
| Compressed digest mismatch | Valid gzip but wrong manifest digest | Rejected |
| Plaintext exactly at limit | Valid gzip expands to exactly `P_limit` | Accepted if state validation passes |
| Plaintext one byte over | Valid gzip expands to `P_limit + 1` | Stream aborted before excess is spooled/parsed |
| Path replacement after open | Pause after open/fstat, atomically replace pathname, resume | Reader consumes original opened file object; replacement is never restored |
| In-place modification | Mutate/truncate same opened file during read | Digest/size/stability failure; no restore |
| Symlink/non-regular | Symlink, directory, FIFO/device where supported | Rejected without blocking or following unsafe target |
| Concurrent restore | Start more operations than `N_restore` | Admission control bounds active restores |
| Temp disk exhaustion | Fail spool write | Structured I/O failure; spool cleanup; no candidate publication |
| Cancellation/timeout | Abort during read, inflate and spool | Descriptor closed; temp removed; no candidate publication |
| Same reader everywhere | Exercise verification, recovery, displaced-checkpoint inspection | All consumers invoke the shared reader and enforce identical limits |
| Open-count invariant | Instrument archive open adapter | Exactly one archive open per verification/restore attempt |

Also measure peak RSS, CPU time, wall time and temp disk high-water for small/median/p95/largest legitimate fixtures and adversarial high-compression-ratio fixtures. Run each test on the supported operating systems/filesystems; a mocked adapter alone cannot prove real descriptor or power-loss behavior.

## 6. Acceptance gates and unresolved dependencies

- [ ] Owner/operator supplies a read-only aggregate manifest measurement from the actual backup host.
- [ ] Anomaly counts are resolved or explicitly excluded with reasons.
- [ ] Host memory limit, baseline RSS, emergency reserve, temp disk quota, CPU budget and restore concurrency are documented.
- [ ] Compressed and plaintext limits are derived independently and approved; no guessed constants.
- [ ] One-open descriptor implementation and all archive consumers are covered by the same adapter.
- [ ] Fault-injection suite passes, including path replacement, in-place mutation, sparse oversized file and corrupt/truncated gzip.
- [ ] Peak RSS/CPU/disk tests pass on supported runtime platforms.
- [ ] Full repository tests, both TypeScript checks and production build pass on the exact implementation commit.
- [ ] Independent review confirms no production backup, state, database, root, descendant or retention mutation during testing.
- [ ] Owner explicitly approves production implementation, separately from this design.

**Current disposition:** measurement procedure and implementation/test design are documented; production size limits remain intentionally unset; no production code or backup data has been changed. No new cycle number or RE issue ID is assigned by this supplemental document.


## 10. Source-confirmed archive consumer inventory

Read-only source inspected: `server/backupManager.ts` at main baseline
`b26e12c1ec15377759ac540bac60be9c15c77473`, blob
`9d104e748da7a49322f725c874537427a22600b8` (1,786 lines).

| Consumer | Source location | Current behavior | Required design treatment |
|---|---:|---|---|
| `verifyBackupRestorability` | 370–490; archive read 455; decompression 475 | Reads full archive with `readFileSync`, hashes the Buffer, then `gunzipSync` without an output ceiling | Replace with one bounded descriptor-backed verification pipeline; enforce compressed and plaintext limits before accepting the candidate |
| `readVerifiedBackupState` | 648–657 | Calls the verifier, then reopens manifest and archive and decompresses again | Must consume the same verified byte stream/result; do not reopen the pathname after verification |
| `archiveDisplacedCheckpointRecords` | 1709–1753 | Creates compressed Buffer, writes it, hashes by path, then reopens and fully decompresses for read-back verification | Separate archive format and contract; use bounded descriptor-backed read-back verification, but do not assume backup-manifest schema |

### Confirmed race and resource implications

- The restore function's second manifest/archive read is a distinct pathname resolution after verification. A replacement between those operations can cause restored bytes to differ from verified bytes.
- Both backup verification and displaced-checkpoint read-back currently materialize the compressed archive as a Buffer. The former also materializes the complete decompressed payload without a visible output ceiling at this baseline.
- The displaced-checkpoint writer already holds the serialized and compressed payload in memory before writing. Its read-back check adds another full archive read and decompressed copy; the appropriate write-path budget must account for both the payload construction peak and the read-back peak.
- `recoverStateFromBackups` invokes `readVerifiedBackupState` (call at approximately line 696), so fixing only the verifier is insufficient: the second read in the restore function must be removed.
- Other `readFileSync` uses in this module include audit archive index/chunk JSON and last-good state. They are not gzip backup archive consumers and should be audited under their own size/schema contracts rather than silently folded into this change.

### Required independent acceptance tests for these consumers

1. Backup verification opens the archive once; restore consumes the exact verified bytes without another pathname open.
2. Replacing the archive pathname after descriptor open does not change the bytes processed; the reader operates on the original opened object.
3. Oversized compressed input is rejected before payload allocation/read; truncated gzip, CRC corruption, compressed digest mismatch, and plaintext overflow all fail closed.
4. Displaced-checkpoint read-back rejects truncated/corrupt/oversized data and never reports `ok` until digest, decompression, JSON structure, and record-count checks all pass.
5. Tests prove no candidate state or displaced-record success result is published on any failure.
6. Test-only instrumentation asserts the expected open count and records peak buffered bytes; do not infer these properties from a passing happy-path test.

This inventory is source evidence only. No production code or archive files were changed, and no numeric production limit is selected here.


## 11. Adjacent audit-archive JSON path — separate boundedness review

The same source file contains a second archive family, `recursive-earth-audit-archive-v1`, which is **plain JSON chunks, not gzip backup archives**. It must remain a separate remediation scope and must not be processed using gzip-specific limits.

Source locations in the same main-baseline blob:

| Function | Source location | Observed behavior | Risk / required treatment |
|---|---:|---|---|
| `readAuditArchiveIndex` | 1460–1485 | Reads and parses the complete `audit-index.json` without a byte ceiling; validates format and that `chunks` is an array | Bound index bytes and chunk count before parsing/iteration; validate each metadata field and aggregate lengths |
| `archiveOverflowAuditEntries` | 1510–1585 | Reads up to 25 recent JSON chunks for deduplication; writes a chunk, hashes it by pathname, then reopens and parses it for read-back | Bound each chunk and cumulative dedup scan; use one opened descriptor for hash and parse/read-back; verify entry schema/count |
| `readArchivedAuditEntries` | 1650–1700 | Hashes each chunk by pathname, then separately reads the pathname and parses the complete JSON payload; caller's `limit` caps returned entries, not bytes read or entries parsed | Eliminate hash/read pathname race; enforce chunk byte and parse-work budgets before JSON parse; validate metadata, digest, and payload together |

### Separate acceptance criteria

1. Reject an oversized index before reading/parsing its full contents; reject excessive chunk counts and invalid metadata.
2. Bound each JSON chunk and the total bytes/records inspected by deduplication and read APIs.
3. Hash and parse the same opened file object; replacing the path after open must not substitute different bytes.
4. Enforce the caller's requested entry limit without parsing an unbounded remainder of a chunk; if the JSON format requires whole-document parsing, the chunk byte ceiling must bound that work.
5. Malformed JSON, digest mismatch, duplicate/missing metadata, invalid entry shapes, and truncated files produce explicit errors and no partial-success claim.
6. Keep this scope independent of compressed backup limits and displaced-checkpoint archive verification.

These are source-confirmed adjacent risks, not new numbered RE IDs or accepted-cycle entries. Their priority and remediation should be tracked in the existing archive/persistence review until the canonical issue ledger is reconciled.


## 12. Audit archival ordering and failure semantics — source-confirmed

Read-only caller audit at main baseline `b26e12c1ec15377759ac540bac60be9c15c77473`:

- `server/store.ts` `enforceAuditRetentionWithArchival` (around lines 1850–1880) partitions `audit_logs` into the first 500 entries and overflow. It calls `archiveOverflowAuditEntries`; it assigns the retained 500-entry array only when the archive function returns `ok: true`. On a reported archive failure it leaves the full active array intact and reports `archivedOk: false`.
- `pushAuditNoPersist` calls the retention helper but ignores its returned status. On archive failure this does not itself truncate the audit array, which is loss-preserving, but callers receive no indication that archival failed and the active audit array may continue growing beyond 500.
- `recordAudit` (around lines 4831–4842) pushes the new entry, invokes retention, calls `persistToDisk()`, then starts `syncAuditLogToSupabase(full)` without checking the retention result or persistence result. Persistence failure and external ordering are covered by the separate persistence remediation contract; they must be fixed as part of the same caller gate, not treated as solved by archive verification.
- `archiveOverflowAuditEntries` writes a uniquely named chunk, hashes it, reopens and parses it for count verification, then writes and hashes the updated index. It returns success only after those steps. The caller then truncates overflow from the candidate active state and subsequently persists the state.
- `atomicWriteFile` fsyncs the temporary file before rename and attempts a directory fsync, but the directory fsync is explicitly best-effort and swallowed when unsupported. Thus source inspection does not establish a portable guarantee that the rename's directory entry survives sudden power loss on every supported filesystem.

### Failure classification

| Failure point | Observed consequence | Resolution |
|---|---|---|
| Chunk write/read-back/hash/parse fails | Archive function returns failure; caller retains overflow in active audit state | Preserve fail-closed behavior; add injected tests and surface failure to caller |
| Index write/hash fails after chunk succeeds | Caller retains active overflow; a complete but unindexed chunk may remain orphaned | Add orphan detection/reconciliation; never prune orphan files automatically |
| Index succeeds but active-state persistence fails | Archive index contains the entries while prior active state may still contain them; duplicates can exist across archive and active state | Make state + archival transition recoverable/idempotent with a stable batch ID and durable transition journal; do not claim one atomic transaction across two independent files |
| Process/power loss around rename and directory flush | File contents were fsynced, but directory-entry durability is host/filesystem dependent | Test supported filesystems; document actual durability contract; require platform-specific directory flush or explicit weaker guarantee |
| Archive failure is ignored by `pushAuditNoPersist` or `recordAudit` | Active log can grow beyond retention target without a clear failure result to higher-level caller | Return structured retention result; block success where policy requires archival; preserve full log while blocked |
| Persistence failure after `recordAudit` | Audit may be in memory or archive while API/remote sync behavior can still proceed | Apply persistence contract: verified local commit before success or outbound sync |

### Critical distinction

The inspected code does **not** show an unconditional truncation of active audit entries when `archiveOverflowAuditEntries` returns failure: the primary retention helper keeps the full array. The concrete risk is instead split archival/state commits, orphaned or duplicated archive records, ignored archival status, and unbounded active-log growth during repeated archive failures. Do not describe this as proven audit-entry loss without additional evidence.

### Required fault-injection acceptance tests

1. Fail chunk temp write, file fsync, rename, read-back open, hash, JSON parse, count validation, index temp write, index fsync, index rename, and index hash independently.
2. At every failure point, assert every overflow entry remains present in active state or is discoverable in a valid indexed archive; no entry may disappear.
3. Simulate archive-index success followed by active-state persistence failure and process restart; assert no loss and deterministic duplicate reconciliation by entry ID.
4. Simulate orphan chunk creation before index publication; assert it is detected and preserved, not silently treated as indexed or automatically deleted.
5. Simulate more than 25 subsequent chunks after a failed state commit; verify deduplication/reconciliation does not rely solely on the most recent 25 chunks.
6. Force archive failure repeatedly; assert active log remains lossless, retention failure is surfaced, and storage growth is observable and bounded by an explicit operational policy (without deleting audit history).
7. Assert external audit sync and success responses occur only after the required local state/archive transition is durably committed.
8. Run crash/power-loss tests on each supported filesystem/OS; distinguish file-content fsync from directory-entry durability.

### Resolution status

- Safe immediate production fix: not authorized under the existing no-production-change boundary.
- Actionable alternative: implement a recoverable archival transition using stable batch/entry IDs, explicit chunk and index commit receipts, orphan reconciliation, idempotent replay, and a structured retention result; integrate with the existing verified-persistence gate.
- Approval/dependency: Owner approval for production changes; real deployment filesystem/OS matrix and failure-injection environment required.
- Acceptance: all tests above pass, zero lost audit IDs across every injected failure/restart, deterministic duplicate reconciliation, explicit archive-failure status, and no external sync before verified local commit.


## 13. Audit archive read-path integrity and partial-result semantics — source-confirmed

Read-only inspection at main baseline `b26e12c1ec15377759ac540bac60be9c15c77473`:

- `readAuditArchiveIndex` reads the complete index without a byte ceiling. Its structural checks establish only the expected format string and that `chunks` is an array. It does not validate each chunk metadata object, unique chunk IDs/filenames, safe integer entry counts, digest syntax, timestamps, aggregate totals, or a maximum chunk count.
- `readArchivedAuditEntries` iterates newest-first. It checks that the filename is a basename, checks existence, hashes the chunk by pathname, then separately reopens the same pathname and parses the complete JSON document. The hash and parsed bytes are therefore not guaranteed to be the same file contents. The requested result limit bounds returned entries, not bytes read or JSON parsing.
- After parsing, the reader accepts `payload.entries` when it is an array, but does not establish that the payload chunk ID matches index metadata, that payload count matches metadata and actual entries, or that every entry has a valid audit-entry shape and unique ID.
- Missing files and digest mismatches are appended to an `errors` array and iteration continues. Other parse/index errors are caught and appended. Already collected entries are returned alongside errors.
- `RecursiveEarthStore.listArchivedAuditLogs` checks the supplied Owner role, then always returns `ok: true` for the reader result, even when `readRes.errors` is non-empty.
- `GET /api/owner/audit-archive` returns HTTP 403 only when `out.ok` is false. Since archive-read errors do not make `out.ok` false, the route responds with HTTP 200 and a success-shaped response containing a possibly incomplete `entries` array and an `errors` array.

### Failure and integrity classification

| Condition | Current observable behavior | Required behavior |
|---|---|---|
| Missing indexed chunk | Error appended; remaining chunks may still be returned; store says `ok: true` | Explicit partial/incomplete status; never label the archive read complete |
| Digest mismatch | Error appended and chunk skipped; partial entries may be returned with `ok: true` | Fail the affected archive read or return an explicit, typed partial result with integrity failure |
| Malformed JSON in a chunk | Exception caught by outer reader; accumulated entries may remain in result with error; store says `ok: true` | Explicit parse-failure status; no ambiguous success |
| Malformed index JSON/structure | Reader catches error and returns an error; store still says `ok: true` | Explicit index-invalid status; do not present empty/partial data as a complete archive |
| Invalid metadata or payload shape | Most fields/shapes are not fully checked; malformed records may enter returned entries | Strict schema, cross-field, ID and count validation before entries are exposed |
| File replacement between hash and parse | Hash may describe one file while parsed bytes come from a later pathname resolution | Open once; hash and parse the same descriptor-backed bytes |
| Oversized index/chunk | Full file read and parse occur before any byte/record budget | Enforce index, per-chunk, cumulative byte and parse-work limits before allocation/parse |

### Sequenced remediation

1. **Define explicit read outcomes.** Replace the boolean-only success contract with a discriminated result such as `complete`, `partial_integrity_failure`, `invalid_index`, `invalid_chunk`, `resource_limit`, and `io_error`. Preserve per-chunk diagnostics and never map a non-empty error list to unqualified success.
2. **Validate index before traversal.** Bound index bytes and chunk count; validate exact metadata schema, safe integer counts, digest format, timestamps, unique chunk IDs and filenames, basename/path containment, and consistency between aggregate total and chunk metadata. Reject the index as a whole when its integrity cannot be established.
3. **Use one-open chunk verification.** Open each chunk once with no-follow/regular-file checks where supported; enforce descriptor size limits; hash and parse the same bytes/descriptor. Document platform-specific guarantees and mutation detection.
4. **Validate payload against metadata.** Require expected format/version, matching chunk ID, matching declared and actual entry count, valid audit-entry schema, and explicit duplicate-ID handling. Do not expose malformed entries.
5. **Bound total work.** Apply index-size, chunk-count, per-chunk byte, cumulative byte, record-count and parsing limits. A caller's `limit` controls returned entries only; it must not be mistaken for a file-read or parse-work bound.
6. **Propagate truthful status through store and HTTP.** Owner authorization remains separate. Return a typed integrity/partial result and an appropriate non-success HTTP status (for example 503 for unavailable storage or 409/422 for integrity-invalid data, selected consistently by API contract). Do not return HTTP 200 with `ok: true` when the archive is incomplete or invalid. If partial results are deliberately supported, label them explicitly and include per-chunk completeness metadata.
7. **Preserve evidence and recovery options.** Never auto-delete missing, corrupt, orphaned or unindexed archive files. Provide a read-only reconciliation report mapping index metadata, actual files, digests and entry IDs before any Owner-approved repair.

### Independent acceptance tests

1. Index: oversized bytes, excessive chunk count, malformed JSON, wrong format, invalid metadata types, unsafe filenames, duplicate chunk IDs/filenames, invalid digest, negative/fractional counts, and aggregate-count mismatch are rejected with typed outcomes.
2. Chunk: missing, truncated, malformed JSON, wrong chunk ID, wrong entry count, invalid entry schema, duplicate entry IDs, and digest mismatch never produce a complete-success result.
3. Race: atomically replace a chunk pathname after open; prove hash and parse use the same opened object and replacement bytes are never accepted.
4. Resource bounds: oversized sparse chunk and many individually valid chunks are rejected before unbounded read/parse work; measured bytes and records remain within configured limits.
5. Partial-result semantics: corrupt one chunk among valid chunks; assert the API does not return unqualified HTTP 200/`ok: true`. If an explicit partial mode is adopted, assert completeness is false and the exact skipped chunk/error is surfaced.
6. Regression: a fully valid multi-chunk archive returns the expected newest-first entries, respects the output limit, and reports complete integrity status.
7. Authorization: non-Owner remains denied independently of archive-integrity status; Owner receives precise integrity diagnostics without privileged repair side effects.

### Resolution status

- **Root cause:** reader validation and resource bounds are incomplete; hash and parse are separate pathname reads; store/API erase the distinction between complete and partial reads by always returning `ok: true` after Owner authorization.
- **Safe immediate fix:** not authorized under the current no-production-change boundary.
- **Actionable alternative:** implement the sequenced read contract above behind isolated file adapters; test only synthetic archive directories.
- **Dependencies/approval:** Owner approval for production code changes; agree API status semantics and operational size/record limits; test supported filesystems.
- **Security/data implications:** an Owner may receive incomplete or unverified audit history while the response looks successful; unbounded JSON input can consume memory/CPU; a pathname race weakens the meaning of the digest check. This is an integrity/availability issue, not proof that audit records have been deleted.
- **Acceptance:** all seven test groups pass on the exact implementation commit; zero malformed entries exposed; no unqualified success on incomplete archives; bounded measured read/parse work; no archive files modified or pruned during tests.
- **Status:** source-confirmed supplemental finding documented; no production code, database, backup, canonical root, descendant, credential, permission or deployment changes. No new RE ID or accepted cycle number assigned pending canonical ledger reconciliation.


## 14. Startup recovery, migration backup gates and recovery evidence — source-confirmed

Read-only inspection at main baseline `b26e12c1ec15377759ac540bac60be9c15c77473`:

### 14.1 Startup migration does not enforce its pre-migration backup gate

In `server/store.ts` `loadFromDisk` (approximately lines 1941–2460):

- A valid primary state is parsed and migrated in memory. If any backfill changes are needed, startup attempts `createBackupBundle` with trigger `pre_startup_migration` before writing the migrated state.
- The backup attempt is inside a `try/catch`. On failure, the catch appends a `BACKUP_CREATE_FAILED` audit event to the candidate state, but execution continues.
- The loader then calls `persistToDisk(parsed)` regardless of whether the required pre-migration backup succeeded.
- `persistToDisk` returns `void` and records write failure in mutable `lastPersistError`; the loader does not inspect a commit result before returning the migrated state.

**Impact:** the code does not enforce “backup first, migration second.” A failed pre-migration backup does not prevent startup from writing the migrated state. This is a confirmed backup-gate bypass, not proof that a particular user's migration has already lost data.

### 14.2 Recovery returns candidate state even if restoring it to primary storage fails

For a corrupt existing primary:

- The loader attempts to quarantine the corrupt primary, then calls `recoverStateFromBackups`.
- If a candidate is returned, it adds recovery audit entries and a recovery event, calls `persistToDisk(recState)`, and returns `recState` without checking whether primary and last-good writes succeeded.
- If no candidate is found, the loader does set `persistenceBlockedOnCorruption` and returns an emergency in-memory seed without overwriting the unrecovered corrupt state.

For a missing primary:

- The loader attempts last-good/backup recovery.
- If a candidate is returned, it calls `persistToDisk(recState)` and returns it without checking the persistence outcome.
- If no candidate is returned, it creates an initial state, calls `persistToDisk(fresh)`, and returns it without checking the persistence outcome. Unlike the corrupt-primary/no-recovery branch, this path does not set `persistenceBlockedOnCorruption`.

**Impact:** startup can expose recovered or newly seeded in-memory state while durable primary/last-good restoration failed. The missing-primary branch also needs an explicit distinction between intentional first initialization and unexpected disappearance of previously existing state; source inspection alone does not establish which situation occurred in any deployment.

### 14.3 Recovery candidate discovery loses diagnostic evidence

In `server/backupManager.ts`:

- `listBackupManifests` reads each `.manifest.json`, accepts a minimal pair of string fields (`id` and `archive_filename`), silently skips malformed/unreadable sidecars, and sorts remaining entries by `created_at` descending.
- `recoverStateFromBackups` tries `.last-good` first, then listed backup manifests. It catches each archive candidate failure and silently continues to an older candidate.
- The function returns only the selected recovered state/source/backup ID/verification report, or `null`. It does not return a complete candidate ledger explaining which manifests were skipped, which archives failed and why, or whether candidate discovery was complete.
- `verifyBackupRestorability` attempts to write `last_verified_at` and `last_verification` back into the backup manifest after verification. That means a recovery verification call is not strictly read-only with respect to backup metadata, even though the state archive itself is being inspected. This metadata write is best-effort and does not fail the verification report if it cannot persist.
- The previously documented verification/restore double-open and unbounded archive-read behavior also applies when `recoverStateFromBackups` calls `readVerifiedBackupState`.

**Impact:** recovery can succeed using an older valid candidate without preserving a structured explanation of newer rejected candidates. Verification can also update manifest metadata during recovery, so the recovery path needs an explicit read-only verification mode or a separately authorized metadata-write stage.

### 14.4 Required resolution sequence

1. **Hard gate startup migration:** build a detached migration candidate; create and verify the pre-migration backup; if backup creation or verification fails, do not persist the migration or publish it as the writable canonical state. Return a structured recovery-required startup outcome.
2. **Make startup commit observable:** replace void persistence with a structured result identifying primary commit, last-good commit, verification receipt and failure. Only publish migrated/recovered/seeded state as writable after required durable commit succeeds.
3. **Separate recovery selection from recovery commit:** candidate discovery and verification must be read-only. A selected candidate remains provisional until restored to primary and last-good with verified commit receipts. If commit fails, enter explicit recovery-required/read-only mode and preserve the candidate for retry.
4. **Distinguish first run from missing-state incident:** use a durable, independently protected initialization marker or equivalent trusted deployment signal. If the primary disappears after prior initialization and no verified recovery candidate exists, do not silently treat it as a new installation.
5. **Return a recovery candidate ledger:** record each candidate's source, identity, discovery order, verification result, rejection reason and selected outcome. Do not silently discard malformed manifest or archive diagnostics. Keep sensitive content out of ordinary logs.
6. **Make verification non-mutating by default:** do not update backup manifests during read-only recovery verification. If verification metadata is desired, commit it only after recovery selection through an explicit, separately checked operation, without changing archive bytes.
7. **Unify startup state machine:** define explicit outcomes such as `healthy_existing_state`, `migration_backup_blocked`, `migration_commit_failed`, `recovered_and_committed`, `recovered_but_not_committed`, `recovery_unavailable`, and `first_install_initialized`. Gate ordinary writes and remote synchronization according to the outcome.
8. **Fault-inject every boundary:** pre-migration backup create/verify failure; primary write failure; last-good write failure; corrupt-primary quarantine failure; last-good read/parse/validation failure; newest manifest malformed; newest archive invalid; older candidate success; recovery primary/last-good commit failure; missing-primary first-run versus prior-install marker; verification metadata write disabled; process restart after each boundary.

### 14.5 Acceptance criteria and disposition

- A failed pre-migration backup produces zero writes to canonical primary/last-good and no writable migrated state.
- A recovered candidate is not reported as restored-and-healthy until primary and last-good commit receipts are verified.
- Every rejected recovery candidate has a structured reason; older-candidate fallback is visible and deterministic.
- Read-only recovery verification causes zero writes to backup manifests or archive bytes.
- Unexpected missing-primary state cannot silently become an ordinary fresh installation.
- Restart tests prove each state-machine outcome and preserve all original/quarantined evidence.
- Tests run against isolated synthetic temporary directories and injected adapters only; never use live state or backup paths.
- Full implementation tests, typechecks and build pass on the exact commit; independent review confirms protected records and backups remain untouched.

**Root cause:** startup migration catches required backup failure and continues; recovery callers do not check persistence success; candidate discovery suppresses rejection diagnostics; verification writes manifest metadata during recovery.

**Safe immediate production fix:** not authorized under the existing no-production-change boundary.

**Actionable alternative:** implement the sequenced startup/recovery state machine using isolated test adapters and structured commit/candidate receipts, then request separate Owner approval for production integration.

**Dependencies:** Owner approval for production code changes; test-only filesystem/backup adapters; explicit first-install signal; supported filesystem durability matrix; integration with the existing persistence and archive remediation contracts.

**Security/data implications:** a failed safety backup can precede migration writes; recovered state may be served from memory without durable restoration; silent fallback obscures why a newer backup was rejected; verification can alter backup manifest metadata. This inspection does not establish that live production data has been lost.

**Status:** source-confirmed supplemental finding documented; no production code, database, live state, backup files, canonical roots, descendants, credentials, permissions or deployment changed. No new RE ID or accepted cycle number assigned pending canonical ledger reconciliation.


## 15. Audit archive lifecycle is outside startup and state-backup recovery — source-confirmed

Read-only cross-reference at main baseline `b26e12c1ec15377759ac540bac60be9c15c77473`:

- The store constructor assigns `auditArchiveDir = path.join(backupRoot, 'audit-archive')`, separately from `localBackupDir = path.join(backupRoot, 'local')`.
- The constructor's startup path calls `loadFromDisk()`, initializes descendant seals and cleans abandoned import staging directories. It does not call `readAuditArchiveSummary`, `readArchivedAuditEntries`, or an audit archive reconciliation/verification routine.
- The audit archive index and chunks are accessed by retention/append operations and Owner-facing status/list methods. Source search found no startup audit archive integrity scan.
- `createBackupBundle` serializes only its supplied `state` object into one compressed state archive. Store backup call sites pass `this.state`; they do not pass the separate `auditArchiveDir` or its index/chunk files.
- `recoverStateFromBackups` receives only `lastGoodFile`, `backupDir` and a state validator. It restores the state object from last-good or compressed state backups; it does not enumerate, verify or restore audit archive chunks.
- Therefore, the separate audit archive is neither reconciled during startup nor included in the existing state backup/recovery bundle. Its continued availability depends on the separate audit-archive directory surviving independently. This is a coverage gap, not evidence that any live archive has disappeared.
- The Owner status method reads the index summary, but a status read is not a full chunk verification. The Owner list method attempts chunk reads and, as documented in section 13, can still return `ok: true` with errors.

### Required lifecycle design

1. Define the audit archive as a separately inventoried durable data domain, with explicit ownership, path, format version, retention policy, backup policy and restore policy.
2. Add a non-mutating startup integrity inventory that validates index metadata and verifies referenced chunks within strict byte/record/time budgets. It must report missing, corrupt, orphaned and unindexed files without modifying or deleting them.
3. Keep startup available in a clearly marked audit-archive-degraded mode when audit archive integrity is uncertain; do not silently treat the archive as empty or complete. Preserve ordinary application availability only where policy permits and make the degraded state visible to Owner controls.
4. Include audit archive index and chunk files in a separately versioned backup manifest or a coordinated multi-object backup generation. Record exact file identities, lengths and hashes. Do not imply that a state-only backup protects the audit archive.
5. Restore the state and audit archive as a coordinated recovery set with a durable generation/commit marker. Verify all components before publishing a restored generation; preserve the prior generation and all rejected files.
6. If state and audit archive cannot be atomically committed as one filesystem transaction, use a recoverable journal and explicit states (prepared, components verified, committed, recovery required), with idempotent restart reconciliation.
7. Make archive backup/restore independent of ordinary state retention pruning. Never automatically delete orphaned or unindexed audit chunks as “cleanup”; preserve them for Owner review and reconciliation.
8. Add test-only crash/restart tests for: archive index missing; one referenced chunk missing; corrupt chunk; orphan chunk; index/chunk generation mismatch; state backup present but audit archive absent; audit archive backup present but state candidate rejected; crash between component writes; and successful coordinated recovery.

### Acceptance criteria and disposition

- Startup detects and reports audit archive health without mutating index/chunk files.
- A normal state backup cannot be represented as a complete audit-history backup unless the matching audit archive generation is included and verified.
- Recovery never publishes a mixed state/archive generation as complete.
- Missing, corrupt, orphaned and unindexed files remain preserved until an explicit, separately authorized repair.
- Recovery reports exact component and generation outcomes; no silent empty-archive fallback.
- Tests use synthetic temporary directories and injected filesystem adapters only; no live backup or audit archive is used.
- Exact implementation commit passes archive, persistence, restart, TypeScript and build checks; independent review verifies zero unintended file deletion or protected-state mutation.

**Root cause:** audit archive storage is a separate directory outside the state object passed to `createBackupBundle`; startup and `recoverStateFromBackups` do not scan or coordinate this data domain.

**Safe immediate production fix:** not authorized under the existing no-production-change boundary.

**Actionable alternative:** implement a separately versioned audit archive backup/recovery component and coordinate it with the persistence recovery journal; begin with synthetic lifecycle/failure tests.

**Dependencies:** Owner approval for production integration; actual backup-host storage inventory; retention and restore policy; supported filesystem durability contract; test adapters and operational resource limits.

**Security/data implications:** audit history outside active `state.audit_logs` is not covered by the existing state backup bundle. A successful state restore alone cannot prove complete audit-history restoration. This is a backup-coverage and recoverability gap, not proof of historical audit loss.

**Status:** source-confirmed supplemental finding documented; no production code, database, live state, backup files, audit archive files, canonical roots, descendants, credentials, permissions or deployment changed. No new RE ID or accepted cycle number assigned pending canonical ledger reconciliation.
