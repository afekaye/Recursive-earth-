# Descendant Policy Mutation Atomicity, Persistence and Seal-Refresh Audit

**Cycle:** 197  
**Scope:** descendant policy/version mutation commit ordering, persistence result handling, seal refresh, audit ordering, and cloud-sync boundary.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source/test inspection.  
**Method:** inspected `server/store.ts`, `server/ipProtection.ts`, `server/supabaseSync.ts`, relevant `server.ts` routes, and existing descendant/offline tests. No policy/version was changed, no persistence fault was injected, no state file or backup was opened, and no database/production operation occurred.

## Positive controls confirmed

- `persistToDisk()` writes primary and last-good state through `atomicWriteFile()` and records a `lastPersistError` on write failure.
- Corruption-blocked persistence refuses writes unless the explicit restore-commit option is present.
- Offline batch reconciliation snapshots in-memory state and explicitly rolls back when its final persistence attempt reports `lastPersistError`.
- Descendant creation/evolution use `pushAuditNoPersist()` to include the success audit event in their state write rather than separately persisting the audit first.
- The typed Supabase adapter keeps cloud writes disabled; `syncDescendantToSupabase()` explicitly excludes descendants under the current Owner preservation boundary.

These controls do not make direct synchronous descendant mutation methods report persistence failure to their API callers.

## Finding RE-312 — descendant policy/version mutation can report success after durable persistence failed

**Root cause/evidence:** `persistToDisk()` returns `void`; it catches write errors, sets `lastPersistError`, and returns without throwing. It also returns early when persistence is blocked by unrecovered corruption. `updateDescendantPolicy()` mutates the descendant and in-memory seal, calls `recordAudit()` (which invokes `persistToDisk()`), then invokes `persistToDisk()` again and returns `{ ok: true }` without checking the result. `evolveDescendantVersion()` similarly mutates version/history/seal, appends an audit event with `pushAuditNoPersist()`, calls `persistToDisk()`, and returns success without checking `lastPersistError`. The corresponding HTTP routes return success whenever the store result is `ok`.

**Impact:** if both policy-update writes fail, or persistence is blocked by corruption protection, the in-memory descendant can appear updated and the API can report success even though the new policy/version is not durable. A process restart can restore the prior persisted state. This creates false confirmation for access-control changes and version releases. No failure was injected; the behavior is established by the inspected call paths.

**Preferred solution:** make the persistence boundary return a typed commit result (committed, blocked, failed, rollback-failed) with the exact error. Stage the candidate descendant, seal envelope, and audit event without mutating authoritative in-memory state; persist the complete candidate atomically; publish it to memory and report success only after verified commit. On failure, restore the previous in-memory object and seal, retain a durable/observable failure receipt where possible, and do not issue success. Apply the same transaction helper to policy and version mutations.

**Alternative:** minimally capture the pre-mutation descendant and seal, call a result-returning persistence method, and restore both on any failure; return a 503/409 failure rather than success. This is narrower but still needs careful audit-event and crash-order testing.

**Dependencies/resources:** Owner approval for source changes; verified atomic state-write contract; typed persistence result; isolated write-failure and corruption-blocked fixtures; API status contract and UI handling.

**Security/data implications:** fail closed for policy relaxation and version release when durability is unknown. Preserve the prior committed policy/version and all audit history. Do not use cloud sync as a substitute for local durable commit; descendant cloud writes are explicitly excluded and remain disabled.

**Verification criteria:** in an isolated temp store, inject primary-write, last-good-write, and corruption-blocked outcomes for policy and version mutations; assert API/store reports failure, memory and seal revert to the prior state, no success audit is committed, and restart loads the prior state. On successful writes, assert primary/last-good read-back and audit record match the new policy/version. Verify no descendant cloud write occurs.

**Status:** inspected; false-success path confirmed statically; preferred/alternative remedies designed; no fault-injection/runtime test; not independently verified; Owner approval required.

