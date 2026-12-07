# Recursive Earth — Express Error-Boundary CI Coverage Audit

**Cycle:** 153  
**Main baseline:** `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Documentation branch:** `docs/recursive-earth-500-cycle-ledger-2026-12-06`  
**Scope:** read-only review of test scripts, CI workflows and the existing isolated Express 4 async-handler implementation. No source code, workflow, dependency, deployment or runtime state changed.

## 1. Finding

**RE-240 — Express async/error-boundary behavior is not covered by the current main-branch CI suite.**

This is a distinct verification gap associated with RE-239. Cycle 152 established that main has no shared Express 4 async wrapper or final four-argument error middleware. This cycle checked whether CI would detect regressions in those behaviors and whether an existing implementation can be reused.

## 2. Evidence

- `package.json`, blob `29de41aeaaea5486b4556ac03e3149f699bc618f`: Express is `4.21.2`. The main `test` script runs the existing persistence, authorization, desktop, offline-sync and hardening tests. It does not include `tests/expressAsyncHandler.test.ts` or a server HTTP error-boundary suite. No Supertest dependency is declared.
- `.github/workflows/ci.yml`, blob `4dbac2b40e01ab6639ba6c7f0529cc894531a61c`: pull requests and pushes to main / the named repair branch run `bun run test`, `bun run lint`, `bun run typecheck:server` and `bun run build`. There is no separately named async-error, parser-error or safe-error-response test job.
- `.github/workflows/recursive-earth-verify.yml`, blob `5026d7d86d7627207921060e0cdc8c2b5625595f`: runs regression tests, TypeScript validation and production build; it does not add a dedicated HTTP error-boundary test suite.
- `tests/offlineSyncPersistence.test.ts`, blob `8d398eaf53339da1e6b9b3563e7e0835b6cf1dea`, tests browser-storage unavailability and queue ordering. `ws1_ws2_hardening.test.ts`, blob `7cf1b90aea6643c3f66468e8c3c8f52ebb370eb8`, includes store-level offline reconciliation and persistence-failure cases. These do not instantiate the Express app or assert async route rejection / parser-error responses.
- Main `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`, has no imported async-handler wrapper and no final four-argument error middleware in the inspected route/middleware pipeline. Main's server TypeScript checks and Vite build cannot prove Express runtime error forwarding or safe HTTP response behavior.
- A reusable candidate exists on the separate branch `hardening/identity-session-boundary` (branch head `10257a9be088905968bbc89062aea0d87f4677ce`):
  - `server/asyncHandler.ts`, blob `7e509d3f0fba0daff3849b44d9673fedd9ff1675`, forwards rejected promises and synchronous throws through `next(error)`.
  - `tests/expressAsyncHandler.test.ts`, blob `5d4d8474865248997c592a4366780342e6c951db`, tests those two forwarding behaviors.
  - That branch's `package.json`, blob `bbc15374d6e14306a6e20c951d8dea5f95c95f9b`, includes the helper test in `bun run test`.
  - The candidate branch still has no final centralized four-argument error middleware or parser-error JSON mapping in the inspected `server.ts`. The helper test is unit-level; it does not prove every route/middleware is wrapped or that HTTP responses are sanitized.
- The candidate branch is separate from main; no merge or production integration was performed. The main workflows remain the authoritative current CI configuration for main.

## 3. Root cause and impact

The main test suite is weighted toward store/domain and client utility tests. It does not exercise Express 4's asynchronous request boundary, parser failures, or the public error-response contract. Therefore a rejected async handler can regress without a targeted test failing, and the RE-239 availability/disclosure risks are not guarded by an HTTP-level regression suite.

No crash, rejected production request, stack disclosure or secret disclosure was triggered or observed. This is a coverage gap, not evidence of an incident.

## 4. Preferred resolution

After Owner approval for the source/API boundary change:

1. Review and port the small `asyncHandler` helper and its two existing tests from `hardening/identity-session-boundary`; do not merge the entire branch blindly.
2. Inventory every async route and async middleware in the main server and ensure all rejected promises are forwarded. Include `requireAuth`, not just route handlers.
3. Add a final four-argument Express error middleware after routes and before terminal static/fallback handling as appropriate. Normalize malformed JSON, oversized payloads, aborted requests, unknown thrown values and unexpected failures into stable safe JSON envelopes with correlation IDs.
4. Keep detailed diagnostics out of public responses; only allowlisted, centrally redacted metadata may enter restricted logs/audit records.
5. Add HTTP-level tests using the existing Node test runner and an isolated Express app/server. Avoid adding a dependency unless separately justified and approved.

## 5. Alternative if the complete boundary cannot be approved yet

Port only the helper and its unit tests into an isolated branch, wrap the known async routes/middleware, and keep the application unavailable for a production release until a final safe error middleware and parser-error contract are implemented and tested. This narrows the unhandled-rejection risk but does not close the full RE-239 issue.

## 6. Measurable acceptance criteria

- Every async Express route and middleware is covered by a route inventory and is wrapped or otherwise safely forwards rejections.
- Tests prove rejected promises and synchronous throws reach the error boundary; the process remains alive.
- HTTP tests cover malformed JSON, payload-too-large, aborted requests, unknown errors, rejected promises, and response-already-sent cases.
- Responses contain stable status/code/correlation ID and no stack, filesystem path, raw provider message, request body, cookie, token or sentinel secret.
- Authenticated and Owner-only route behavior remains unchanged; unauthorized requests remain denied.
- CI executes the helper, middleware and HTTP error-contract tests on pull requests and main pushes, in addition to existing typecheck/build checks.
- Exact CI head SHA and all test results are recorded. A passing helper unit test alone is not acceptance of the full error boundary.

## 7. Approval and status

**Status:** identified; evidence inspected; preferred fix and constrained alternative documented; existing branch implementation identified for reuse; no source/workflow/dependency changes; no tests/build/runtime requests executed in this audit; not independently verified.

**Approval required:** Owner approval for server error middleware, public error schema, diagnostic/logging policy and source integration. No deployment is authorized.

**Cross-reference:** RE-239 is the underlying Express async/error-boundary weakness. RE-240 records the separate CI/test coverage gap; it does not duplicate or close RE-239.

**Exact next action:** review the reusable helper/test candidate and approve a narrowly scoped source proposal that includes complete route wrapping plus the missing final error middleware and parser-error tests.
