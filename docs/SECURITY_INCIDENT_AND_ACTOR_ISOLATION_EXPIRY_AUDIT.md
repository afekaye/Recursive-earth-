# Security-Incident Persistence, Actor-Isolation Expiry and Recovery Audit

**Supplemental status:** Cycle 203 supplement; not a separate numbered cycle.  
**Scope:** security incident retention, actor-isolation expiry validation, automatic release auditability, Owner visibility, persistence failure behavior and recovery.  
**Baseline:** current repository source on `docs/recursive-earth-500-cycle-ledger-2026-12-06`.  
**Method:** read-only inspection of `server/store.ts`, `server.ts`, `src/types/recursiveEarth.ts`, `src/App.tsx`, `src/components/OwnerAuthorityView.tsx`, `src/components/desktop/DesktopEnvironment.tsx` and `ws1_ws2_hardening.test.ts`. No security incident was generated, no actor isolation was created/cleared, no security state was modified, and no tests or live security probes were run.

## Positive controls confirmed

- The request middleware checks IP-keyed isolation before authentication and user-keyed isolation after resolving the current user; authenticated and unauthenticated actor keys are both enforced.
- Owner-only isolation-clear and IP-protection snapshot routes require authentication and Original Owner authorization.
- A valid expired isolation is marked inactive and persisted when its actor key is next checked.
- Manual Owner release produces an `ACTOR_ISOLATION_RELEASED` audit event.
- Security incident records retain actor, source IP, endpoint, category, severity, action and timestamp while they remain in the active incident array.
- The current source and tests already document the known RE-272/273/274 problems: incident truncation without archival, retained inactive isolation records, and duplicate persistence writes. They are revalidated below, not counted again.

## Finding RE-343 — invalid isolation expiry timestamps can create a persistent, Owner-invisible lockout

**Root cause/evidence:** `getActiveActorIsolation()` computes `new Date(entry.isolated_until).getTime() <= Date.now()`. If the persisted timestamp is malformed, `getTime()` returns NaN and the comparison is false, so an entry with `active=true` is returned as an active isolation indefinitely. The state loader only validates that `actor_isolations` is an object; it does not validate each entry or the timestamp. In contrast, `getIpProtectionSnapshot()` filters using `new Date(i.isolated_until).getTime() > Date.now()`; the same NaN value is false, so the invalid active isolation is omitted from the Owner snapshot.

**Impact:** a malformed/corrupted isolation record can cause `requireAuth` to return 429 indefinitely while the Owner IP-protection snapshot does not show that record as active. The Owner may therefore be unable to identify the reason for the affected account/IP lockout from the dashboard. No malformed record was inserted and no account was blocked during this audit.

**Preferred solution:** validate every isolation record at load and write boundaries using a strict timestamp/schema validator. Represent status explicitly as active, expired, manually released or invalid/quarantined. For invalid timestamps, fail closed for protected access but surface a high-priority Owner-visible diagnostic with a safe actor key and recovery action; never silently hide the record. Permit only an Owner-authorized correction/release, with an immutable audit receipt.

**Alternative:** if schema migration cannot be approved immediately, treat a non-finite expiry as an explicit invalid state and surface it in the Owner snapshot; require manual Owner review before allowing access. Do not treat NaN as a valid future expiry.

**Dependencies/resources:** Owner approval for isolation schema and recovery behavior; migration-safe validator; Owner dashboard status; isolated fixtures for malformed/empty/future/past timestamps.

**Security/data implications:** preserve the original malformed record and its history for review; do not silently delete or normalize it. Keep fail-closed behavior for security-sensitive requests while making the lockout visible and recoverable by the Owner.

**Verification criteria:** test valid future, valid expired, empty, malformed, null, non-ISO and extreme timestamps; confirm invalid entries are visible and flagged, never silently active forever, and can only be released through Owner authorization with audit history. Verify the request middleware and Owner snapshot use the same canonical status evaluator.

**Approval/status:** Owner approval required for schema/recovery behavior. Inspected; NaN comparison and UI snapshot inconsistency confirmed statically; preferred and alternative remedies documented; no source/state/security change; no runtime test; not independently verified.

## Finding RE-344 — automatic isolation expiry is persisted without an explicit expiry audit event

**Root cause/evidence:** when a valid isolation expires, `getActiveActorIsolation()` changes `entry.active=false` and calls `persistToDisk()`, but does not call `recordAudit()` or append an explicit expiry event. `ActorIsolationState` has no `expired_at`, `released_at`, `release_reason` or transition provenance. Manual release is audited, but automatic expiry is not distinguishable in the isolation record. The Owner snapshot returns only active, future-dated isolations, so expired history is not included in the snapshot.

**Impact:** the access restriction is removed, but there is no explicit immutable record that the automatic expiry transition occurred. An auditor must infer it from timestamps and current inactive state. This weakens accountability for security-control lifecycle and incident review. No isolation was allowed to expire or changed during this audit.

**Preferred solution:** model lifecycle transitions explicitly and append an `ACTOR_ISOLATION_EXPIRED` event in the same staged durable commit that changes the record to expired. Preserve original reason, strike count, actor key, start time, expiry time, policy version and transition source. Keep manual release as a separate Owner event with actor ID and reason. Avoid the existing duplicate-persist path by committing state and audit event once with an explicit durability result.

