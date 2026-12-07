# Supplemental Audit — Security-Incident and Audit-Archive Retention / Overflow

**Cycle accounting:** supplemental finding set discovered during checkpoint reconciliation; **not counted as a numbered cycle**  
**Scope:** structured security-incident retention, audit-log overflow, archive growth/failure behavior, and persistence cost during repeated unauthenticated failures.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source/test inspection.  
**Method:** inspected `server/store.ts`, `server/backupManager.ts`, relevant `server.ts` auth routes/middleware, and `ws1_ws2_hardening.test.ts`. No incidents were generated, no requests sent, no state/archive/backup opened or changed, and no source/database/production change made.

## Positive controls

- `recordSecurityIncident()` keeps the active structured incident list at no more than 300 entries.
- Active audit retention attempts to archive overflow before reducing the active list to 500.
- If archival fails, `enforceAuditRetentionWithArchival()` leaves the active audit array intact and exposes an archive error.
- WS-2.4 tests cover 515 entries with successful archival and a blocked archive path where 510 active entries are retained.
- Archived audit reads are Owner-only and verify each chunk SHA-256.

These controls do not establish bounded disk use, bounded active-state growth during prolonged archive failure, or preservation of all structured incident fields.

## Finding RE-272 — structured security incidents are silently discarded after 300 records

**Root cause/evidence:** `server/store.ts`, `recordSecurityIncident()`, unshifts each structured incident then assigns `security_incidents.slice(0, 300)` when over 300. No archive, integrity receipt, or Owner-visible truncation counter is produced. The corresponding audit event omits some structured fields, including source IP and endpoint, and is not a lossless replacement.

**Impact:** repeated hostile/unauthenticated requests can remove older structured forensic evidence from active state.

**Preferred solution:** add a non-destructive append-only security-incident archive with stable IDs, full-field preservation, independently verified chunk/index hashes and read-back checks. Archive durably before removing entries from the active window. Surface failures and thresholds to Owner diagnostics; never silently discard incidents.

**Alternative:** retain all structured incidents until a separately approved archive is ready, with admission/rate controls as temporary containment. This preserves evidence but does not solve storage growth.

**Dependencies/resources:** Owner approval for source/schema and retention changes; archive format/version compatibility; atomic-write durability contract; bounded field validation; isolated filesystem failure tests.

**Security/data implications:** preserve all old incident and audit records. Any expiry/export policy needs separate Owner approval and an auditable disposition record.

**Verification criteria:** more than 300 synthetic incidents remain retrievable from active+archive by stable ID with every field intact; archive/index failures do not drop incidents; restart verifies sequence and hashes; archive access remains Owner-only; active memory remains bounded without historical evidence loss.

**Status:** inspected; truncation confirmed statically; remedies designed; no implementation/runtime test; not independently verified; Owner approval required.

## Finding RE-273 — audit archive and archive-failure paths have no total byte/count ceiling

**Root cause/evidence:**
- On archive failure, `server/store.ts` deliberately retains the entire overflow in `audit_logs`; each subsequent `recordAudit()` persists the growing array. There is no count or byte ceiling on this failure path.
- `server/backupManager.ts` appends chunk metadata and increments `total_archived_entries` without a maximum chunk count, archive bytes, chunk bytes, or quota/backpressure policy. The index grows with each chunk.
- `recordAudit()` does not centrally bound serialized event size or string fields. Cycle 176 RE-271 separately identified an unauthenticated raw identifier flowing into durable audit state.
- WS-2.4 explicitly expects at least 510 active entries while archival is blocked; it proves preservation, not bounded storage.

**Impact:** sustained archive failure can cause unbounded active-state growth and repeated full-state writes. Successful archival can grow the archive and index indefinitely. Large event fields also defeat count-only limits, risking disk exhaustion, latency, backup inflation and eventual write failure.

**Preferred solution:** implement a quota-aware append-only pipeline: strict UTF-8 byte limits for every event field and total serialized event; bounded chunk/index metadata; immutable segmented manifests or index generations; Owner alerts at capacity thresholds; rate-limited aggregation of repetitive new unauthenticated events retaining exact counters, time windows, privacy-preserving actor/IP pseudonyms, representative samples and tamper-evident digests; durable bounded spool and explicit degraded state on commit failure. Authentication/authorization must continue denying requests when logging is degraded. Do not automatically delete/prune existing archives.

