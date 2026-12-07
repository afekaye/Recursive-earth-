# Audit-Log and Security-Incident Read/Export Authorization and Completeness Audit

**Cycle:** 181  
**Scope:** Owner-only access to audit archive, active audit-log filtering, security incident visibility, archive pagination, partial-read reporting and data completeness.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected API route middleware, store-level role checks, active log filters, archived log reader, archive index validation and security snapshot route. No audit log or incident was exported, no archive file was read, and no account/data/configuration was changed.

## Positive controls confirmed

- `GET /api/owner/audit-archive` requires both `requireAuth` and `requireOwner`.
- `listArchivedAuditLogs()` independently checks `owner.role === 'owner'`, providing a second authorization boundary.
- The Owner governance route is Owner-only.
- The general ecosystem overview uses `listAuditLogs(user)`: Owner sees a recent subset; non-Owners see only entries where `actor_id` equals their own user ID.
- The Owner IP-protection snapshot is Owner-only.
- Archive reads validate chunk filenames against path traversal, verify SHA-256 against the index and report missing/tampered chunks in an errors array.
- Archive query limit is clamped to at most 1000 entries.

## Finding RE-279 — audit history APIs have no cursor pagination and expose only fixed subsets

**Root cause:** `listAuditLogs()` returns only the first 120 active entries for Owner and the first 40 actor-owned entries for non-Owners. The archived reader accepts a numeric limit, and the API caps it at 1000, but neither the store nor route provides a cursor, offset, continuation token or `has_more` indicator. The Owner IP-protection snapshot returns only the first 80 security incidents.

**Impact/evidence:** the state can retain up to 500 active audit entries, but the API exposes only 120 to Owner; the remaining active entries are not available through the archive endpoint because they have not yet been archived. Archived history beyond the first 1000 entries cannot be traversed through the API. Security incident visibility is also limited to the first 80 of the currently retained 300, while older incidents are separately lost by RE-272. This prevents complete in-app review/export of historical audit evidence. No export was performed.

**Preferred solution:** add deterministic cursor pagination for active audit logs, archived audit chunks and security incidents. Use stable time+ID ordering and opaque cursors containing chunk ID/entry offset or record key. Return `has_more`, `next_cursor`, total counts and a stable snapshot/version marker. Keep all routes Owner-only for full data; preserve non-Owner actor-only filtering.

**Alternative:** add an Owner-only export endpoint that streams the entire verified archive in bounded chunks with a manifest and hash, plus paginated UI views. Do not load unbounded history into memory or bypass the existing Owner authorization.

**Dependencies/resources:** Owner-approved export format; stable ordering/cursor design; archive integrity/reconciliation from the next archive cycle; UI review; stream-size and backpressure limits.

**Security/data implications:** never widen access to archived audit records. Ensure cursors cannot be modified to read other data and that non-Owner filtering remains actor-scoped. Do not delete or compact records to work around pagination.

**Verification criteria:** create synthetic active and archived records beyond all current limits; page through all records with no omissions/duplicates; test equal timestamps with stable ID tie-breaks; confirm Owner-only access to full archive; confirm non-Owner sees only own actor records; verify cursor tampering, expiry/snapshot changes and large exports are safely handled; independently compare retrieved IDs/counts against the archive index and active state.

**Approval/status:** API/UI contract and export behavior require Owner approval. Inspected; fixed-subset/no-pagination limitation confirmed statically; solution and alternative designed; no export, source change or runtime test; not independently verified.

## Finding RE-280 — archive read reports success even when chunks are missing or corrupt

**Root cause:** `readArchivedAuditEntries()` correctly collects errors and skips missing/tampered chunks. However, `listArchivedAuditLogs()` always returns `{ ok: true, entries, errors, status }` without setting success false or a separate completeness flag when `readRes.errors` is non-empty. The Owner API route therefore returns HTTP 200 and `ok: true` for a partial or empty result caused by archive integrity errors.

**Impact/evidence:** callers can mistake a partial audit history for a complete successful read if they check only `ok` or HTTP status and ignore the separate errors array. This undermines integrity reporting and can cause incomplete evidence to be used in an Owner review/export. The underlying reader does report error strings; the defect is the success/completeness contract. No archive corruption was induced.

**Preferred solution:** return an explicit status such as `complete`, `partial` or `failed`, with `ok: false` whenever any required chunk is missing, corrupt or unreadable. Include verified/expected chunk counts and entry counts, while returning any successfully read entries as clearly labelled partial data. The UI must display a blocking integrity warning and never label partial data as complete.

**Alternative:** keep `ok` for transport success but add mandatory `complete: boolean` and `integrity_errors`; require every consumer to gate export/decision-making on `complete === true`. This is less safe because consumers may ignore the extra field.

**Dependencies/resources:** API schema review; Owner UI consumer inventory; archive integrity tests; error classification that does not leak raw filesystem paths to non-Owners.

**Security/data implications:** never silently discard corrupt/missing evidence or claim it was recovered. Keep failed chunks and active source records intact for investigation. No archive was modified.

**Verification criteria:** synthetic missing chunk, modified chunk, invalid index and malformed JSON cases return partial/failed status, never complete success; valid archive returns complete; all readable entries remain available with errors; Owner UI visibly blocks complete-export claims on partial results; test that active audit entries remain intact after archive read failures.

**Approval/status:** API response contract change requires Owner approval. Inspected; success/completeness mismatch confirmed statically; solution and alternative designed; no archive/source changes or runtime tests; not independently verified.

## Revalidation — existing findings, not new IDs

- **RE-272:** security incidents are truncated to 300 without archive; Owner snapshot shows only 80. The missing historical records cannot be recovered through current API.
- **RE-280 is separate from RE-272:** RE-272 is write-time incident loss; RE-280 is read-time partial archive success reporting.
- **RE-279 is a retrieval-completeness issue:** it does not imply that all unpaged records are lost on disk; it means the current API cannot traverse them all.
- Owner-only route and store-level authorization checks are positive controls and must remain.

## Remediation register and cycle acceptance

- RE-279: inspected; fixed-subset/no-pagination limitation confirmed; cursor/streaming alternatives designed; Owner approval required.
- RE-280: inspected; partial-read success misreporting confirmed; explicit completeness status designed; Owner approval required.
- RE-272 revalidated; no duplicate ID.
- No logs, incidents or archive files were exported/read; no source, data, permissions or production settings changed; no runtime tests occurred.
- **Exact next action:** Cycle 182 — audit audit-archive index/chunk schema validation, orphan discovery, write/index failure recovery, deduplication and full-chain integrity. Read-only source review; do not inspect or mutate live archive files.
- **Meaningful cycles completed:** 122
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** two distinct audit completeness/integrity reporting weaknesses have root causes, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Authorization controls are recorded as positive controls.
