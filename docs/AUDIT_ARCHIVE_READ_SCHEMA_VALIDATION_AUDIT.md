# Audit Archive Read-Side Schema and Integrity Validation Audit

**Cycle:** 148  
**Scope:** runtime validation of audit-index.json, archive chunk metadata and AuditLogEntry payloads before Owner-facing archive results are returned.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only inspection of backupManager archive index parser, archive reader and Owner-facing store wrapper. No archive, index or live audit entry was changed.

## Finding RE-235 — archive reader trusts hash-matching JSON without validating index/chunk/entry schemas

### Evidence

- server/backupManager.ts blob 9d104e748da7a49322f725c874537427a22600b8, lines 1476–1493: readAuditArchiveIndex() checks that parsed.format matches and parsed.chunks is an array, then casts and returns the chunk metadata. It does not validate each chunk metadata object, filename type/pattern, chunk ID, safe-integer entry count, timestamp, SHA-256 format or total-count consistency.
- Same file, lines 1668–1707: readArchivedAuditEntries() applies path.basename() and a path-equality check, verifies the chunk file's SHA-256 against the index, parses JSON, and if payload.entries is an array, pushes each item into the result as AuditLogEntry without validating the chunk ID, declared entry_count, actual array length, entry IDs, timestamps, severity/outcome values, actor fields or details shape.
- The reader does not reject duplicate event IDs or verify that entries correspond to the index's declared chunk metadata.
- A hash match only proves that the file matches the hash in the current index. It does not establish that either file is authentic (RE-232) or that the parsed JSON is structurally valid.
- Owner access is gated in RecursiveEarthStore.readArchivedAuditEntries(), but Owner authorization does not substitute for validation of persisted data.

### Root cause

The archive reader uses TypeScript casts and a few envelope/hash checks as if they were runtime schema validation. Index and chunk payloads are persisted files and must be treated as untrusted input, even when their hashes match the current index.

### Impact

Malformed but parseable metadata or entries can be returned to Owner-facing audit views as if they were valid AuditLogEntry records. This can create misleading/incomplete audit history, inconsistent counts, duplicate entries or UI rendering failures. A malformed index item can also throw during path.basename() and cause the read operation to return an error rather than a validated archive result. No malformed archive or UI failure was observed.

This is separate from:
- RE-232: cryptographic authenticity/tamper-evidence of the index and chunks.
- RE-234: crash/retry consistency between chunk and index commits.
- RE-233: archive retention and growth.

### Preferred remediation

1. Treat parsed index/chunk JSON as unknown until runtime validation succeeds.
2. Validate the index schema: format/version, updated_at, safe-integer total count, chunks array bounds, unique chunk IDs, unique filenames, strict allowed filename pattern, SHA-256 hex length, safe-integer entry_count, timestamps and aggregate count consistency.
3. Validate each chunk schema: exact chunk ID match to index metadata, valid created_at, entry_count equal to entries.length, bounded entry count/size, and supported schema version.
4. Validate each AuditLogEntry: required ID and timestamp, allowed severity/outcome values, bounded actor/resource fields, event_type string length and details type/size. Reject objects with unexpected sensitive fields such as bearer tokens or key material.
5. Reject duplicate event IDs across chunks or report them as archive-integrity errors; do not silently collapse potentially meaningful events.
6. Use a bounded maximum query limit and maximum chunk/entry size before allocating or parsing large files.
7. Do not expose partially valid results as a complete archive. Return a typed status such as complete, partial_with_errors or invalid, with the affected chunk IDs and no raw contents.
8. Keep invalid files untouched. Report them for Owner review; do not delete or rewrite them automatically.
9. Verify the index/chunk signature from RE-232 before treating the archive as tamper-evident. Schema validation is defense in depth, not authentication.

### Alternative

If full legacy validation is too complex for immediate rollout, quarantine the entire archive view as unavailable whenever index/chunk metadata fails strict validation, and expose only the bounded list of validated chunks. Preserve all raw files. Do not render unchecked entries in the Owner interface.

### Verification

- Index tests: null/primitive root, wrong format, missing chunks, non-object metadata, path traversal, non-string filename, invalid hash, duplicate chunk IDs/files, negative/fractional/overflow counts, invalid timestamps, aggregate mismatch.
- Chunk tests: invalid JSON, primitive root, wrong chunk ID, wrong entry_count, non-array entries, oversized chunk, duplicate event IDs, malformed event IDs/timestamps, invalid severity/outcome, unexpected nested details, secret-like fields.
- Integrity tests: hash mismatch, hash-matching malformed payload, index and chunk both rewritten, wrong signature (RE-232), missing chunk, unindexed orphan (RE-234).
- Assert invalid data never reaches Owner UI as a valid complete audit entry; no file is changed; no path outside auditArchiveDir is read; results report partial/invalid status accurately; query limits prevent memory exhaustion.

## Security and data preservation

- Keep Owner-only access checks.
- Never expose raw chunk JSON or secret-like fields in error responses.
- Preserve all archive/index files during validation failure.
- Do not let archive records change permissions, Owner status, session validity or financial state.
- Schema validation does not replace signature verification; unsigned hash-matching archives remain non-authenticated evidence.
- No automatic cleanup/pruning is authorized by this finding.

## Approval and status

**Owner approval required:** archive schema/version changes, validation policy, legacy archive handling, UI behavior and any migration/quarantine process.

**Status:** inspected; schema-validation gap identified; preferred and alternative remediation designed; no code or archive mutation; no runtime tests executed; not independently verified. No audit entries, archive files, backups, database, session, secret, RECOIN balance or deployment changed.

**Exact next action:** Owner review of strict archive schema/version contract. After approval, add pure runtime validators and disposable malformed-index/chunk tests before changing any existing archive reader.
