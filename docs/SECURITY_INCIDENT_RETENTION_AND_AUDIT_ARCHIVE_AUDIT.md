# Security-Incident Retention, Audit Archival and Storage-Boundary Audit

**Cycle:** 177  
**Scope:** security incident retention, audit-log overflow archival, expired actor-isolation records, persistence/write amplification and failure behavior under repeated unauthenticated security events.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `recordSecurityIncident()`, `recordAudit()`, audit retention/archival helpers, archive readers and isolation lifecycle. No incident was generated, no archive was read/modified, no fault was injected, and no state/backup/database/production operation occurred.

## Positive controls confirmed

- Security incidents are currently capped to 300 active entries.
- Audit log retention attempts to archive overflow beyond 500 entries.
- `archiveOverflowAuditEntries()` writes a chunk, verifies its SHA-256 and read-back entry count, then writes and verifies the index before reporting success.
- If audit archival reports failure, `enforceAuditRetentionWithArchival()` leaves the overflow entries in active state rather than silently truncating them.
- Owner IP-protection snapshot exposes recent incidents and currently active isolations; expired isolations are not returned as active.
- Audit archive reads verify chunk hashes and skip missing/tampered chunks with an error report.

## Finding RE-272 — security incident history is silently truncated at 300 without archival

**Root cause:** `recordSecurityIncident()` unshifts a new incident into `state.security_incidents`, then when the array exceeds 300 it replaces the array with `slice(0, 300)`. No archive call or preservation check occurs before older incident records are discarded.

**Impact/evidence:** the 301st and subsequent security incidents silently remove older incident records from the live state. The parallel audit event created by `recordAudit()` contains the event type, actor email, severity and details, but the inspected audit shape does not carry all original incident fields such as source IP and endpoint. Therefore the audit log is not a complete substitute for the discarded security incident record. This conflicts with the requirement to preserve security history and auditability. No incident was generated.

**Preferred solution:** archive overflow security incidents to a separate append-only, integrity-verified incident archive before trimming the active array. Use stable incident IDs, checksummed chunks and an index; verify chunk read-back and index durability before changing the active array. If archival fails, preserve the full active array, raise an Owner-visible critical archive error and apply non-destructive storage pressure handling rather than deleting evidence.

**Alternative:** store all incidents in the same verified audit archive with a typed event envelope that preserves every incident field (source IP, endpoint, category, action, actor, timestamp and details), while retaining a bounded recent in-memory view. Do not collapse distinct incident fields into a lossy generic audit event.

**Dependencies/resources:** Owner-approved retention contract; incident archive schema; durable atomic writer; independent verification; storage capacity monitoring; read/export UI for archived incidents.

**Security/data implications:** do not delete existing incident records, archives or backups. Preserve all original fields and stable IDs. No database/Supabase change is required for a local additive design; external replication requires separate Owner approval.

**Verification criteria:** with synthetic incident fixtures beyond 300, all original incidents remain retrievable from active plus archived views; simulated archive write/hash/index failures leave all incidents intact; duplicate retries do not duplicate or lose IDs; source IP/endpoint/action fields round-trip exactly; restart restores a complete ordered history; independent file/hash review confirms preservation.

**Approval/status:** incident schema/retention behavior requires Owner approval before implementation. Inspected; silent truncation confirmed statically; preferred/alternative solutions designed; no source/state/archive changes or runtime tests; not independently verified.

## Finding RE-273 — expired and Owner-cleared actor-isolation records accumulate indefinitely

**Root cause:** `actor_isolations` is a persistent object keyed by actor/IP. `getActiveActorIsolation()` marks expired entries inactive and persists them but does not remove/archive them. `clearActorIsolation()` also marks entries inactive without removing them. No archival or compaction path for this map was found.

**Impact/evidence:** repeated temporary isolations across unique IPs/accounts can grow the persistent object indefinitely even after every cooldown has expired or been Owner-cleared. This increases state size, startup parsing, snapshot persistence and Owner diagnostics cost. The current active-isolation view filters inactive/expired entries, but does not bound stored history. No isolation was created or cleared.

**Preferred solution:** retain immutable isolation events in the verified security-incident archive and maintain a separate bounded active-isolation index. Move expired/cleared records to the archive only after verified write/read-back; never discard the event history. Use bounded lookup indexes and an Owner-visible archive count.

