# Descendant Offline Replay Authorization, Revision and Retry-State Audit

**Cycle:** 194  
**Scope:** offline descendant mutation identity, current-actor authorization, permission changes between enqueue/replay, base-revision semantics, automatic reconnect, conflict handling and retry lifecycle.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `DescendantForgeView.tsx`, `App.tsx`, `offlineSync.ts`, `OfflineMutation`, `server.ts` authentication/reconciliation routes, `server/store.ts` reconciliation and descendant authorization methods, and `ws1_ws2_hardening.test.ts`. No queue item was created, read from a browser, replayed or modified; no account/permission change or server request was made.

## Positive controls confirmed

- Each authenticated request resolves the current local user with `store.getUserById(payload.uid)`; the server does not rely solely on a stale user object embedded in the browser.
- Queued descendant creation is checked against current role, sector visibility, global `allow_new_descendants` policy and current `can_create_descendant` permission when replayed.
- Queued evolution is checked against current role and current descendant ownership; unauthorized non-Owner evolution is rejected.
- The server compares queued `base_revision` to a fixed starting revision for the batch, allowing independent mutations authored against the same batch baseline while returning `conflict_review` for stale/missing revisions.
- Backend tests cover successful replay, idempotent replay after restart, stale revision conflict, persistence-blocked behavior and queued evolution. These are source-level test assertions; this audit did not execute them.

## Supplementary revalidation (canonical RE-304) — permanent rejection and conflict-review items are automatically resubmitted

**Root cause:** `handleSyncReconcile()` reads the entire IndexedDB queue and submits every item without filtering by status. The server returns `conflict_review` for stale revisions and `rejected_unauthorized` for permission/policy denials. The client stores `conflict_review` for the former, but on every subsequent reconciliation it submits that same item again. For every other non-success status—including `rejected_unauthorized`—the client increments `retry_count` and sets `retry_required`. The next browser `online` event or manual sync submits it again. The `OfflineMutation.status` type has no terminal rejected/blocked state, retry schedule, or explicit reauthorization state.

**Impact/evidence:** a permanently denied mutation can be retried indefinitely, producing repeated audit events and unnecessary server work. A stale conflict marked for review is not actually held for review; automatic reconnect can immediately submit it again without any user resolution. A permission change may therefore create a loop of rejected retries rather than a stable, reviewable outcome. No live queue or repeated denial was generated.

**Preferred solution:** introduce an explicit state machine and replay eligibility policy:
- `pending`: eligible for first authenticated submission;
- `retry_wait`: only transient errors, with bounded exponential backoff/jitter and a retry ceiling;
- `conflict_review`: held and excluded from all automatic batches until the user/Owner resolves it;
- `rejected_blocked`: terminal policy/permission denial; never auto-retry;
- `applied` / `already_applied_idempotent`: clear only after the durable server receipt is confirmed.
The client must send only eligible items, persist every state transition transactionally, show a reason and next permitted action, and require explicit review/reauthorization before retrying a permanently rejected item. Do not delete blocked/conflict items; preserve them for Owner review/export.

**Alternative:** simplest safe interim is to stop automatic reconnect replay for any item not in `pending`; require explicit user-triggered retry after a conflict or denial has been reviewed. Keep the item intact and report the reason.

**Dependencies/resources:** Owner approval for queue lifecycle and retry policy; typed status/schema migration; accessible conflict/rejection review UI; server result classification separating transient persistence/network errors from permanent authorization/policy denials; tests for online-event replay and restart.

**Security and data-preservation implications:** never retry a denied operation under a different actor or after a permission change without explicit authorization. Do not discard queued work. Keep idempotency checks and current server authorization. Rate-limit retries without hiding security denials.

**Verification criteria:** a stale-revision item is submitted once, then held in conflict review and excluded from automatic reconnect; a permission-denied item becomes terminal blocked and does not retry on later online events; transient persistence/network errors use bounded backoff; explicit review creates a traceable new authorization/retry decision; restart preserves state and retry metadata; applied items are cleared only after durable receipt; no denied item changes descendant data or increments revision.

**Approval/status:** replay lifecycle, user-visible conflict/rejection workflow and retry policy require Owner approval before implementation. Inspected; automatic resubmission and permanent-denial misclassification confirmed statically; preferred state machine and safe interim alternative documented; no source/queue/account/permission/state change; no runtime tests; not independently verified.

## Unassigned policy question for Cycle 196 — descendant evolution capability

