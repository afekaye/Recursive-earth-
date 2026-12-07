# Owner Audit Archive API, UI and Export Boundary Audit

**Cycle:** 149  
**Scope:** current-main archived audit API, active notification UI, Owner authorization and client-side rendering/export.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only inspection of server routes, store accessors, App.tsx, DesktopEnvironment and SystemApps. No audit content was fetched from a live runtime, exported or exposed.

## Executive result

The server has an Owner-protected GET endpoint for archived audit records. The client UI currently renders only the active audit-log subset supplied by /api/ecosystem/overview; it does not call the archive endpoint. No archive export route or client export workflow was found in the inspected server/frontend paths.

The active log access control is role-aware: Owners receive the latest 120 active records, while non-Owners receive only their own latest 40. The archived endpoint is restricted to Owner. These controls are positive and must be preserved.

## Finding RE-236 — archived audit history has no integrated Owner UI or export workflow

### Evidence

- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b, lines 1738–1748: GET /api/owner/audit-archive requires requireAuth and requireOwner, bounds limit to at most 1000/default 200, calls store.listArchivedAuditLogs(), and returns the result.
- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3, lines 4731–4763: listAuditLogs() scopes active logs to Owner (120) or the current actor's own 40. listArchivedAuditLogs() rejects non-Owners and returns entries, errors and archive status.
- src/App.tsx blob e8768b5032441361b394fa0307e70eda5b26eef1, lines 267–285 and 600–615: the overview load fetches /api/ecosystem/overview and sets auditLogs from data.audit_logs. No /api/owner/audit-archive request was found.
- src/components/desktop/DesktopEnvironment.tsx blob edf0466e844272e5d5706a2acba6a3163c30c905, lines 1092–1114: NotificationsCenterApp receives the active auditLogs prop only.
- src/components/desktop/SystemApps.tsx blob 32aaae04c4d9a96a57f707891b6e706b8eaae8ac, lines 95–105: NotificationsCenterApp filters active logs to denied/non-info alerts and displays a maximum of 100. It has no archive fetch, paging, integrity status or export.
- OwnerAuthorityView and App.tsx did not contain an archived-audit endpoint consumer in the inspected main files. The server route search found only the GET archive route; no dedicated archive export route was found.

### Root cause and impact

The backend archive endpoint and active notification UI were developed separately. No Owner-facing client integrates the archived API. Once entries overflow the active 500-record retention ceiling into archive chunks, the desktop notification view no longer provides a path to inspect them. The Owner can call the API directly, but there is no integrated paging/filtering/partial-error experience or controlled export workflow.

This is a usability, governance and audit-access gap, not evidence that archive records are publicly exposed.

## Redaction and partial-result boundary

- Archived records are returned as AuditLogEntry objects to an authenticated Owner. The API returns entries, errors and status; listArchivedAuditLogs() currently sets ok:true even when readArchivedAuditEntries() reports errors. A future client must not treat ok:true as proof that the archive is complete.
- The current active notification view renders details directly. The archive API returns raw entry details to Owner and has no explicit output redaction layer. Owner access is appropriate for authorized audit review, but secrets must never be stored in audit details in the first place; a display/export redactor should still remove secret-like values and internal paths.
- Non-Owner active log scope is actor_id-based; preserve this boundary. Do not expose archived entries to non-Owners by reusing the current active-log UI data prop.
- Do not export raw archive files or index metadata to ordinary users. Any export must be Owner-only, explicitly requested, bounded, redacted and integrity-labelled.

## Preferred remediation

1. Add a dedicated Owner Audit Archive panel in the Owner console, not the general notification feed.
2. Fetch the existing Owner-only endpoint using the authenticated API client; retain the server-side requireAuth + requireOwner checks.
3. Add pagination/cursor support rather than requesting 1000 entries in one unbounded response; keep query limits enforced server-side.
4. Render archive integrity/completeness states explicitly: complete, partial_with_errors, invalid, unavailable. When errors exist, show a prominent incomplete-history warning and affected chunk IDs; never label the returned subset as complete.
5. Show archive status (active count, indexed chunk count, indexed entry count, last archived time, last error) and distinguish indexed records from active logs.
6. Apply a defensive output redactor to details and metadata before UI/export. Redact token/key/password patterns, internal absolute paths, environment values and provider error fragments; preserve a restricted raw forensic view only if the Owner explicitly authorizes it and the threat model supports it.
7. Add an Owner-only export action only after approval: explicit confirmation, bounded date range, JSON/CSV, redacted output, signed manifest/hash, export audit event and clear integrity status. Never export raw session data, secrets or recovery journal.
8. Keep notifications view focused on active alerts; add a link to the Owner archive rather than silently blending active and archived records.
9. Add route, authorization, pagination, redaction, partial-error, UI and export tests.

### Alternative

Until a full UI/export is approved, keep the API endpoint Owner-only and document direct API access as an administrative capability. Do not add a client that treats partial results as complete. Preserve all existing archive files.

## Verification

- Non-Owner and unauthenticated requests receive 401/403; Owner requests receive bounded pages.
- Client never calls archive endpoint for non-Owner users.
- Partial errors render an explicit incomplete state and do not suppress errors.
- Pagination produces no duplicate or missing event IDs across pages.
- Secret-like strings and absolute internal paths are redacted from ordinary UI/export.
- Export cannot include session records, bearer tokens, HMAC keys, recovery journal or unrelated user data.
- Archive signatures/integrity status are shown accurately and are not inferred from SHA-only checks (RE-232).
- Active notification feed remains scoped to actor for non-Owners and does not expose archived records.
- Export actions are audited and cannot report success before the export artifact and manifest are durably verified.

## Approval and status

**Owner approval required:** Owner UI scope, redaction rules, export formats, date-range/retention policy, raw forensic access, export audit event and any new API contract.

**Status:** inspected; archive UI/export gap confirmed; access controls and client dataflow mapped; remediation and alternative designed; no code, audit content or export changed; no runtime test executed; not independently verified.

**Exact next action:** Owner review of the archive viewer and export policy. After approval, implement the Owner-only viewer first with pagination and explicit partial status; defer export until redaction and signed integrity verification are implemented.