**Alternative:** retain a capped recent map only after every displaced record has been verified in the durable incident archive. If archival fails, keep the records and stop adding new noncritical isolation metadata with an explicit storage warning; never silently drop it.

**Dependencies/resources:** RE-272 incident archive; Owner-approved retention and indexing policy; migration of existing map entries without loss; synthetic high-cardinality tests.

**Security/data implications:** never remove active isolation records or weaken an active security cooldown. Preserve prior strike counts and timestamps. No state file was modified.

**Verification criteria:** expire and clear synthetic isolation records; verify full history remains in archive; active lookup excludes expired records; state index remains bounded after archival; archive failure preserves map entries; Owner clear/release remains auditable; restart and integrity checks pass.

**Approval/status:** state/archive schema changes require Owner approval. Inspected; unbounded inactive-map retention confirmed statically; solution and alternative designed; no source/state changes or runtime tests; not independently verified.

## Finding RE-274 — each security incident causes duplicate synchronous state persistence

**Root cause:** `recordSecurityIncident()` adds the incident to state and calls `recordAudit()`. `recordAudit()` itself adds the audit event and calls `persistToDisk()`; after it returns, `recordSecurityIncident()` calls `persistToDisk()` a second time. Each persistence writes the primary state and last-good state atomically.

**Impact/evidence:** one incident causes two full-state persistence passes, adding avoidable synchronous filesystem work and write amplification during repeated authentication failures or security probes. This can worsen event-loop latency and disk pressure. No benchmark was run.

**Preferred solution:** create an internal no-persist audit append helper for use within an incident transaction, then perform one explicit durable commit for the combined incident+audit event. Return a durable commit result and surface failure to the caller; do not report a security action as durably recorded until the single commit is verified.

**Alternative:** retain current public methods but add a transaction/batch API that stages incident and audit entries and performs exactly one persistence operation. Avoid simply removing the second write unless tests prove the first write includes the complete incident and audit event.

**Dependencies/resources:** persistence transaction contract from RE-160; fault-injection harness; instrumentation for write count/latency; tests for audit overflow archival success/failure.

**Security/data implications:** reduce duplicate I/O without dropping incident or audit records. A failed commit must preserve in-memory evidence and clearly signal durability failure; no audit data may be silently discarded.

**Verification criteria:** instrumented tests prove one primary/last-good commit per incident; persisted state contains both incident and matching audit event; primary/last-good failure is surfaced and never falsely reported as durable; overflow archival behavior remains correct; event-loop and write-latency tests show no regression.

**Approval/status:** persistence/event transaction behavior requires Owner approval before source changes. Inspected; duplicate persistence confirmed statically; solution and alternative designed; no benchmark or runtime test; not independently verified.

## Audit archive failure behavior and revalidation

- **Positive control:** failed audit overflow archival does not trim the active `audit_logs` array; this preserves evidence but may allow active state growth during a prolonged storage failure.
- **RE-271 revalidation:** unbounded unknown login identifier data can enter audit records; strict field bounds are needed before any archival path.
- **RE-261 revalidation:** backup manager pruning remains a separate conflict with the current no-deletion instruction; this audit did not invoke it.
- The archive writer writes a chunk before its index. If index update fails after the chunk write, an unindexed orphan chunk may remain; active audit entries are retained on reported failure, so this is a storage-recovery/duplicate-space concern rather than confirmed audit loss. A future archive integrity cycle should add orphan discovery/reconciliation. No archive write was attempted.

## Remediation register and cycle acceptance

- RE-272: inspected; security incident truncation without archive confirmed; preserve-before-trim solution designed; Owner approval required.
- RE-273: inspected; unbounded expired/cleared isolation map confirmed; archive-backed index solution designed; Owner approval required.
- RE-274: inspected; duplicate synchronous persistence confirmed; transactional single-commit solution designed; Owner approval required.
- Audit archive failure behavior and orphan-chunk risk documented; no archive or state was changed.
- No incidents were generated, no logs/archives were read from production, no backup was created/deleted, and no database/Supabase operation occurred.
- **Exact next action:** Cycle 178 — inspect anomaly-monitor counters, per-IP/per-account rate windows, expiry/cleanup, spoofing boundaries and memory growth. Read-only; do not generate suspicious probes or change rate-limit policy.
- **Meaningful cycles completed:** 118
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** three distinct security-history/storage weaknesses have root causes, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Positive preservation controls and unverified runtime boundaries are separated.
