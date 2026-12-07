# Recursive Earth — AFEKAYE / WILL Access and Standby Readiness Review

**Cycle:** 71  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source review and standby requirements mapping. No background jobs or microphone capture enabled.

## 1. Access-boundary evidence

- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`:
  - GET `/api/afekaye/sessions` and POST `/api/afekaye/investigate` use `requireAuth, requireOwner` around lines 1886–1890.
  - GET `/api/will/sessions` and POST `/api/will/ask` use `requireAuth` plus explicit `store.hasWillAccess(user)` checks around lines 2285–2297.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`:
  - `listWillSessions(user)` returns all to Owner and only the caller's own sessions to other authorized users (around line 6447).
  - `hasWillAccess(user)` is explicit permission-based, not role-only.
  - `addWillSession()` keeps a bounded recent-session list (100).
  - AFEKAYE sessions are listed through an Owner-only API.
- `src/components/AfekayeView.tsx`, blob `88d6491a4dd8f226865158bf1ccafe2f67a1511c`: manual investigation and push-to-talk behavior; no standby scheduler, periodic joke generation or timer-driven background activity found in the inspected component.
- `server/gemini.ts` on main was previously inspected in Cycle 48: request-driven AFEKAYE/WILL reasoning functions; no autonomous standby scheduler established.

## 2. Positive controls confirmed

- AFEKAYE remains Owner-exclusive at the API boundary.
- WILL requires explicit per-user `can_use_will` authorization; role status alone does not grant access.
- WILL session listing is user-scoped for non-Owner users.
- The inspected AFEKAYE UI does not continuously listen; interaction is manual.
- These are source-level observations, not dynamic authorization penetration-test results.

## 3. RE-054 status refinement — Standby intelligence remains a missing capability

**Root cause/evidence:** current AFEKAYE UI is request-driven/manual push-to-talk; WILL reasoning is request-driven; no opt-in low-priority scheduler or joke/discovery queue was found in the inspected files.

**Solution:** add a governed standby service with:
- explicit per-user opt-in and Owner policy;
- AFEKAYE jobs restricted to Owner context and permissions;
- WILL jobs restricted to the authorized user's context and per-user permissions;
- no background microphone capture or ambient listening;
- quiet hours, pause/mute/hide controls and resource quotas;
- low-priority scheduling that yields to recovery, security and financial operations;
- original, culturally appropriate jokes and knowledge suggestions with repetition controls;
- scoped data access and no private-message scanning;
- no financial, permission, deployment, external-sharing or destructive actions;
- audit and user-visible provenance for any suggestion derived from ecosystem data.

**Alternative:** foreground-only “standby digest” generation where mobile/desktop OS background restrictions prevent reliable execution.

**Dependencies/security/data:** job scheduler, user settings/consent, scoped context resolver, language/culture settings, safe content filters, quotas, dedupe, monitoring and pause controls.

**Verification:** opt-in/out, quiet hours, pause/mute/hide, per-user isolation, Owner-only AFEKAYE, no microphone use, no unauthorized network/data access, resource starvation, offline mode, repeated joke suppression and OS-specific background restrictions.

**Approval:** standby execution, notifications, new data collection and any AI autonomy beyond request-driven behavior require separate Owner review. No feature enabled.

**Exact next action:** design the scheduler contract and permission matrix in isolation; keep AFEKAYE/WILL request-driven until separately approved.

## 4. Session retention observation

WILL session storage is bounded to the latest 100 sessions in the inspected local store. This may be an intentional UI retention choice, but it is not a permanent knowledge/history archive. Before enabling long-running standby activity, define what session history must be retained, what may be summarized, and what can be safely expired. Do not silently claim full long-term memory from the current 100-session list.

**Remediation path:** define Owner-approved retention classes; preserve required audit/session metadata in a durable archive; separate user-visible recent history from long-term authorized memory; allow users to clear personal conversational history according to policy.

**Verification:** test >100 sessions, restart and archive/restore; confirm the intended retention policy and user isolation.

## 5. Cycle acceptance and preservation

Read-only source review only. No standby scheduler, notifications, background task, microphone capture, AI job, session mutation, code, permissions, database, backup, canonical root or protected descendant changed. No tests run.

Cycle 71 verifies existing AFEKAYE/WILL access controls and refines the missing standby capability with an explicit implementation/verification path. No new production capability is claimed.

**Next cycle:** Cycle 72 — inspect AFEKAYE/WILL session persistence and retention call sites against the global persistence findings; design a durable, privacy-preserving standby job queue without enabling it.
