# Recursive Earth — Cycle 128: AFEKAYE Structured Response Validation and Persistence Audit

**Cycle:** 128  
**Main source baseline:** `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Source evidence:**
- `server/gemini.ts`, blob `49f6844a2bb2b8e225ec49905a7b709f557e7e63`, AFEKAYE response parsing/normalization around lines 100–135
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`, AFEKAYE route and session persistence around lines 1890–1945
- `src/types/recursiveEarth.ts`, blob `63d8080a99b1c85dc54f77008f1e11fa5ac2f216`, `AfekayeStructuredAnalysis` interface
- `src/components/AfekayeView.tsx`, blob `88d6491a4dd8f226865158bf1ccafe2f67a1511c`, rendering assumptions around lines 347–480

**Status:** Read-only source and UI contract audit. No provider call, session mutation, source change or test execution occurred.

## Objective

Determine whether AFEKAYE provider output is validated against the complete runtime contract before it is returned to the UI and durably stored as a successful Owner investigation.

## RE-221 — AFEKAYE can persist structurally incomplete provider output as a successful session

### Root cause and supporting evidence

1. `server/gemini.ts` obtains provider text with `(response.text ?? '{}').trim()`. A missing/null response text therefore becomes the valid JSON string `{}`.
2. The result of `JSON.parse(rawText)` is asserted with a TypeScript type cast to `AfekayeStructuredAnalysis`. A type assertion is compile-time only; it does not validate runtime fields, nested objects, array shapes, element types or enum values.
3. The normalizer returns `rawParsed.computation_recommendation`, `comparative_solutions`, `identified_weaknesses`, `verification_checks`, `assumptions_and_limitations` and `implementation_plan` without checking that they exist or have the declared structure.
4. The route in `server.ts` persists the returned object using `store.addAfekayeSession(session)` and returns HTTP 201 without a second runtime validation gate.
5. The UI in `AfekayeView.tsx` dereferences `computation_recommendation.recommended_paradigm` and calls `.map()` on `comparative_solutions`, `identified_weaknesses`, `verification_checks`, `assumptions_and_limitations` and `implementation_plan`. A stored incomplete record can therefore break the analysis view when opened.
6. The provider request includes a JSON response schema with required properties. This is a useful upstream constraint, but it is not a substitute for validating the actual returned value before treating it as trusted application data.
7. The inspected test suite has no mocked-provider tests for null/empty text, malformed JSON, missing nested properties, invalid array members or the no-persistence-on-invalid-output rule.

### Impact

A provider refusal, empty response, SDK behavior change, schema drift or malformed response could be stored and reported as a successful investigation even though required analysis content is absent. Opening that session can cause rendering errors, and incomplete records can contaminate the Owner's durable AFEKAYE history. A malformed JSON string currently throws during parsing and is caught by the route, but the empty-object fallback and parseable partial objects bypass that failure path.

This finding is distinct from RE-220: RE-220 governs incoming prompt/resource limits; RE-221 governs trust validation of the provider's returned structured data.

### Proposed technical solution

- Treat provider output as `unknown`, never as a trusted `AfekayeStructuredAnalysis` merely because it parsed or was requested with a schema.
- Remove the silent `'{}'` success fallback. Missing/empty text must produce a typed provider-output error.
- Add a server-side runtime schema validator for every required top-level field, nested object, array, array element and allowed computation paradigm.
- Enforce bounded string lengths, array counts and total serialized output size to prevent oversized records.
- Validate cross-field conditions, including collective-answer enablement and contributors, before normalization.
- In the route, validate the fully normalized analysis again immediately before persistence. Only a valid analysis may create a session or return HTTP 201.
- On validation failure, return a safe 502/503 response, record a redacted diagnostic event, and persist no partial session.
- Add defensive UI handling for legacy or malformed stored sessions so one bad record cannot crash the entire AFEKAYE view. Show a clear invalid/incomplete-record notice rather than assuming every historical record is valid.

### Alternative

Persist provider output first into a separate quarantined, non-success state with a validation status and explicit Owner review/retry workflow. This is more complex and must not label the record as a completed analysis or expose unsafe partial structures.

### Dependencies and resources

- A runtime schema library already present in the project, or a small audited validator if no suitable dependency exists.
- A versioned AFEKAYE response contract and compatibility policy for historical sessions.
- Mocked provider adapter or injectable response seam for deterministic tests.
- No external service, database or migration is required for an initial validation boundary, but any persisted session schema change requires Owner review.

### Security and data-preservation implications

- Keep AFEKAYE routes Owner-only and preserve current authentication/authorization.
- Never persist incomplete output as a successful session.
- Do not delete or rewrite existing sessions. Legacy-session UI handling must be read-only.
- Avoid logging raw prompts, complete provider output, secrets or private ecosystem context.
- No provider call, source change, session change, database operation, backup operation or permission change occurred during this audit.

### Implementation steps after approval

1. Define the exact runtime response schema and compatibility behavior for existing stored sessions.
2. Add fail-closed parsing and validation in `server/gemini.ts`.
3. Add a final route-level validation gate immediately before `addAfekayeSession`.
4. Add safe UI handling for invalid legacy sessions.
5. Add a deterministic mock-provider test suite covering missing, empty, malformed and structurally invalid responses.
6. Independently verify that invalid provider output results in no session write, no HTTP 201 and no UI crash.

### Testing and independent verification criteria

- Null, undefined and empty provider text must fail closed; it must never be converted to a successful empty analysis.
- Malformed JSON, primitive JSON, empty object, missing required field, wrong nested type, invalid enum and malformed array elements must all be rejected.
- Valid minimal and valid full-schema fixtures must pass.
- When collective synthesis is disabled, output must not claim active contributors or synthesize unauthorized collective content.
- Mock route tests must prove invalid output causes zero session writes and a non-success HTTP status.
- UI tests must prove invalid legacy records show a controlled notice and do not crash rendering.
- Verify valid sessions retain all required fields and that existing session bytes remain unchanged during the read-only compatibility path.

**Approval:** Owner review required before changing provider handling, persisted session contract or UI compatibility behavior. No implementation authorized or attempted.  
**Exact next action:** approve a versioned runtime schema and fail-closed behavior; then prepare the narrow validation patch and mocked-provider regression tests.

## Cycle acceptance and preservation

This cycle produced a distinct, documented provider-output integrity finding with root cause, evidence, solution, alternative, dependencies, security/data implications, implementation steps, verification criteria, approval status and exact next action. RE-221 is **identified, investigated and solution-designed; awaiting Owner approval; not implemented; not runtime-tested; not independently verified**. No source, session, provider, financial, backup, database, permission, canonical-root or protected-descendant state changed.
