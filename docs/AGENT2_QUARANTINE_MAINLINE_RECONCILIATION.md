# Mainline reconciliation: legacy offline-outbox quarantine

Status: isolated prototype transplant for review; not production RECOIN/offline-queue integration.

## Provenance and scope

This branch starts directly from current main `334de7caccfa906218dd23c9cd58f4ea2849d126`. It carries only the quarantine implementation and a focused test file from the Agent 2 follow-on design. It intentionally does not import the historical PR #243/#245/#246/#247 branch stack or its unrelated RECOIN transfer POCs.

## Preserved contracts

- Existing request payload hashing remains the established `canonicalJson` contract.
- Strict descriptor-based JSON validation is isolated to untrusted legacy quarantine input.
- Proxy values are rejected before reflection.
- Accessors, symbols, sparse/extra array properties, cycles/shared references, non-plain objects, non-finite values, and negative zero are rejected.
- Stable source-row IDs are accepted only when complete, nonblank, and unique.
- Content-derived identity is deterministic for distinct rows, independent of batch order; indistinguishable duplicates without stable IDs fail closed.
- Legacy rows are quarantined without inventing an account grant or settling any RECOIN balance.

## Acceptance still required

1. Run the repository's exact-head test, TypeScript, and build workflows on this main-based branch.
2. Independently review the Proxy boundary and all replay/collision branches against the current production offline queue contract.
3. Confirm whether this remains a test-only POC or can be safely wired into an explicit, separately approved migration path.
4. No RECOIN ledger, balance, wallet, production migration, or queue mutation is authorized by this transplant.

## Relationship to historical PR stack

Historical chain: #243 -> #245 -> #246 -> #247. The historical head was 189 commits ahead and 75 behind current main at the last comparison. This branch deliberately replays only the scoped POC file and dedicated tests against current main, not the historical ancestry.
