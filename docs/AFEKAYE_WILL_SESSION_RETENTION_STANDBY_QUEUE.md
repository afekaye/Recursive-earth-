# Recursive Earth — AFEKAYE/WILL Session Retention and Durable Standby Queue Design

**Cycle:** 72  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only session audit and proposed queue contract. No background job or session change enabled.

## 1. Session persistence evidence

- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`:
  - `addAfekayeSession()` appends to `afekaye_sessions` and calls `persistToDisk()` (around line 3623); no explicit retention cap was found in this method.
  - `addWillSession()` prepends to `will_sessions`, truncates the array to 100, then calls `persistToDisk()` (around line 6453).
  - Both use the shared void persistence contract covered by RE-073; they do not receive a durable commit receipt.
  - `listWillSessions(user)` returns all to Owner and only the caller's sessions to other authorized users.
- `src/types/recursiveEarth.ts` blob `63d8080a99b1c85dc54f77008f1e11fa5ac2f216`: session types define stored interaction records; retention and long-term memory semantics are not equivalent to the proposed standby job queue.
- AFEKAYE session list/investigation routes remain Owner-only; WILL remains explicit per-user permission.

## 2. Retention findings

### RE-077 — WILL session history is capped at 100 with no archive counterpart found
**Root cause/evidence:** addWillSession() slices the stored array to 100 entries. No WILL-specific archive/index was found in the inspected store path.

**Impact:** sessions older than the most recent 100 are removed from the active state. This may be an intentional recent-history policy, but it is not a permanent conversation archive or dependable long-term learning record.

**Solution:** separate recent UI history from user-approved long-term memory. Define retention classes (ephemeral, recent, user-pinned, Owner-required audit) and explicit expiry/export/clear controls. If long-term retention is approved, archive with stable IDs and access controls; never silently treat recent history as permanent memory.

**Alternative:** retain only 100 sessions by policy, but make the limit and expiry clear to users and do not use removed content as if it remains available.

**Dependencies/security/data:** Owner retention policy, user consent, privacy controls, encrypted archive and retention/expiry mechanism.

**Verification:** create >100 sessions; prove exact behavior for recent/pinned/expired records, restart and archive/restore; verify user isolation and deletion/expiry policy.

**Approval:** retention and data storage policy require Owner review. No change made.  
**Exact next action:** decide whether WILL history is intentionally recent-only or should have a separate user-approved archive.

### RE-078 — AFEKAYE session history has no visible retention ceiling in the inspected append path
**Root cause/evidence:** addAfekayeSession() appends sessions and persists without a corresponding slice/archival mechanism in the inspected method.

**Impact:** unbounded session growth can increase memory use, state-file size, backup duration and restore cost. This is a capacity/retention risk, not evidence of current resource exhaustion.

**Solution:** define an Owner-only retention policy, with separate recent sessions, pinned investigations and verifiable archive. Apply capacity monitoring and safe archival; do not silently delete investigation history.

**Alternative:** enforce a documented maximum recent-view window while retaining a separate immutable archive.

**Dependencies/security/data:** session classification, archive format, capacity metrics, encryption and access controls.

**Verification:** simulate long-running session volume in isolated fixtures; measure memory/state/backup growth; verify archive integrity, restore and Owner-only visibility.

**Approval:** Owner policy and retention implementation require review. No change made.  
**Exact next action:** define AFEKAYE retention classes and capacity thresholds before adding background standby.

## 3. Durable standby job queue contract

The standby engine must not use the session array itself as a scheduler. Proposed separate job record:
- stable `job_id`, per-user owner/actor, job type (joke, discovery, digest, readiness check);
- explicit consent/settings version and authorized context scope;
- priority, created_at, not_before, expiry and quiet-hours decision;
- status: pending, claimed, running, completed, failed, cancelled, needs_review;
- lease owner, lease expiry and monotonic fencing epoch;
- attempt count, idempotency key and input hash;
- result reference/hash, safety classification and completion receipt.

### Execution protocol
1. Verify user opt-in and current consent/settings version.
2. Check per-user access and context scopes server-side.
3. Claim a job with a lease and fencing epoch; only one worker may own it.
4. Yield to critical recovery, security and financial workloads.
5. Generate a result without background microphone capture or unrestricted context access.
6. Persist result and completion receipt atomically; retries return the same result.
7. On crash, reclaim only after lease expiry and verify prior commit by job ID before re-execution.
8. Allow pause, mute, hide, undo and user-requested deletion/expiry according to retention policy.
9. Keep AFEKAYE Owner-only and WILL per-user; no job can change permissions, spend RECOIN, deploy, share externally or perform destructive actions.

### Verification
- concurrent workers cannot claim the same job;
- stale lease holder is fenced;
- duplicate retries do not create duplicate messages;
- opt-out/quiet hours/pause suppress execution;
- user A cannot read user B's jobs/results;
- AFEKAYE jobs cannot run under non-Owner identity;
- offline queue and restart preserve pending jobs;
- background execution never opens microphone or accesses unapproved data;
- job scheduler yields to critical tasks and respects quotas.

## 4. Cycle acceptance and preservation

Read-only source inspection and design. No sessions were created/deleted, no background tasks enabled, no microphone use, no data/permission/database/backup changes, no tests run.

RE-077 and RE-078 have root cause, evidence, alternatives, dependencies, security/data implications, verification criteria, approval status and exact next action. The standby queue is a proposed architecture, not implemented capability.

**Next cycle:** Cycle 73 — review the full existing privacy, consent, data export and user deletion capabilities relevant to standby/session retention; identify any missing safeguards before implementation.
