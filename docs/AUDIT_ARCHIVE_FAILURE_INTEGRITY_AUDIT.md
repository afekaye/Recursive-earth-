# Recursive Earth — Audit Archive Failure and Integrity Chain Review

**Cycle:** 77  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source audit. No archive files were created, read from live storage, or modified.

## 1. Existing preservation control verified

`enforceAuditRetentionWithArchival()` in server/store.ts keeps the full active audit_logs array when `archiveOverflowAuditEntries()` returns `ok:false`. It sets `lastAuditArchiveError` and does not replace the active array with the truncated `kept` list. This is an important no-silent-loss safeguard.

Evidence:
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`, around lines 1856–1874.
- `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`, archive writer around lines 1495 onward.

This safeguard must be retained. It does not eliminate the following archive consistency issues.

## 2. RE-088 — Orphan audit chunk can be duplicated after archive-index write failure

### Root cause and evidence
archiveOverflowAuditEntries() writes a uniquely named chunk file, verifies its SHA and read-back, then writes/validates audit-index.json. If writing or verifying the index fails after the chunk is successfully written, the catch returns `ok:false`; the active audit log remains intact, which is safe. However, the orphan chunk is not in the index. On retry, deduplication only scans chunks listed in the index, so it cannot see the orphan and may write a second chunk containing the same audit IDs.

### Impact
No active audit entries are silently removed, but repeated index failures/retries can create unindexed duplicate chunks, wasting storage and complicating later reconciliation. No orphan file was observed; this is a failure-path inference from source order.

### Solution
Use a recoverable two-phase archive protocol:
1. write immutable chunk with stable content-derived ID or batch ID;
2. verify chunk;
3. atomically append an index entry with unique chunk ID and event-ID range;
4. on retry, scan/reconcile orphan chunks by their stable ID and hash before writing another;
5. never delete an orphan automatically; quarantine/mark it for reconciliation until an Owner-approved cleanup policy exists.

### Alternative
Write a small append-only archive journal before/with chunk creation, then rebuild the index deterministically from journal and verified chunks.

### Dependencies/security/data
Stable batch IDs, archive journal/index version, reconciliation report, hash verification and capacity monitoring. Preserve all orphan chunks; do not prune.

### Verification
Inject index write/read-back failure after successful chunk write; retry; prove exactly one logical archive batch is indexed, no active log entry is lost, and orphan files remain intact until verified reconciliation. Repeat across restart.

**Approval:** source/archive format changes require Owner review. No change made.  
**Exact next action:** design stable chunk/batch IDs and an orphan reconciliation procedure.

## 3. RE-089 — Audit archive index has structural validation but no independent integrity anchor

### Root cause and evidence
readAuditArchiveIndex() parses audit-index.json and checks format plus chunks array, then returns its fields. It does not verify a signature, MAC, hash anchored outside the index, or hash chain. readArchivedAuditEntries() verifies each chunk against the SHA stored in the same index. If the index itself is modified, an attacker or corruption event capable of changing the index can remove chunk references or replace chunk SHA values; the chunk check alone cannot prove the index's authenticity/completeness.

### Impact
Archive chunk integrity is conditional on trust in the index file. A modified index can hide chunks or alter the expected digest. No tampering was observed; this is an integrity-chain weakness.

### Solution
Introduce a versioned, append-only archive index with an independently anchored integrity value:
- hash-chain index versions and store the latest root hash in a separately protected state envelope/audit checkpoint; or
- sign index manifests with a protected key and verify signatures before reading.
Also include monotonic sequence ranges and total event count, and verify no gaps/overlaps across chunks.

A plain hash stored only inside the same mutable index is insufficient against an attacker who can rewrite both.

### Alternative
Use a transparency-log style append-only manifest in a separately permissioned store with signed periodic checkpoints.

### Dependencies/security/data
Protected signing key or independent root checkpoint, versioned index format, rotation/restore procedure and cross-file atomicity design. Never place signing keys in backup archives or ordinary state files.

### Verification
Tamper with index chunk list, chunk hash, total count and ordering; every tamper must be detected. Test crash between chunk/index/checkpoint writes and recover deterministically. Validate full sequence completeness and restore.

**Approval:** archive format/key management changes require Owner review. No change made.  
**Exact next action:** define the independent integrity anchor and recovery procedure before modifying archive format.

## 4. Dedupe-window limitation

The writer's dedupe hint scans only the most recent 25 indexed chunks. This is a bounded optimization, not a permanent event-ID index. If an old event batch is reintroduced after many later chunks, the writer may not recognize it. A permanent event-ID index or sequence-range reconciliation is required if archive retries can include historical IDs. This should be incorporated into RE-088's implementation and test plan.

## 5. Cycle acceptance and preservation

Read-only source inspection only. No audit archive/index/manifest was accessed from the user's live filesystem; no chunk, index, backup or log was created, rewritten, deleted or moved. No tests run. No production code, data, database, permissions, secrets, canonical roots or protected descendants changed.

RE-088 and RE-089 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. The existing safeguard that retains active logs on archive failure is verified and must be preserved.

**Next cycle:** Cycle 78 — inspect audit archive restore/summary consumers and backup status reporting to determine whether archive failures and integrity errors are visible to the Owner and trigger a safe degraded mode.