**Root cause:** `evolveDescendantVersion()` checks that the actor is not restricted/suspended and that the actor is the descendant owner or Original Owner. It does not check a dedicated `can_evolve_descendant` capability, nor does it consult `can_create_descendant` or `allow_new_descendants`. The current `EcosystemUser.permissions` surface exposes `can_create_descendant`, but no separate evolution permission was found. By contrast, new descendant creation rechecks the current `can_create_descendant` permission and global creation policy.

**Impact/evidence:** revoking a user's `can_create_descendant` permission blocks a queued create when replayed, but does not by itself block that same user's queued evolution of a descendant they already own. This may be intentional creator ownership, but the current permission model cannot express an Owner decision to revoke evolution capability independently. It is a governance gap, not proof of unauthorized access under the currently encoded ownership policy.

**Preferred solution:** define the Owner policy explicitly. If evolution is separately revocable, add an Owner-governed `can_evolve_descendant` capability and enforce it server-side for both online and offline paths at replay time. If creator ownership intentionally includes continuing evolution rights, document that invariant and provide a separate Owner-controlled descendant freeze/transfer/revocation mechanism. Never infer authority from the fact that an operation was queued while online/offline or from a prior permission snapshot.

**Alternative:** until the policy is approved, keep the existing ownership rule but require Owner review for queued evolution when the actor's capability set has changed since enqueue. This is conservative but may create additional review work.

**Dependencies/resources:** Owner decision on whether creation permission revocation also revokes evolution; permission model and Owner UI review; audit event for capability changes; tests for online and queued operations after permission revocation, suspension, ownership change and descendant freeze.

**Security and data-preservation implications:** no permissions are changed by this audit. Preserve descendant ownership, lineage, seals and history. Any new capability must be server-enforced and must not weaken Owner authority.

**Verification criteria:** create a synthetic descendant as a permitted user; queue an evolution; revoke the relevant Owner capability before replay; verify server denies or holds it according to the approved policy. Confirm an Owner remains authorized, a non-owner cannot evolve another user's descendant, suspended/restricted users remain denied, and online/offline paths enforce identical rules.

**Approval/status:** Owner policy decision and any capability/schema/API change require explicit approval. Inspected; missing separately governed evolution capability confirmed statically; alternatives and acceptance criteria documented; no permission/source/data change; no runtime test; not independently verified.

## Revalidation — existing findings, not new IDs

- **RE-300:** active queue items contain no original creator ID; App submits the shared queue under the current authenticated user. This remains an active cross-account execution/misattribution risk; no duplicate ID.
- **RE-299:** RECOIN has no offline outbox; no financial endpoint was added to descendant replay.
- The current server authentication lookup is fresh per request, and create permission is rechecked at replay; this does not cure missing original-actor binding.
- `ws1_ws2_hardening.test.ts` contains tests for idempotency across restart, revision conflict, persistence failure, evolution replay and same-base-revision batches. The inspected test file does not cover a permission revocation between enqueue and replay, a creator/actor mismatch, client exclusion of conflict items, or terminal handling of `rejected_unauthorized`. No tests were run.

## Remediation register and cycle acceptance

- Canonical RE-304 revalidation: conflict/permanent rejection resubmission is already covered by Cycle 194; no new issue ID.
- Evolution capability question: no separate ID assigned pending Cycle 196 policy audit; no new cycle claimed.
- RE-300 and RE-299 revalidated without duplicate IDs.
- No queue, account, permission, descendant, source, state, database/Supabase or production operation occurred; no runtime tests were run.
- **Exact next action:** Cycle 195 — audit server reconciliation batch limits, per-item persistence cost, request-size bounds and abuse/resource-exhaustion controls. Read-only; do not send large batches or stress the server.

**Meaningful cycles completed:** 136  
**Target:** 500  
**Last verified documentation checkpoint:** pending commit and ledger update.

**Cycle acceptance:** two distinct replay-state and authorization-governance weaknesses have root causes, source/test evidence, preferred and alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Existing cross-account identity risk is revalidated, not recounted.


> **Ledger reconciliation note:** This is an uncounted duplicate supplemental Cycle 194 analysis. The canonical deliverable is `docs/OFFLINE_RECONCILIATION_AUTH_AND_REPLAY_AUDIT.md` (RE-304/RE-305). The repeated retry analysis is revalidation of RE-304. The evolution-capability question is left unnumbered for Cycle 196 review. This file does not add a cycle.