**Alternative:** until the complete pipeline is approved, enforce field/request admission bounds and alert on archive errors/disk thresholds while preserving overflow records in a visible degraded state. Do not truncate to make counts appear healthy.

**Dependencies/resources:** Owner-approved retention/aggregation policy; storage monitoring/quota; request admission controls from RE-254/RE-271; archive versioning; atomic-write durability support; disk-full, permission, partial-write, index-corruption and restart tests.

**Security/data implications:** do not delete/rewrite historical logs, archives, backups or user data. Aggregation applies only to new repetitive events under an approved policy and must not be represented as full per-request records.

**Verification criteria:** property/failure-injection tests show each accepted event is durably archived or explicitly represented by a bounded aggregate; event/chunk/index sizes are enforced; disk-full/permission errors produce visible degraded status without granting access or silently dropping records; restart reconstructs exact totals and hashes; backups preserve archives; sustained synthetic load stays within memory/disk/write budgets.

**Status:** inspected; unbounded active/archive growth confirmed statically; remedies designed; no load/failure tests executed; not independently verified; Owner approval required.

## Finding RE-274 — one security incident triggers redundant synchronous state persistence

**Root cause/evidence:** `recordSecurityIncident()` calls `recordAudit()`; `recordAudit()` calls `persistToDisk()`; then `recordSecurityIncident()` calls `persistToDisk()` again. Thus a single incident performs two synchronous full-state persistence attempts. Failed sign-in, invalid-token middleware and API enumeration routes invoke this path.

**Impact:** repeated probing multiplies serialization and disk I/O, increasing latency and write pressure during hostile traffic and compounding RE-273. This is a static call-path finding; no load was generated.

**Preferred solution:** stage the incident and corresponding audit event as one state mutation and commit once through the verified persistence boundary. Return an explicit commit result; keep denial/rate-limit semantics independent and never grant access because logging failed.

**Alternative:** remove only the redundant second persistence after proving the first persist includes both the incident and audit event. This narrower source change still requires approval and failure-injection tests.

**Dependencies/resources:** Owner approval; atomic state-write/rollback contract; isolated persistence failure tests; write-count and latency instrumentation.

**Security/data implications:** one atomic commit reduces partial evidence and I/O amplification without weakening authentication, authorization or Owner controls.

**Verification criteria:** instrumented isolated store proves one durable commit per incident; injected write/rollback failures yield explicit degraded status; incident and audit event both survive restart or neither is represented as committed; failed login, invalid token and API enumeration remain denied; normal audit and overflow regressions pass.

**Status:** inspected; redundant persistence confirmed statically; remedies designed; no code/runtime test; not independently verified; Owner approval required.

## Test coverage and limitations

- `ws1_ws2_hardening.test.ts` covers successful overflow archival at 515 entries and blocked archival with at least 510 active entries retained.
- Inspected tests do not cover the 300-entry structured-incident truncation, sustained real request flow during archive failure, byte ceilings, quota exhaustion, index/chunk growth, orphan-chunk recovery after index-write failure, or duplicate persistence count.
- No local test command was run: only the read-only GitHub connector was available; test source was inspected, not executed.

## Remediation register and acceptance

- **RE-272:** structured incident truncation confirmed; non-destructive archive and temporary retention alternative designed; Owner approval required.
- **RE-273:** unbounded active-log growth on archive failure and unbounded archive/index growth confirmed; quota-aware append-only pipeline and degraded-mode alternative designed; Owner approval required.
- **RE-274:** duplicate synchronous persistence per incident confirmed; one-commit transaction and narrower alternative designed; Owner approval required.
- RE-270/271 and RE-258 remain open from prior cycles; not duplicated or counted again.
- No incident, request, credential, PII log, backup, database, or production state was generated/read/changed.
- **Sequencing:** return first to the canonical ledger's next numbered task, Cycle 196 (descendant authorization/lineage invariants). Queue RE-272/273/274 as a separate future audit task after Cycle 196; assign the next available cycle number then.
- **Cycle result:** three distinct static findings with root causes, evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria.

**Supplemental acceptance:** accepted as a read-only audit deliverable, but excluded from the numbered 500-cycle tally to preserve the canonical sequence. No issue is represented as fixed; no runtime test or independent verification is claimed.