## Finding RE-313 — policy update performs redundant full-state persistence

**Root cause/evidence:** `updateDescendantPolicy()` calls `recordAudit()` after changing the descendant and seal. `recordAudit()` already appends the audit entry, enforces audit retention and calls `persistToDisk()`. The method then immediately calls `persistToDisk()` again on the same state before returning. The first write already includes the policy mutation and audit entry. Unlike `evolveDescendantVersion()`, which uses `pushAuditNoPersist()` followed by one persistence call, the policy path duplicates the full-state serialization and primary/last-good writes.

**Impact:** every successful descendant policy change performs a redundant full-state write pair, increasing synchronous I/O and latency. This is especially wasteful as the JSON state grows. The duplicate second attempt also complicates interpretation of `lastPersistError` and can obscure whether the first write committed.

**Preferred solution:** use the same staged mutation pattern as the one-commit design: append the audit entry without persisting, then commit the candidate state exactly once and verify the result. Do not simply delete a call until RE-312's persistence-result contract and rollback semantics are implemented.

**Alternative:** after adding an explicit commit result, remove the second persistence call if tests prove the first commit already durably includes descendant, seal representation and audit event.

**Dependencies/resources:** Owner approval; shared transaction helper; instrumentation for persistence call count and serialized bytes; regression tests for audit retention and rollback.

**Security/data implications:** fewer writes reduce I/O pressure without reducing audit coverage or changing policy semantics. No existing state or history changed.

**Verification criteria:** instrument isolated store and assert exactly one verified commit for a successful policy update; assert exactly one failure receipt for injected failure; verify audit event and policy are committed together; run normal policy, export, visibility, archive-overflow and restart regressions.

**Status:** inspected; duplicate write path confirmed statically; remedy designed; no runtime instrumentation/test; not independently verified; Owner approval required.

## Revalidation — seal durability and cloud boundary

- **RE-306/307:** in-memory-only descendant seal lifecycle and incomplete canonical digest coverage remain open from Cycle 195; not recounted. The current mutation methods refresh the in-memory seal, but the seal itself is not durably stored as an independent signed envelope.
- **Cloud boundary:** `server/supabaseSync.ts` sets `CLOUD_SYNC_ENABLED = false`; `syncDescendantToSupabase()` returns false because descendant/root registry synchronization is excluded. This is a positive preservation control, not a production sync test.
- Existing offline batch rollback handling is stronger than the direct synchronous mutation paths; it does not prove direct policy/evolution methods are safe.

## Test coverage and limitations

- Inspected `tests/roleCapabilityAccess.test.ts` for restricted creator mutation and strict permission normalization; no direct policy/evolution persistence-failure injection was found in the inspected test.
- Inspected `tests/offlineSyncPersistence.test.ts`; it does not exercise direct `updateDescendantPolicy()` or `evolveDescendantVersion()` failure semantics.
- No local tests were run: only read-only GitHub repository access was available. No persistence failure was simulated.

## Remediation register and acceptance

- **RE-312:** direct policy/version mutation can return success after failed/blocked persistence; typed commit result, staged atomic mutation and rollback solution designed; Owner approval required.
- **RE-313:** policy update duplicates full-state persistence through `recordAudit()` plus explicit persist; one-commit candidate transaction designed; Owner approval required.
- RE-306/307 remain open and are revalidated, not duplicated.
- No source/state/seal/policy/version/backup/database/Supabase/production change occurred.
- **Next task:** Cycle 198 — read-only audit of descendant version-history and metadata input bounds, untrusted text/array growth, generation/lineage depth, and backup/state amplification. Do not submit oversized input or modify descendants.

**Meaningful-cycle result:** two distinct persistence-integrity/performance findings with root causes, source evidence, preferred/alternative remedies, dependencies, security/data implications, Owner approval status and measurable verification criteria.

**Cycle acceptance:** accepted as a read-only audit deliverable. No issue is represented as fixed; no runtime test or independent verification is claimed.
