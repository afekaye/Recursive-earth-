# Offline Queue Identity Isolation, Capacity and Corruption-Recovery Audit

**Cycle:** 191  
**Scope:** IndexedDB queue ownership, account switching/logout behavior, payload validation/size, retention, malformed-record handling and offline queue tests.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `src/lib/offlineSync.ts`, `OfflineMutation` type, `AuthGate.tsx`, `api.ts`, descendant reconciliation route and `tests/offlineSyncPersistence.test.ts`. No queue item was enqueued, listed from a real browser, updated, cleared or replayed; no account was logged in/out.

## Positive controls confirmed

- IndexedDB writes use readwrite transactions and resolve only after transaction completion.
- Storage unavailability is distinguished from a genuinely empty queue.
- Queue entries are sorted by creation time and stable ID.
- The queue helper does not store the in-memory bearer token in its mutation record.
- The application actively calls `enqueueOfflineMutation()` from `DescendantForgeView` for offline descendant create/evolve operations. `App.tsx` loads the entire queue and reconciles it under the current authenticated session; see Cycle 193 correction.
- The existing test file covers unavailable storage and deterministic ordering.

## Finding RE-300 — offline mutation queue is not bound to the user who created the mutation

**Root cause:** the IndexedDB database/store is origin-wide (`recursive_earth_offline_v1` / `mutation_queue`) and uses only `id` as its key. `OfflineMutation` has no creator/user ID, account namespace, or authenticated identity binding. `listOfflineMutations()` returns every record; `clearOfflineMutation()` deletes by ID only. The server reconciliation route executes queued mutations under the currently authenticated `req.authUser`, not an identity recorded when the mutation was created. No queue isolation or cleanup hook was found in the inspected authentication flow.

**Impact/evidence:** if the queue is integrated or populated by a future caller on a shared browser, User B can see/replay User A's queued mutation after account switching, and the server will evaluate it under User B's current authority. This can cause cross-account data disclosure, misattribution or unintended execution under a different permission set. This is an active cross-account replay/misattribution risk: `DescendantForgeView` enqueues mutations, `App.tsx` loads all entries and submits them under the current session on reconnect. No real browser queue was inspected, so no claim is made that a cross-user item currently exists.

**Preferred solution:** add a mandatory immutable `created_by_user_id` and account-scoped queue namespace. The client must never return another user's queue entries; the server must compare each mutation's bound creator to the authenticated actor and reject mismatches. On logout/account switch, keep the previous user's queue preserved but inaccessible to the next account; require reauthentication as the original user to resume it. Never silently clear another user's queued work.

**Alternative:** use a separate IndexedDB database per stable user ID with a per-user key namespace and a server-signed queue receipt. This is simpler at the client but still requires server-side actor binding and careful account-ID lifecycle handling.

**Dependencies/resources:** Owner-approved multi-user offline policy; stable user identity; queue schema migration; authentication/logout lifecycle integration; RE-299 server reconciliation design.

**Security/data implications:** do not delete or transfer queue records during migration. Preserve existing entries in a quarantined legacy namespace until their owner can be established. Do not put bearer tokens or secrets in IndexedDB. No current queue data was read or changed.

**Verification criteria:** create two synthetic accounts and queue one mutation under each; switching accounts never exposes the other queue; server rejects a mutation submitted by a different actor; original account can resume its own queue after reauthentication; logout/account switch preserves but isolates records; no token/secret is stored in the queue; independent tests cover migration of legacy unbound entries.

**Approval/status:** queue identity schema and account-switch behavior require Owner approval. Inspected; missing actor binding confirmed statically; preferred/alternative solutions designed; no queue/account operation or runtime browser test; not independently verified.

## Finding RE-301 — queue has no application-level size/retention bounds or per-record corruption recovery

**Root cause:** `enqueueOfflineMutation()` stores the supplied object without schema validation, payload-size limit, per-record byte ceiling, queue-count ceiling or expiry policy. `listOfflineMutations()` reads all records and passes them directly to `sortOfflineMutations()`, which assumes `created_at` and `id` are strings. Any malformed record can throw during sorting; the catch returns `null` for the entire queue rather than isolating the bad record and preserving access to valid entries. No quarantine, repair report or retention management exists. Browser IndexedDB quota is the only practical storage ceiling.

**Impact/evidence:** oversized or excessive queued payloads can exhaust browser storage and prevent further offline work. A single malformed record can make the entire queue appear unavailable, blocking valid pending work. There is no app-level way to identify, quarantine or recover a malformed item. Existing tests cover unavailable storage and ordering only; they do not cover malformed records, queue quotas, large payloads, retention or recovery. No payload or malformed record was created.

**Preferred solution:** validate every mutation before enqueue and on read using a strict schema and allowlisted endpoints/methods. Enforce maximum payload bytes, maximum queued items/total bytes, per-user quotas and explicit expiry for nonfinancial drafts. Move malformed records into a non-destructive quarantine store with reason/hash and Owner/user-visible recovery; continue returning valid entries. Never auto-delete a queued mutation to satisfy quota—pause new enqueue and request user review/export instead.

**Alternative:** keep the queue disabled until a validated schema, quotas and quarantine workflow exist; continue online-only operations and clearly communicate the limitation.

**Dependencies/resources:** Owner-approved offline retention policy; per-user namespace from RE-300; schema versioning; payload-size contract; export/recovery UI; test fixtures for corruption and quota exhaustion.

**Security/data implications:** preserve every existing queue record; do not silently clear on logout, quota failure or parse error. Do not persist passwords, bearer tokens or unneeded sensitive data. No IndexedDB data was accessed or changed.

**Verification criteria:** malformed record is isolated while valid records remain listable; invalid endpoint/method and oversized payload are rejected before write; queue count/byte quotas are enforced without deleting existing entries; expired drafts are flagged for review; IndexedDB quota errors are visible and non-destructive; schema upgrades preserve every valid record; restart and recovery tests pass.

**Approval/status:** queue quota, retention and quarantine behavior require Owner approval. Inspected; unbounded storage and all-or-nothing malformed-record handling confirmed statically; solutions designed; no source/queue changes or runtime tests; not independently verified.

## Revalidation — existing offline/RECOIN gap, not a new ID

- **RE-299:** no active RECOIN offline enqueue/reconcile path exists; current queue helpers have no active enqueue call site found in this review.
- **RE-160:** any future queue item must only be acknowledged/cleared after a confirmed durable server commit.
- **RE-287:** transfer idempotency remains a prerequisite before any financial offline queue can be enabled.

## Remediation register and cycle acceptance

- RE-300: inspected; no creator identity binding or account namespace; latent cross-account replay/misattribution risk; identity-scoped queue and server binding designed; Owner approval required.
- RE-301: inspected; no app-level capacity/schema validation and no per-record corruption recovery; bounded validation/quarantine alternative designed; Owner approval required.
- Queue integration is active for descendant create/evolve; the cross-account identity issue is active in the code path. No live browser queue contents were inspected.
- No queue, account, token, state, source, database/Supabase or production operation occurred; no browser runtime tests were run.
- **Exact next action:** Cycle 192 — audit offline snapshot freshness/version binding, stale-read fallback, cache invalidation and whether restored snapshots can overwrite newer server state. Read-only; do not restore or overwrite snapshots.
- **Meaningful cycles completed:** 132
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** two distinct offline queue identity/capacity weaknesses have root causes, evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. Latent risks are distinguished from currently active workflows.
