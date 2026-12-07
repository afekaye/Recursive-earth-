# Recursive Earth — Primary / Last-Good Two-File Commit and Failure Audit

**Cycle:** 87  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only persistence review. No state writes or failure injection performed.

## 1. Evidence
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`: `persistToDisk()` around lines 2570–2604.
- Shared `atomicWriteFile()` is in `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`.

## 2. Current commit ordering

The inspected persistence method:
1. serializes the target state;
2. writes/replaces the primary state file;
3. unless skipLastGood is set, writes/replaces .last-good;
4. only after both return does it update lastPersistAt and clear lastPersistError.

Any error in either write enters one catch block, sets lastPersistError, appends a PERSISTENCE_WRITE_FAILED event to in-memory state with pushAuditNoPersist, logs to console and returns normally. It does not distinguish which file failed or return a typed commit outcome.

## 3. RE-102 — Primary commit and last-good shadow update are not one transaction

### Root cause and evidence
The primary and .last-good files are replaced sequentially. If primary write succeeds and .last-good write fails, the primary contains the new state but .last-good remains stale. The catch reports a generic persistence error without identifying that the primary may already be committed. If primary write fails, in-memory state has already been mutated by most callers and is not automatically restored.

### Impact
- A primary success + last-good failure is a committed-but-degraded state, not an all-or-nothing failure.
- A later primary corruption may force recovery from stale .last-good and lose changes that had previously been written to primary.
- Callers cannot distinguish committed, committed-degraded and not-committed, compounding RE-073.
- If primary write fails, in-memory state may still reflect an uncommitted candidate until caller-specific handling occurs.

### Solution
Define explicit primary authority and a journaled commit protocol:
1. build/validate candidate state without publishing it;
2. write a versioned transaction journal containing candidate hash, previous hash, target version and commit intent;
3. write primary candidate and verify read-back/hash;
4. write a durable commit marker/receipt;
5. update .last-good as a secondary recovery copy;
6. if primary commit is proven but .last-good fails, return committed_degraded, mark redundancy stale, alert and block or constrain further high-risk writes until repaired according to policy;
7. if primary commit fails before durable commit marker, retain previous authoritative state and return not_committed;
8. recover deterministically from journal on restart.

A single-file envelope with atomic replacement plus append-only journal may be simpler than treating two independent files as one transaction.

### Alternative
Use a transactional database for authoritative state and treat .last-good as a verified export/checkpoint, not a second half of the commit. Requires separate approval.

### Dependencies/security/data
Typed PersistenceOutcome, candidate-state mutation wrapper, RE-101 durability adapter, journal format, stale redundancy health status and crash-recovery protocol. Preserve exact previous bytes and all backups.

### Verification
Inject failure before primary write, during write, after primary rename, during read-back, before commit marker, during .last-good write, and after commit before response. Prove correct outcome classification, no false success, no uncommitted in-memory state, and deterministic restart recovery. Verify last-good stale state is visibly degraded and not silently treated as current.

**Approval:** production persistence/journal format changes require explicit Owner approval. No change made.  
**Exact next action:** design a single authoritative commit state machine and journal record format before source changes.

## 4. RE-103 — Persistence failure audit evidence is only appended in memory

### Root cause and evidence
In persistToDisk() catch, PERSISTENCE_WRITE_FAILED is added using pushAuditNoPersist(this.state, ...) and is not persisted to an independent durable failure log. lastPersistError is also process memory. Console output is the only other direct signal in the inspected method.

### Impact
After restart, the failed-write event and lastPersistError may be lost. The Owner may not be able to reconstruct which mutation failed, which file phase failed, or whether primary state had committed. This weakens incident response and data-recovery diagnostics.

### Solution
Use an independent append-only persistence-attempt journal with minimal metadata: attempt ID, operation category, candidate hash, phase, primary/last-good outcome, error code, commit status and recovery result. Do not include secrets or raw state. If the journal cannot be written, expose a critical degraded health state and host-level alert; never claim durable audit evidence.

### Alternative
Emit structured logs to an approved external log sink with durable buffering, plus a local append-only journal. External logging requires Owner approval and must not expose private state.

### Dependencies/security/data
RE-060/073 typed persistence, RE-101 durability adapter, audit retention/archive (RE-088/089) and Owner UI health reporting (RE-090).

### Verification
Inject write failures at every phase; restart; confirm attempt record survives or system clearly reports that durable failure logging is unavailable. Verify no password, token, passphrase, raw state or private payload is recorded.

**Approval:** source/logging changes and any external log sink require Owner approval. No change made.  
**Exact next action:** include persistence-attempt journal in the candidate commit state machine and test plan.

## 5. Cycle acceptance and preservation

Read-only source review only. No production state file, .last-good, backup, restore, process, database, permission or secret was touched. No tests run; no source/data changes.

RE-102 and RE-103 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. No issue is marked fixed.

**Next cycle:** Cycle 88 — build an isolated journaled two-file commit simulator and inject failures at every commit phase; verify outcome classification and recovery behavior.
