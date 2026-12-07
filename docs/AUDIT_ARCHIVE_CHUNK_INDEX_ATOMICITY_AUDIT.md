# Audit Archive Chunk/Index Atomicity and Retry Audit

**Cycle:** 147  
**Scope:** filesystem commit behavior when audit archive chunk creation succeeds but audit-index.json update fails.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only control-flow inspection of archiveOverflowAuditEntries(), readAuditArchiveIndex() and readArchivedAuditEntries(). No archive file was created, changed, retried or deleted.

## Finding RE-234 — failed archive-index commit can leave unindexed chunks that retries do not reconcile

### Evidence

- server/backupManager.ts blob 9d104e748da7a49322f725c874537427a22600b8, lines 1495–1623:
  1. archiveOverflowAuditEntries() creates the audit archive directory and reads audit-index.json.
  2. It deduplicates only against chunk files referenced by the existing index's most recent 25 chunk metadata records (lines 1520–1536).
  3. It writes a new chunk file via atomicWriteFile() and verifies its SHA-256/read-back (lines 1553–1582).
  4. It then writes audit-index.json separately via atomicWriteFile() and verifies its hash (lines 1594–1605).
  5. If the index write or verification throws, the catch returns ok:false (lines 1614–1622), but it does not reconcile or quarantine the already-written chunk.
- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3, lines 1856–1880: when archiveOverflowAuditEntries() returns failure, the active audit_logs list is retained and lastAuditArchiveError is set. This is a positive no-silent-loss control.
- On a later retry, archiveOverflowAuditEntries() reads only indexed chunk metadata and the last 25 indexed chunks for deduplication. An unindexed chunk from the failed prior attempt is not discovered by this pass, so the same entries can be written to a second chunk. The orphan remains unindexed and invisible to readArchivedAuditEntries(), which iterates index entries only (backupManager.ts lines 1668–1707).
- No archive write-ahead manifest, pending-chunk reconciliation routine or orphan-chunk scanner was found in the inspected path.

### Root cause

Chunk and index are two independent filesystem commits with no durable transaction journal. The chunk is written before the index, but the failure path only returns an error; it does not record a pending commit or reconcile the orphan on retry. Deduplication relies on the index and cannot discover a chunk that was committed but never indexed.

### Impact

- Failed archive attempts can leave unindexed audit chunk files that Owner archive readers do not show.
- Retrying can create duplicate unindexed/indexed chunk files containing the same event IDs.
- This increases storage consumption and makes forensic inventory incomplete unless operators manually scan the archive directory.
- The active audit_logs list is retained on the failure path, so this inspection does not establish audit-event data loss. The primary issue is archive/index consistency, duplicate storage and incomplete discoverability.

### Preferred remediation

1. Introduce an explicit archive commit manifest or write-ahead record for each chunk with chunk ID, expected hash, entry IDs/count and state (prepared/committed).
2. Fsync the chunk and its parent directory, verify bytes, then fsync a prepared manifest before updating the index.
3. Update the index idempotently: if the chunk ID/hash is already present, do not add it again; otherwise add exactly one reference.
4. Verify and fsync the index and parent directory, then mark the manifest committed.
5. On startup/retry, scan pending manifests and unindexed chunk files in the restricted audit archive directory. Verify each candidate's structure/hash and reconcile valid chunks into the index exactly once.
6. If a chunk is invalid, preserve it in place and record an archive-integrity error; do not delete or overwrite it.
7. If source active audit entries remain, keep them until the chunk is indexed and independently read back. Only then may the retention function remove the overflow from active state.
8. Serialize archive writers with a verified OS-handle lock; do not use PID/timestamp stale-lock logic.
9. Keep RE-232 separate: SHA-256 read-back is accidental-corruption detection. The signed security-event stream needs an external signer/trust anchor.

### Alternative

Store chunk metadata and commit status in a transactional local SQLite database with a single transaction, while retaining immutable chunk files. This requires a verified local-only driver and migration plan; it does not provide multi-host correctness by itself. Until then, use a durable pending-manifest protocol.

### Verification

- Inject failure before chunk write, during chunk write, after chunk fsync, before index write, during index rename, after index rename before read-back, and before manifest completion.
- Restart and retry after each failure; assert each event ID appears exactly once in the indexed archive and all unindexed chunks are discovered/reconciled or explicitly quarantined.
- Assert active audit_logs are not truncated until indexed archive verification succeeds.
- Corrupt a chunk, remove an index, corrupt an index, duplicate chunk IDs, and simulate two concurrent archive writers.
- Verify readArchivedAuditEntries() returns no duplicate IDs and reports all missing/corrupt artifacts.
- Assert no archive file is silently deleted or overwritten and disk usage/health status reports orphaned artifacts.

### Cross-reference

- RE-233 covers unbounded archive retention; RE-234 is the distinct two-file commit/retry consistency problem that can create orphaned and duplicated chunks.
- RE-232 covers unauthenticated hash-only archive integrity; signing/tamper-evidence is separate from this atomicity fix.
- RE-160 covers void persistence and mutation false-success; it is not recounted here.

### Approval and status

**Owner approval required:** archive format/index migration, pending manifest format, orphan reconciliation/quarantine behavior, lock adapter/dependency, and any archive cleanup/retention policy.

**Status:** inspected; failure sequence and retry behavior confirmed by control-flow analysis; remediation and alternative designed; no code or archive mutations; no fault-injection test executed; not independently verified. No audit entries, archive files, backups, database, session, secret, RECOIN balance or deployment changed.

**Exact next action:** Owner review of the pending-manifest/index-reconciliation design. After approval, implement only in an isolated test directory and run the full failure-injection matrix before touching any existing audit archive.
