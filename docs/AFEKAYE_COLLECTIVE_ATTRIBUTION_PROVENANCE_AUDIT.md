# Recursive Earth — Cycle 129: AFEKAYE Collective Attribution and Evidence Provenance Audit

**Cycle:** 129  
**Main source baseline:** `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Source evidence:**
- `server/gemini.ts`, blob `49f6844a2bb2b8e225ec49905a7b709f557e7e63`, AFEKAYE prompt, single provider invocation and result construction
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`, `POST /api/afekaye/investigate` route around lines 1890–1945
- `src/components/AfekayeView.tsx`, blob `88d6491a4dd8f226865158bf1ccafe2f67a1511c`, collective source labels rendered around lines 371–380
- `src/types/recursiveEarth.ts`, blob `63d8080a99b1c85dc54f77008f1e11fa5ac2f216`, collective answer contributor contract

**Status:** Read-only provenance audit. No model/provider call, subsystem call, session mutation or source change occurred.

## Objective

Determine whether AFEKAYE's optional collective answer is supported by actual subsystem participation and traceable evidence, or whether the interface attributes perspectives to systems that were not invoked.

## RE-222 — Collective answer statically attributes subsystem contributors without invoking them

### Root cause and supporting evidence

1. The AFEKAYE route in `server.ts` calls `invokeAfekayeReasoning()` once and passes the collective-enabled boolean. The route does not orchestrate separate POSITIVE, NEGATIVE, BALANCE or WILL calls.
2. The inspected AFEKAYE function in `server/gemini.ts` builds one prompt that asks a single Gemini model to synthesize perspectives across POSITIVE, NEGATIVE, BALANCE and WILL. It performs one `ai.models.generateContent()` call in that function; no imports or invocations of those subsystem engines are present in this AFEKAYE execution path.
3. The returned `answer_2_collective.contributors` is set to the literal list `['AFEKAYE', 'POSITIVE', 'NEGATIVE', 'BALANCE', 'WILL']` whenever `enableCollective` is true. This list is not derived from actual subsystem results, invocation records, version identifiers or evidence.
4. The UI in `AfekayeView.tsx` renders the contributor array as a visible “Sources” attribution. An Owner can therefore reasonably interpret the labels as actual system participation or independent validation.
5. The Owner policy gate does correctly require both `allow_afekaye_collective_answer === true` and the per-request toggle. The defect is not unauthorized enablement; it is inaccurate provenance after the authorized toggle is enabled.

### Impact

A single model-generated synthesis can be presented as though several independent Recursive Earth subsystems contributed. This overstates independence, verification and evidence provenance, potentially causing the Owner to rely on a collective review that did not actually occur. No false-attribution session was generated or observed during this audit.

This finding is distinct from RE-221: RE-221 validates the shape of provider output; RE-222 validates the truthfulness of contributor provenance and claims of multi-system participation.

### Proposed technical solution

- Make contributor attribution evidence-derived, not hard-coded.
- Until real subsystem orchestration exists, label the output explicitly as **AFEKAYE-generated synthesis only** and set contributors to `['AFEKAYE']`; explain that POSITIVE/NEGATIVE/BALANCE/WILL perspectives are requested as reasoning prompts, not independent subsystem outputs.
- If actual collective operation is approved, create an orchestrator that invokes each authorized subsystem independently with explicit scope, capability checks, bounded inputs/outputs and failure isolation.
- Capture each successful subsystem result with subsystem identity, version/build, invocation ID, timestamp, scope, evidence references and validation status.
- Include only subsystems that actually returned a valid result. Distinguish unavailable, skipped, timed out, failed and successful participants.
- Do not label a synthesis “independently validated” unless independent evidence and validation criteria have actually been executed.
- Bind the rendered contributor list to verified invocation records, not a model-generated string or a static array.

### Alternative

Keep the existing single-model synthesis but rename it “AFEKAYE multi-perspective reasoning” and show a clear notice that the sibling-system viewpoints are simulated within one AFEKAYE model call and are not independent subsystem contributions. This is the least invasive truthful interim behavior.

### Dependencies and resources

- Owner decision on whether collective mode means genuine parallel subsystem calls or a clearly labeled single-model synthesis.
- If real orchestration is selected: authorized internal subsystem interfaces, capability and data-scope contracts, bounded execution/timeouts, result schemas, evidence provenance records and independent validation tests.
- No new external provider is required for the interim relabeling. Actual multi-agent orchestration may increase compute cost and requires explicit resource/cost approval.

### Security and data-preservation implications

- Preserve the existing Owner policy gate; do not enable collective mode by default or broaden access.
- Enforce each subsystem's own authorization and data scope; AFEKAYE's Owner authority must not silently grant access to another subsystem's restricted records or override its controls.
- Do not share prompts or results externally.
- Do not rewrite existing AFEKAYE sessions. Historical records should be marked as provenance-unverified in a read-only compatibility presentation if the Owner approves.
- No subsystem calls, provider calls, data writes, permission changes, database changes or deployment occurred during this audit.

### Implementation steps after approval

1. Decide and document the meaning of “collective” in the product contract.
2. Apply the truthful interim attribution or approve an actual orchestrator.
3. Define per-subsystem capability, context-minimization, input/output schema and failure rules.
4. Persist an immutable invocation/provenance record for each actual participant.
5. Derive UI source labels and validation status exclusively from those records.
6. Add tests for all-success, partial-success, failure, timeout, unauthorized subsystem, empty response and fabricated contributor-name cases.

### Testing and independent verification criteria

- Stub the AFEKAYE provider and all sibling subsystem interfaces; assert the contributor list exactly matches successful, authorized invocation records.
- With no sibling subsystem calls, the UI must show only AFEKAYE or the explicit “simulated perspectives, not independent contributions” notice.
- If one or more subsystem calls fail or time out, they must not appear as contributors; the result must state the partial/failed coverage.
- Unauthorized subsystem data must never be fetched merely because collective mode is toggled.
- Tampered/model-generated contributor names must be ignored in favor of server-generated invocation records.
- Independently inspect persisted session provenance and the rendered UI for accurate source labels.

**Approval:** Owner review required before cross-subsystem orchestration, additional data access, provider/resource use or persisted provenance-schema changes. Interim truthful relabeling also requires review because it changes the product's displayed semantics. No implementation authorized or attempted.  
**Exact next action:** Owner decides between truthful single-model labeling and genuine independently invoked subsystem orchestration; prepare the corresponding narrow patch and provenance tests.

## Cycle acceptance and preservation

This cycle produced a distinct, documented evidence-provenance defect with root cause, source evidence, solution, alternative, dependencies, security/data implications, implementation steps, verification criteria, approval status and exact next action. RE-222 is **identified, investigated and solution-designed; awaiting Owner approval; not implemented; not runtime-tested; not independently verified**. No source, session, provider, subsystem, financial, backup, database, permission, canonical-root or protected-descendant state changed.
