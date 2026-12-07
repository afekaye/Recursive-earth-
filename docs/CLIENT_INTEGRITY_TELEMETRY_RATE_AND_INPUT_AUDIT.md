# Client Integrity Telemetry Endpoint Trust, Rate-Limit and Input Audit

**Cycle:** 163  
**Scope:** POST /api/security/telemetry-event authentication, signal provenance, input validation, rate limiting and audit persistence.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473.  
**Method:** read-only inspection of server route, store incident recorder and client integrity sensor. No telemetry event was submitted.

## Finding RE-250 — authenticated clients can forge and repeatedly submit client-integrity warnings without a dedicated quota

### Evidence

- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b, lines 829–848:
  - route requires authentication, which is a positive control;
  - signal is accepted as any string and truncated to 80 characters;
  - details is accepted as any string and truncated to 300 characters;
  - category and severity are fixed to client_instrumentation_signal/warning;
  - recordSecurityIncident() is called with trackAnomaly:false;
  - no route-specific per-user/IP rate limiter, deduplication or signal allowlist is applied;
  - response returns recorded:true without checking durable audit persistence.
- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3, lines 5145–5265: recordSecurityIncident() stores the incident in the bounded security_incidents list and also records an audit event. The client telemetry route's trackAnomaly:false intentionally avoids automatic account isolation, but it does not replace a quota.
- src/lib/clientIntegrityGuard.ts blob 0ee095b99e225a239b333cdc043e0902899e15d9: the normal client sensor reports only once per signal per page installation and sends a fixed untrusted_script_injection signal with the parsed script origin. This client-side Set is not a server-side security control; an authenticated caller can invoke the endpoint directly.
- getClientIp() uses req.ip/socket address and explicitly avoids trusting raw X-Forwarded-For; this is a positive control, although no rate limiter currently consumes it.
- Client-supplied details are inserted into a security incident/audit detail string without the central redaction/structured schema from RE-237.

### Root cause

The endpoint assumes callers behave like the bundled client sensor. The server authenticates the caller and bounds individual strings, but does not validate the signal against a known enum, derive safe details itself, or rate-limit repeated submissions. The no-anomaly flag prevents telemetry from automatically isolating the caller but leaves a direct event-spam path.

### Impact

Any authenticated account can forge client-integrity warning events or repeatedly submit arbitrary detail text. This can mislead Owner review, consume bounded incident capacity, accelerate audit rollover/archive retention, and inject sensitive-looking or secret-like text into audit details. It does not directly grant privileges or trigger account isolation because severity/category are fixed and trackAnomaly is false. No event spam or actual secret injection was performed.

### Preferred remediation

1. Treat browser telemetry as untrusted corroborating evidence, never as authoritative proof of compromise or a trigger for automatic isolation/permission changes.
2. Replace free-form signal/details with a strict allowlist of signal codes and typed fields. Initially allow only untrusted_script_injection.
3. Client sends a candidate origin only; server parses it and stores normalized scheme/host/port after rejecting credentials, path, query, fragment and unsupported schemes. Do not accept arbitrary detail text.
4. Add a per-actor token bucket and a secondary per-source-IP quota, independent of anomaly isolation; suggested initial bounds: 5 events/minute and 50/day per actor, with a short dedupe window for identical signal+origin. Calibrate using observed legitimate traffic.
5. Keep trackAnomaly:false so telemetry cannot lock out users; rate-limit responses should be 429 and should not create another security incident for every rejected request.
6. Enforce a small route-specific JSON body limit and reject unknown fields, invalid UTF-8/control characters, malformed origin and oversized payloads.
7. Apply the RE-237 structured event/redaction pipeline before local audit, archive or Supabase projection.
8. Return recorded:true only when the required audit persistence outcome is confirmed; otherwise return a safe retryable failure and correlation ID (RE-160).
9. Keep the incident's source classification explicit: client_reported, unverified. Correlate with server-observed evidence before escalation.

### Alternative

If a dedicated rate limiter is not ready, accept at most one event per signal per authenticated actor per short time window using an atomic bounded in-memory counter, and discard duplicate events. This is temporary and not distributed across multiple processes; document that limitation.

## Verification

- Unauthenticated request returns 401; authenticated Owner and non-Owner can submit only allowlisted signals.
- Unknown signal, arbitrary details, credentials, URL query values, invalid schemes, malformed origins, extra fields and oversized body are rejected or normalized.
- Flood requests above per-actor/IP quota return 429 without creating additional audit records.
- Identical signal+origin deduplicates within TTL; different actors remain isolated.
- Telemetry remains warning/client_reported and never triggers anomaly isolation or permission changes.
- Sentinel secrets never appear in security_incidents, active audit logs, archive chunks, Supabase payloads or responses.
- Simulate persistence failure and assert endpoint does not claim durable recording.
- Confirm bounded incident list and audit archive retention remain intact under quota test.

## Cross-reference

- RE-237: free-form audit detail redaction; this endpoint is a concrete client-controlled source.
- RE-160: audit persistence false-success; telemetry response currently does not verify durable record outcome.
- RE-248: CSP absent; client sensor is not a preventive script execution control.

## Approval and status

**Owner approval required:** signal taxonomy, per-actor/IP quotas, deduplication window and whether client-reported telemetry may be retained in the audit archive.

**Status:** route and dataflow inspected; missing dedicated quota/allowlist confirmed; no event submitted; no code changes; remediation and alternative designed; no runtime tests; not independently verified.

**Exact next action:** Owner review of the telemetry signal allowlist and rate policy. After approval, add route tests with a mocked store and deterministic quota clock before enabling server-side enforcement.

## Supersession and reconciliation note

This file was created during a concurrent review of Cycle 163. The canonical, fuller Cycle 163 deliverable is docs/CLIENT_INTEGRITY_TELEMETRY_ABUSE_AUDIT.md (commit 0cd6189b7474b3b199366c0757c46eceb3a74341), which includes the additional finding that recordSecurityIncident() performs a second synchronous persistence pass after recordAudit(), causing write amplification. The canonical ledger references that deliverable and counts Cycle 163 once. This file is supplemental only, is not a second finding/cycle, and must not be used to increment the accepted cycle tally. Its extra emphasis on signal allowlisting, normalized origins and getClientIp() is compatible with the canonical remediation proposal.