**Alternative:** if a full append-only event model is deferred, add immutable `expired_at` and `expiry_transition_id` fields and write one audit event when first observed; make the operation idempotent so repeated checks do not duplicate expiry events.

**Dependencies/resources:** Owner approval for retention and event schema; append-only security-event archive; atomic persistence API with explicit result; migration and tests for restart during expiry.

**Security/data implications:** never reactivate expired isolation on restart; preserve manual-release and automatic-expiry distinction; do not truncate the historical record. If persistence fails, keep the access decision safe and report the failed audit commit without falsely claiming the transition is durably recorded.

**Verification criteria:** an isolation expires; exactly one durable expiry event is written; repeated requests/restarts do not duplicate it; Owner snapshot shows expired history separately from active items; manual release remains distinguishable; injected persistence failure leaves a recoverable, visible pending transition and does not erase the original record.

**Approval/status:** Owner approval required for security-event schema and retention. Inspected; silent automatic expiry transition confirmed statically; remedies documented; no security state or source change; no runtime test; not independently verified.

## Finding RE-345 — Owner security-incident and isolation snapshot is not surfaced in the inspected application UI

**Root cause/evidence:** the server exposes an Owner-only IP-protection snapshot containing the newest 80 security incidents and currently active isolations. No reference to `/api/owner/ip-protection/snapshot`, `active_isolations` or `security_incidents` was found in the inspected `App.tsx`, `OwnerAuthorityView.tsx` or `DesktopEnvironment.tsx`. The inspected Owner UI therefore does not present the backend snapshot or its active isolation list. The endpoint is protected, but an Owner must use the API directly to view the snapshot unless another uninspected UI exists.

**Impact:** the Owner may not have a normal in-app view of active IP/account isolations or recent security incidents. The API snapshot is also limited to 80 incidents and has no cursor/total-count field in the inspected method, so a future UI cannot establish completeness from the current response alone.

**Preferred solution:** add an Owner-only security dashboard that shows active, expired, invalid and manually released isolations; incident totals and pagination; retention/archive health; and last successful durable write. Clearly distinguish active-window view from complete history. Add an explicit “history incomplete” state if archival/index access fails.

**Alternative:** until the dashboard is approved, document the Owner-only API endpoint and provide a safe, redacted diagnostic view. Do not expose it to non-Owners.

**Dependencies/resources:** Owner approval for dashboard and pagination contract; RE-343/341 lifecycle schema; RE-272 incident archive; RE-320/321 safe diagnostic reporting; UI access-control tests.

**Security/data implications:** keep all incident and isolation data Owner-only. Redact sensitive payloads and secrets; preserve source IP and actor attribution only in the authorized security record. Do not expose internal security data to descendants or ordinary users.

**Verification criteria:** Owner can see all active/invalid/expired/released states and paginate through complete incident history; non-Owner cannot access the dashboard or API; archive/index failure is visible; no raw secrets or internal filesystem paths appear; counts reconcile with authoritative archive records.

**Approval/status:** Owner approval required for the dashboard and security-data visibility contract. Inspected; no UI call site found in the three inspected application components; remedy and alternative documented; no source/state change; no runtime test; not independently verified.

## Revalidation — existing findings, not new IDs

- **RE-272:** security incidents are truncated to the newest 300 without an append-only security-incident archive or durable disposition receipt.
- **RE-273:** inactive/expired actor-isolation records remain in the persistent map without a bounded archival/retention policy.
- **RE-274:** `recordSecurityIncident()` and `clearActorIsolation()` call `recordAudit()` (which persists) and then persist again, causing duplicate full-state writes.
- **RE-160:** security incident recording and isolation state changes still rely on persistence methods that can report failure through internal state while callers proceed; revalidate the durable-result contract rather than assigning a duplicate ID.
- No source change, incident generation, isolation mutation, archive operation, database/Supabase operation or runtime test occurred.

## Remediation register and cycle acceptance

- RE-343: inspected; malformed expiry can remain active and be omitted from Owner snapshot; schema validation and visible Owner recovery designed; approval required.
- RE-344: inspected; automatic expiry is persisted without a dedicated audit event; atomic lifecycle event designed; approval required.
- RE-345: inspected; Owner security snapshot has no consumer in inspected UI; Owner-only dashboard/pagination designed; approval required.
- RE-272/273/274/160 revalidated without duplicate IDs.

**Meaningful cycles completed:** 149 (raw tally; provisional)  
**Target:** 500  
**Last verified documentation checkpoint:** pending report commit and ledger update.  
**Exact next action:** Cycle 204 — audit the backup-manager no-delete correction path, immutable backup-manifest verification and archive-inclusion design; read-only, no backup create/delete/restore.

**Cycle acceptance:** three distinct isolation-lifecycle and Owner-visibility weaknesses have root causes, evidence, preferred and alternative solutions, dependencies, security/data implications, Owner approval status and measurable verification criteria. Existing incident truncation and duplicate-write findings are revalidated, not recounted.


> **Cycle reconciliation:** the canonical Cycle 203 report is `docs/SECURITY_INCIDENT_ARCHIVE_AND_OWNER_RECOVERY_AUDIT.md` (RE-340–RE-342). This document supplies three additional distinct actor-isolation findings, now RE-343–RE-345. It is supplemental evidence within Cycle 203 and does not add a cycle or change the accepted tally.
