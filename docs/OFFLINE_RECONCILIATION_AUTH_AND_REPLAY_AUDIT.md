# Descendant Offline Reconciliation Authorization, Revision and Replay Audit

**Cycle:** 194  
**Scope:** server-side actor authorization at reconciliation, permission changes after queueing, revision conflict handling, reconnect retry states and idempotency registry integrity.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** traced `DescendantForgeView` queue records, App reconnect/response handling, `/api/sync/reconcile`, `reconcileOfflineMutations()`, descendant create/evolve permission checks and processed transaction IDs. No mutation was enqueued, replayed or executed; no account permissions or server revision were changed.

## Positive controls confirmed

- The server re-evaluates the currently authenticated actor's permissions by calling `createDescendant()` or `evolveDescendantVersion()` at reconciliation time; it does not blindly trust the client's original permission claim.
- Every mutation must have a non-empty transaction ID and a safe-integer `base_revision` matching the batch's server baseline.
- A fixed batch baseline allows multiple valid queued mutations authored against the same revision without false conflicts caused by earlier successful mutations in that same batch.
- Successful transaction IDs are added to the in-batch processed set only after persistence reports no error.
- Persistence failure rolls back the in-memory state and returns an error while retaining the client queue item.
- Offline create payload is constrained server-side: access policy is forced to `authorized_loves`, export/reverse-engineering/commercialization/external sharing are disabled, and only a limited permission subset is accepted.

## Finding RE-304 — unauthorized queued mutations are treated as retryable and can execute later without renewed user confirmation

**Root cause:** the server returns `rejected_unauthorized` when current permissions/policy reject a queued mutation. In `App.tsx`, every result other than `applied`, `already_applied_idempotent` or `conflict_review` is treated as `retry_required`; the item is retained and retry count is incremented. The App automatically calls reconciliation on every browser `online` event. It does not distinguish a permanent authorization rejection from a transient persistence/network error or require explicit user confirmation before retrying after permissions change.

**Impact/evidence:** if a user's permission is revoked while a mutation is queued, the server correctly rejects it at that moment. However, the client marks it retryable. If the same user later regains permission, or another authorized account syncs the shared queue (RE-300), a later reconnect can automatically apply the old mutation without the creator reviewing or re-confirming the intent. Repeated reconnects can also resubmit permanently unauthorized entries, creating unnecessary requests and repeated audit/security noise. No permission change or replay was performed.

**Preferred solution:** make `rejected_unauthorized` a terminal `blocked_owner_review` or `rejected_permission` state, not `retry_required`. Preserve the mutation and its payload, but do not auto-retry it. Require explicit creator reauthentication and confirmation after the current permissions/policy are rechecked; if the creator is unavailable, require Owner review. Store the permission/policy version at queue creation and require re-consent when the relevant version changes.

**Alternative:** require explicit manual “Review and retry” for every non-transient failure; only network/temporary server errors may retry automatically with bounded exponential backoff. A permission rejection must never auto-replay merely because the user later becomes authorized.

**Dependencies/resources:** RE-300 creator identity binding; Owner-approved permission-version semantics; explicit conflict/review UI; retry/backoff policy; durable queue status.

**Security/data implications:** never execute an old queued action under a different user's authority. Do not delete rejected queue items. Current server-side permission checks must remain and must run immediately before commit.

**Verification criteria:** queue mutation as user A, revoke permission, reconnect and verify terminal rejection with no auto retry; regrant permission and verify no execution until explicit confirmation; submit under user B and verify creator mismatch rejection; transient network errors retry within bounded policy; permission/policy version change triggers review; no repeated audit spam on every reconnect.

**Approval/status:** queue state machine and re-consent workflow require Owner approval. Inspected; client misclassification and automatic retry behavior confirmed statically; solution and alternative designed; no source/permission/queue changes or runtime tests; not independently verified.

## Finding RE-305 — processed transaction registry stores only bounded IDs, not actor/payload fingerprints

**Root cause:** server `processed_tx_ids` stores strings only and is truncated to the newest 2000 IDs. It does not store the creator actor ID, endpoint/method, canonical payload hash, original base revision or result receipt. If an ID is found, the server returns `already_applied_idempotent` without checking that the incoming request payload matches the original transaction.

**Impact/evidence:** reuse of an already-processed ID with a different payload is silently classified as an idempotent replay, so the new intent can be cleared by the client without execution or a clear conflict. After an ID ages out of the 2000-entry window, the server no longer has a durable idempotency record; a crafted replay with a current base revision could be treated as a new mutation. Exact stale-base replays are normally caught by revision mismatch, which is a positive control, but the bounded ID-only registry is not a durable exactly-once guarantee. No replay was attempted.

**Preferred solution:** replace the string list with an append-only processed-mutation registry containing transaction ID, creator actor ID, endpoint, method, canonical payload hash, original base revision, commit result, committed revision and timestamp. Same ID + same actor + same payload hash returns the original receipt; same ID with a different actor or payload hash returns a hard conflict and never clears the new queue item. Archive old idempotency records without forgetting them.

**Alternative:** use a durable unique constraint over actor ID + transaction ID and persist a request hash/result receipt. Keep a bounded in-memory cache only as an optimization; the durable store remains authoritative.

**Dependencies/resources:** RE-300 actor binding; RE-286 immutable retention; canonical payload serialization; durable transaction receipt storage; Owner-approved retention and privacy policy.

**Security/data implications:** do not delete historical processed IDs to make room. Do not treat a client-supplied ID alone as proof of identity or request equivalence. Preserve current revision checks and server-side authorization.

**Verification criteria:** same ID/same payload returns original receipt; same ID/different payload or actor returns conflict; replay after 2000+ later mutations remains blocked; concurrent duplicate requests commit once; payload hash is deterministic across supported clients; archive restoration preserves idempotency; independent test confirms no queue item is cleared on mismatched replay.

**Approval/status:** processed-mutation schema and retention changes require Owner approval. Inspected; bounded ID-only registry and lack of payload/actor comparison confirmed statically; preferred/alternative solutions designed; no source/queue/runtime change; not independently verified.

## Revalidation — RE-300 active cross-account queue issue

- DescendantForgeView enqueues offline create/evolve mutations without creator ID.
- App loads the whole queue, automatically reconciles on reconnect and does not clear/isolate it on sign-out.
- Server executes under the current authenticated actor.
- This remains an active code-path risk; no live queue contents were inspected.

## Remediation register and cycle acceptance

- RE-304: inspected; authorization rejections are retained as retryable and can be auto-replayed later; terminal rejection/manual re-consent solution designed; Owner approval required.
- RE-305: inspected; processed registry is bounded to 2000 IDs and lacks actor/payload hash; durable receipt/index solution designed; Owner approval required.
- RE-300 revalidated with active call-site evidence; no duplicate ID.
- No mutation, permission change, sync, replay, source/state/database/Supabase or production operation occurred; no runtime tests were run.
- **Exact next action:** Cycle 195 — audit descendant creation/evolution mutation atomicity, lineage signing, post-commit audit logging and recovery if state persistence succeeds but secondary records or signatures fail. Read-only; do not create/evolve descendants.
- **Meaningful cycles completed:** 137
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** two distinct offline reconciliation authorization/replay weaknesses have root causes, evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Current permission rechecks and persistence rollback are documented as positive controls.
