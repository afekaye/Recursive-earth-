# Recursive Earth — Cycle 127: AFEKAYE Request Budget and Input Boundary Audit

**Cycle:** 127  
**Main source baseline:** `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Source evidence:**  
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`, JSON parser around line 261 and AFEKAYE investigation route around line 1890  
- `server/gemini.ts`, blob `49f6844a2bb2b8e225ec49905a7b709f557e7e63`, AFEKAYE prompt construction and generateContent call around lines 54–80  
- `src/components/AfekayeView.tsx`, blob `88d6491a4dd8f226865158bf1ccafe2f67a1511c`, investigation submit handler around line 129  
- `tests/roleCapabilityAccess.test.ts`, blob `a765696e8cd3e89ad9082d40eb7bb6f4d08d0bb9`, inspected for AFEKAYE route coverage

**Status:** Read-only audit. No AI request was submitted, no provider usage was incurred, and no user/session data or source code was changed.

## Objective

Trace Owner-only AFEKAYE investigation request size from HTTP parsing through route validation, prompt construction, provider invocation, and persistence. Determine whether the endpoint has a defensible request budget and tests for oversized input.

## RE-220 — AFEKAYE investigation accepts extremely large prompts without a route-specific input budget

### Root cause and supporting evidence

1. The shared Express JSON parser is configured with a global `10mb` request-body limit in `server.ts` around line 261. This is a broad transport ceiling, not an AFEKAYE-specific query budget.
2. The Owner-only `POST /api/afekaye/investigate` route in `server.ts` around line 1890 checks only that `query` is a string with at least eight trimmed characters. It does not impose a maximum query length, reject excessive sector-focus or voice-language strings, or enforce a per-request token budget.
3. The route passes the entire trimmed query to `invokeAfekayeReasoning()`.
4. `server/gemini.ts` around lines 54–80 interpolates the complete query, sector focus, voice language and ecosystem context into the provider prompt and invokes `gemini-4-hydrogen` with HIGH thinking. No explicit request-token budget, concurrency limit, per-Owner rate limit, or request timeout is configured in the inspected call.
5. `AfekayeView.tsx` submits the query without a client-side maximum. A client-only limit would not be a security boundary in any case.
6. The inspected `tests/roleCapabilityAccess.test.ts` has no direct AFEKAYE investigation route test or oversized-input test. The route is Owner-only, which is an important access control but does not bound accidental oversized requests or misuse of a compromised Owner session.

### Impact

A very large request that remains below the shared 10 MB parser limit can be accepted and forwarded to the AI provider. This can cause unexpectedly high provider-token consumption, long-running requests, memory pressure, latency and service contention. The query is also stored in the AFEKAYE session record after a successful response, so oversized requests can amplify durable state growth. This is a potential resource-exhaustion/cost-control weakness; no oversized request, outage, provider charge or incident was observed.

This finding is distinct from RE-078 (unbounded AFEKAYE session retention): RE-220 concerns admission control and provider invocation for each request, not the long-term retention policy.

### Proposed technical solution

- Define an Owner-approved AFEKAYE request contract with a server-enforced maximum query length and separate short limits for `sector_focus` and `voice_language`.
- Choose the maximum from the provider's actual model context/token constraints and a deliberate operational budget; do not silently truncate a user's investigation.
- Reject invalid or oversized input with HTTP 413/400 before constructing ecosystem context, invoking Gemini, or persisting a session.
- Add a bounded provider output-token setting and response-shape/size validation so output cannot create an unbounded stored record.
- Add Owner-scoped request concurrency and rate limits, bounded provider timeout/abort behavior, and explicit error handling that does not persist a partial or malformed session.
- Keep all limits server-side; mirror them in the UI only to improve feedback.
- Record safe aggregate counters for rejected oversized requests and provider timeouts without logging full prompts or sensitive content.

### Alternative

If large investigations are a core requirement, implement an explicit chunked research workflow: Owner-approved chunks, bounded per-chunk token budgets, durable job IDs, cancellation, resumability and a final synthesis step. This is preferable to accepting a single multi-megabyte prompt. It must not activate background processing or incur provider costs without the relevant Owner-approved controls.

### Dependencies and resources

- Confirm the selected Gemini model's context and output-token limits and current SDK support for timeout/abort and token-budget fields.
- Owner decision on acceptable maximum prompt size, concurrency, rate limits, retention interaction and provider-cost ceiling.
- Server-side request schema/validator, rate-limit storage that works with the current deployment model, bounded provider call and focused route tests.
- No new external service or database is required for a first local bounded implementation, but distributed deployments would need a shared rate-limit mechanism.

### Security and data-preservation implications

- Preserve Owner-only `requireAuth` and `requireOwner` middleware; do not weaken or replace it.
- Reject before any provider invocation or session write. Do not truncate and continue.
- Do not log raw prompt text, API keys, or full provider errors.
- Do not delete, rewrite, or migrate existing AFEKAYE sessions as part of this correction.
- No provider call, external sharing, production configuration, database, permission or data change occurred during this audit.

### Implementation steps after approval

1. Agree the query, metadata, token, concurrency and timeout limits with the Owner.
2. Add one server-side AFEKAYE request schema and use it before building context or invoking the provider.
3. Add bounded provider output settings and validate the returned structured object before persistence.
4. Add rate/concurrency and cancellation controls with a safe failure path.
5. Add UI guidance that mirrors server limits without being treated as enforcement.
6. Add tests proving rejected requests do not invoke the provider, create sessions, mutate state or expose prompt contents in logs.

### Testing and independent verification criteria

- Boundary tests at empty, minimum, maximum, maximum+1 and multibyte Unicode lengths.
- Reject non-string query, arrays/objects, oversized sector focus, oversized voice language and malformed request bodies.
- Use a mocked provider to assert oversized requests cause zero provider calls and zero session writes.
- Verify allowed maximum-size request respects configured token budget and timeout.
- Simulate provider timeout, cancellation, malformed JSON, schema-invalid output and oversized output; assert no partial session is persisted.
- Test rate-limit and concurrent-request behavior for the Owner without affecting unrelated Owner routes.
- Inspect logs and audit events to ensure prompt content and secrets are not recorded.
- Independently compare pre/post state bytes for rejected requests and confirm existing sessions remain unchanged.

**Approval:** Owner review required before changing AI request limits, provider-call behavior, cost controls, or session persistence. No implementation authorized or attempted.  
**Exact next action:** confirm the acceptable AFEKAYE maximum prompt/token budget and provider cost/concurrency policy; then prepare a narrow review diff and isolated mocked-provider test suite.

## Cycle acceptance and preservation

This cycle produced a distinct read-only audit and a complete remediation path for RE-220. The issue is **identified, investigated and solution-designed; awaiting Owner approval; not implemented; not runtime-tested; not independently verified**. No source files, provider requests, sessions, financial state, backups, databases, permissions, canonical roots or protected descendants were changed.
