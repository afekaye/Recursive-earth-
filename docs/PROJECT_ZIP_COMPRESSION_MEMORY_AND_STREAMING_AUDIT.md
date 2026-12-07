# Project ZIP Compression, Memory Amplification and Response Streaming Audit

**Cycle:** 157  
**Scope:** synchronous per-file compression, whole-archive buffering, concurrent Owner archive requests and HTTP response delivery.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only source inspection. No archive was generated and no large/incompressible test file was created.

## Finding RE-244 — synchronous compression and whole-buffer response create avoidable memory amplification and event-loop blocking

### Evidence

- server/projectArchive.ts blob f50a2bcab1b9209ab1675ce4a0ce711e556b9266:
  - Lines 20–21 cap preflight raw bytes at 128 MiB and file count at 10,000.
  - Lines 158–169 read each file wholly into a Buffer and call zlib.deflateRawSync() synchronously.
  - Lines 171–205 retain each chosen payload in localChunks and each central header in centralChunks.
  - Lines 223–225 call Buffer.concat() to allocate a second full archive buffer while the original localChunks payload buffers are still referenced.
  - The function returns the complete ZIP Buffer in memory.
- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b, lines 1848–1864, calls buildRecursiveEarthProjectZip(), sets Content-Length from the complete buffer and sends archive.buffer via res.send(). It does not stream from a bounded file/stream.
- The Owner endpoint has authorization and an IP cooldown, but no per-process single-flight/semaphore around CPU/memory-intensive ZIP generation was found in the inspected route.
- With the current intended 128 MiB cap, the final concat can retain roughly one archive's worth of payload buffers plus a second full ZIP buffer, in addition to the current raw/deflated file buffers and central directory. Multiple simultaneous Owner requests multiply this memory pressure.
- deflateRawSync() blocks the Node event loop during each file's compression. No archive generation was performed to measure duration or peak memory.

### Root cause

The ZIP writer is a synchronous in-memory builder. It retains all entry payloads and then concatenates them into a second complete buffer. Compression runs synchronously on the event loop. The raw-byte ceiling does not account for duplicate output buffers, compression working memory, central-directory buffers or concurrent requests.

### Impact

At the maximum configured size, peak memory can materially exceed 128 MiB; concurrent requests can multiply the allocation. Synchronous compression blocks unrelated requests, including authentication, sync and recovery routes. Under memory pressure the Node process may become unresponsive or be terminated. This is a performance/availability weakness; no actual OOM or latency event was observed.

### Preferred remediation

1. Replace the whole-buffer builder with a streaming ZIP writer using asynchronous compression and backpressure.
2. Prefer generating into a restricted temporary archive file on a dedicated staging volume, with restrictive permissions and no inclusion in the project scan. Stream the verified file to the Owner response only after final manifest/hash/EOCD validation.
3. Use a bounded producer/consumer pipeline: one file or a small bounded number in flight; never retain all raw and compressed entry payloads.
4. Add a per-process single-flight or small semaphore for Owner archive generation, with bounded queue and clear 429/503 response when capacity is exhausted.
5. Enforce actual byte limits while streaming (RE-243), file-count limits, per-file limits, compression output limits and total ZIP size.
6. Keep CPU-intensive compression off the main event loop using asynchronous zlib streams or a bounded worker pool; do not spawn unbounded workers.
7. Preserve the no-follow opened-handle, runtime-state exclusion and safe entry-name policies (RE-240–242).
8. Compute SHA-256 incrementally while writing; finalize central directory and EOCD; fsync the temporary archive and directory; independently validate the completed archive before sending.
9. On client disconnect or generation failure, stop the pipeline and preserve diagnostics; remove only the newly created temporary archive after response completion under an approved cleanup policy. Do not alter source files or existing backups.

### Alternative

If a streaming writer is not immediately approved, keep the existing format but reduce the maximum raw size, enforce a single in-flight archive generation, and use a worker thread for synchronous compression. This is temporary containment and still incurs whole-buffer duplication.

## Verification

- Measure peak RSS, heap/external Buffer memory, event-loop delay and generation duration for 0-byte, highly compressible, incompressible and mixed-content fixtures.
- Run two concurrent archive requests and confirm the semaphore bounds concurrency and the server remains responsive to health/auth requests.
- Simulate slow clients, aborted downloads, disk-full staging, zlib errors and worker termination.
- Assert output SHA-256, CRC, local/central headers, EOCD, file count and raw/zip byte totals match the manifest.
- Verify actual bytes never exceed per-file/total limits and no source file changes.
- Confirm temporary archives are outside the scanned project root, owner-only, not included in future archives and cleaned only after successful/aborted response under policy.
- Run RE-240/241/242/243 test matrix before any live archive generation.

## Cross-reference

- RE-240/241/242 cover archive inclusion, source-tree TOCTOU and entry-name safety.
- RE-243 covers actual-byte budget bypass.
- RE-244 covers CPU/memory amplification and whole-buffer response; these are distinct.

## Approval and status

**Owner approval required:** ZIP writer/library choice, staging volume, worker/concurrency limits, response semantics and temporary-file cleanup policy.

**Status:** synchronous compression and whole-buffer behavior confirmed by source inspection; no benchmark/OOM observed; remediation and alternative designed; no code changes; no archive generated; no runtime performance tests; not independently verified.

**Exact next action:** Owner review of bounded streaming/staging architecture and resource budgets. After approval, benchmark only disposable fixtures and verify archive integrity before enabling any live Owner export.
