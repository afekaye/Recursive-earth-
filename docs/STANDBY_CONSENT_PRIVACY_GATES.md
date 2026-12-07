# Recursive Earth — Standby Consent, Privacy and Execution Gates

**Cycle:** 73  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only policy inventory and proposed consent contract. No standby activity or data collection enabled.

## 1. Existing controls and gaps

### Evidence
- `src/types/recursiveEarth.ts`, blob `63d8080a99b1c85dc54f77008f1e11fa5ac2f216`: user permission includes `can_use_will`; platform policy includes `allow_will_assistant` and `allow_afekaye_collective_answer`. No separate standby opt-in, quiet-hours, pause/mute, joke/discovery preference or standby-context consent version was found in the inspected user/policy types.
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`: WILL interaction is request-driven through POST `/api/will/ask`; access checks `hasWillAccess(user)`. AFEKAYE investigation remains Owner-only.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`: WILL sessions are user-scoped but capped at 100; session persistence uses the shared void persistence method.
- No standby job queue, consent record, quiet-hours scheduler or background microphone path was found in inspected code.

## 2. RE-079 — Standby-specific consent and user controls are not represented in the current model

### Root cause
Current permissions govern access to WILL and AFEKAYE request-driven features, but they do not represent a user's separate consent to proactive background suggestions or scheduled standby activity.

### Impact
If a future scheduler reused `can_use_will` or global `allow_will_assistant` as sufficient authorization, it could perform proactive activity the user never opted into. Access to ask an assistant is not consent to receive background activity or have context processed proactively.

### Solution
Introduce separate, explicit per-user standby settings and consent records:
- standby_enabled (default false);
- consent_version and accepted_at;
- permitted job categories (original jokes, knowledge digest, discovery, readiness);
- authorized context scopes and excluded data categories;
- quiet-hours/timezone preferences;
- daily resource/notification budgets;
- pause/mute/hide/undo controls;
- retention/expiry choice for generated suggestions;
- consent revocation timestamp and reason.

Require both global Owner policy and per-user opt-in, plus existing WILL/AFEKAYE authorization. AFEKAYE remains Owner-only; WILL remains per-user. Default is no background activity.

### Alternative
Use foreground-only user-triggered digests until a robust consent/settings model and OS background execution adapters are implemented.

### Dependencies/security/data implications
Settings UI/API, server-side consent version validation, audit trail, timezone handling, resource quotas, privacy classification, retention policy and platform background constraints. No microphone capture, private-message scanning, external sharing or financial/permission action is permitted.

### Verification
- Default user: no standby jobs.
- WILL permission without standby opt-in: no job.
- Global policy off: no job even if user opted in.
- Consent revoked or version changed: queued jobs cancelled/blocked.
- Quiet hours and budgets enforced server-side.
- User A cannot inspect/alter user B's preferences or job results.
- AFEKAYE jobs reject non-Owner actors.
- OS background restriction falls back to foreground digest, not a bypass.
- No microphone or ambient audio permission is requested.

**Approval:** Owner approval required for new user settings, consent records and background activity. No change made.  
**Exact next action:** design the consent schema and settings UI in an isolated proposal; keep standby disabled.

## 3. RE-080 — No explicit user-controlled retention/clear workflow for assistant session history found

### Root cause/evidence
The inspected WILL session route lists recent user sessions, but the reviewed route inventory did not find a user-facing session export, pin, expiry or clear endpoint. AFEKAYE session list is Owner-only. Existing WILL storage caps history at 100, which silently removes older sessions from the active list without a documented user-facing retention explanation in the inspected paths.

### Impact
Users cannot clearly manage how much conversational history is retained or distinguish recent history from long-term memory. This is a transparency/control gap; it does not establish that a privacy-law violation occurred.

### Solution
Add explicit retention controls: recent-only default, user-pinned sessions, optional export, clear-my-session-history, and retention/expiry information. Any deletion must be scoped to the user's own records, audited, and consistent with required security/audit retention. Owner oversight must not expose other users' private conversations except under an explicit governance policy.

### Alternative
Until controls exist, keep WILL history strictly recent-only and display the 100-session limit and retention behavior; do not use old sessions as hidden long-term memory.

### Dependencies/security/data implications
User-facing settings, ownership checks, export format, audit policy, backup retention interaction and deletion semantics. Do not delete or rewrite existing records as part of this proposal.

### Verification
User A can export/clear only A's sessions; User B is unaffected; Owner views follow approved policy; recent-only expiry is predictable; backups/audit obligations are handled; clear action requires confirmation and cannot touch canonical project records.

**Approval:** user data controls and retention changes require Owner policy approval. No change made.  
**Exact next action:** define retention classes and user controls before enabling standby.

## 4. Cycle acceptance and preservation

Read-only type/route/store inventory and design. No settings, consent, sessions, jobs, microphone, notifications, source code, permissions, database, backups, canonical roots or protected descendants changed. No tests run.

RE-079 and RE-080 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Neither is marked fixed.

**Next cycle:** Cycle 74 — inspect global user/session authorization, owner claims, session revocation and authentication persistence failure paths against RE-073; identify any additional security-sensitive false-success cases.
