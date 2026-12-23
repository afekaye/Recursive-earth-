# RE-NATIVE — journaled deletion and shared multi-target transaction design (2026-12-23)

Status: implementation design / no production changes. This document deliberately does not claim that journaled tombstone recovery, restore rollback, backup publication, or effect/receipt atomicity is implemented.

Base: preserved PR #303 head `655db2d7510c6da1d2314e21be4fd4e1c32d5f3d`.
Existing PRs #297–#303 remain unchanged.

## 1. Why the current API cannot be wrapped safely

The current `unlinkPinned` / `rmdirPinned` native operations create an internal random `.re-pin-*` tombstone and attempt to remove it before returning. The caller cannot durably bind an operation ID, original component, tombstone component, expected identity, and completion receipt to that native tombstone. A TypeScript journal written around this call would therefore not be able to prove which interrupted operation owns an orphan after process restart.

The current store transaction coordinator is also write-only: each journal entry describes a staged file replacement (`name`, `stage_name`, digest and byte length). It cannot express an expected-identity deletion, a move, or a destination that must be absent. Do not encode deletion as an empty file, do not treat ENOENT as a durable deletion receipt, and do not remove legacy `.re-pin-*` entries by prefix.

## 2. Required exact identity and operation ABI

Introduce one versioned native identity object shared by C, Node-API and TypeScript. It must preserve exact integer values, not JavaScript floating-point projections:

- `device`, `inode`, mount identity and file size: unsigned/signed 64-bit values transported as Node BigInt.
- `mtime_sec`, `ctime_sec`: signed 64-bit seconds transported as BigInt.
- `mtime_nsec`, `ctime_nsec`: integers in [0, 999999999].
- object type and mode; boot identity when the operation's validity depends on process/boot continuity.
- identity ABI version and explicit availability flags for platform-specific fields.

No lossy Number fallback is permitted for destructive comparisons. C performs the authoritative comparison against `statx`/descriptor metadata; Node-API rejects missing, unsafe, fractional, out-of-range or unsupported identity fields. TypeScript must keep BigInt values end-to-end and serialize them canonically as decimal strings in journal JSON.

Add native operations with caller-bound durable names:

- `remove_pinned_to_tombstone(parent, original_name, pinned_target, operation_id, tombstone_name, expected_identity)`
- `inspect_pinned_tombstone(parent, tombstone_name, expected_identity)`
- `unlink_pinned_tombstone(parent, tombstone_name, pinned_target, expected_identity)`
- `restore_tombstone_no_replace(parent, tombstone_name, original_name, pinned_target, expected_identity)` only for an explicitly journaled pre-commit abort; never overwrite a replacement.
- equivalent directory operations using descriptor-relative `renameat2` / `unlinkat(AT_REMOVEDIR)`, with non-empty directories reported as unresolved rather than recursively traversed by pathname.

Every operation requires the retained parent capability, private-directory check, cooperative lock, exact basename-to-descriptor comparison and mount/boot policy check. Same-UID hostile namespace mutation remains outside cooperative flock's security boundary and must be documented.

## 3. Version-2 shared transaction journal

The next coordinator format must model desired final state, not only staged file bytes. One canonical immutable intent record is published no-replace and fsynced before any target mutation.

Top-level fields:

- `format_version: 2`, random `transaction_id`, creation timestamp, identity ABI version, boot ID, journal digest.
- ordered `operations` (bounded count and bounded total bytes); unique operation IDs and unique target tuples.
- every operation binds parent-directory identity, component names, operation type, exact expected source/destination identities, and desired final state.
- optional immutable completion receipt keyed by transaction and operation ID; receipts are not inferred from absence.

Supported operation types:

1. `publish_new`: destination must be absent; stage bytes are published no-replace.
2. `replace_if_expected`: destination must match an exact expected identity; stage bytes replace only that generation.
3. `move_pinned`: source identity is pinned and destination must be absent; journal binds both components.
4. `unlink_pinned`: source is moved to the exact journal-named tombstone and only that tombstone identity may be deleted.
5. `rmdir_pinned`: same protocol for an empty directory; non-empty is unresolved.
6. `assert_only`: verifies a target identity without changing it.
7. `ensure_absent_if_expected`: deletion is permitted only when the currently present entry matches the exact expected identity; absence is a state observation, not proof of durable completion.

The journal is a roll-forward recovery protocol after intent durability. Before intent publication, all targets remain untouched. After intent publication, the process must not attempt ad-hoc rollback or remove evidence: it either completes the recorded final state or retains the lock/evidence and returns uncertain. This avoids a half-restore rollback path racing with recovery.

### Required barriers

1. Acquire the one root transaction lock; validate root and all target parent directory identities.
2. Stage all file payloads and immutable operation records; fsync every staged file.
3. Publish the journal no-replace; fsync the journal's parent directory. No target mutation before this barrier is confirmed.
4. For each deletion: rename the expected source to its exact journal-named tombstone using no-replace semantics; fsync the parent; reopen and verify the tombstone against the expected descriptor identity; unlink/rmdir that verified tombstone; fsync the parent.
5. For each publish/replace/move: use descriptor-relative no-follow operations and exact expected identity checks; fsync each affected parent after namespace mutation.
6. Verify every desired final state from fresh descriptor-relative opens, including expected absence.
7. Publish durable per-operation completion receipts (or a single bounded transaction receipt) and fsync.
8. Remove the journal only by pinned identity; fsync its parent. An unlink-before-fsync crash remains an explicit ambiguous state; recovery checks the receipt and final target states, not just journal absence.
9. Release the root lock only after the final barrier. Any post-intent uncertainty retains evidence and blocks further writes until fresh-process recovery.

The journal must be size-bounded, strict UTF-8, canonical JSON, duplicate-key rejecting, digest-checked, version-checked and identity-pinned. Unknown versions, malformed records, unexpected tombstones, identity mismatches and multiple candidate matches are preserved for Owner reconciliation.

## 4. Tombstone recovery state matrix

| Durable intent | Original component | Bound tombstone | Recovery |
|---|---|---|---|
| absent | expected identity | absent | no journaled operation; do not infer or clean a prefix |
| present | expected identity | absent | operation not yet moved; revalidate and resume |
| present | absent or replacement | expected identity | finish the exact recorded deletion and barriers; preserve replacement |
| present | absent | absent | inspect durable receipt and target history; absent alone is not success |
| present | any | mismatched identity | preserve all evidence; unresolved |
| malformed/unknown intent | any | any | inventory only; never delete |
| no intent | absent | orphan tombstone | inventory only; never auto-delete legacy or unknown tombstones |

Crash injection must cover before/after intent file fsync, journal publication, journal-directory fsync, rename, post-rename verification, tombstone unlink, parent fsync, receipt publication, journal unlink, and final parent fsync. A fresh child process must reopen the root and reconcile without inherited in-memory capabilities.

## 5. Restore rollback: replace rollback with one desired-generation transaction

Current restore can write the primary, validate it, publish `.last-good`, and on failure restore or remove files directly by pathname. The v2 coordinator must support a single multi-target transaction for primary and shadow:

- validate and normalize the candidate completely before the durable intent;
- record each target's exact previous identity or explicit prior-absence state;
- stage both new generation payloads;
- publish one intent describing both final files;
- roll forward both targets under one root lock and verify both digests;
- if failure occurs before intent publication, discard only exact pinned stages and leave targets unchanged;
- if failure occurs after intent publication, retain evidence and recover the whole new generation; never execute a best-effort pathname rollback.

If a product requirement insists on restoring the previous generation after intent publication, that is a *new compensating transaction* with its own expected identities and durable intent, not an unjournaled rollback.

## 6. Backup archive and manifest atomicity

The backup archive and its manifest are one logical publication. Both must be staged, hashed and bound to one transaction ID. The archive must not be advertised as committed until the matching manifest is durably published and verified. Recovery must distinguish:
- both absent (not committed),
- archive staged only (not visible; preserve or exact-stage cleanup),
- intent durable with one target published (roll forward),
- both published and verified (publish receipt),
- digest/identity mismatch (preserve and block).

The transaction journal must live at a trusted common root and operate across pinned child-directory capabilities. A coordinator instantiated independently per target directory is not a shared authority. Retention/pruning remains disabled until deletion receipts, backup references and archive leases are all covered by the same authority.

## 7. RE-AUTH-003 protected effect and receipt atomicity

The current PR #301 change makes retries compare semantically and preserves the first durable completion timestamp. It does not make the protected effect and receipt one atomic commit.

For effects fully represented by local filesystem state, the effect target and receipt must be operations in the same v2 transaction intent. For external or non-transactional effects, local atomicity is impossible: require an effect adapter with a stable idempotency key equal to the authorization/effect ID, a durable queryable outcome, and a prepare/commit/reconcile contract. Recovery must query or retry the same idempotency key, never issue a second logical effect. The receipt records the externally confirmed result digest, target identity and outcome. Unknown outcome remains pending/unknown and cannot be reported completed or approved.

Owner proof consume, effect intent, effect result, receipt, and outbox acknowledgement need a documented lock order and crash matrix. A consumed proof alone is not evidence that an effect happened; a receipt alone is not evidence that an effect happened unless the adapter can verify it.

## 8. Migration order and acceptance gates

1. Implement and test exact BigInt identity ABI in C, Node-API and TypeScript.
2. Implement caller-named tombstone operations and native failpoints; keep old `.re-pin-*` entries inventory-only.
3. Upgrade coordinator to v2 operations and fresh-process recovery; retain v1 read/recovery compatibility without silently converting or deleting unknown artifacts.
4. Migrate store primary + `.last-good` and encrypted restore to one multi-target transaction; remove direct pathname rollback.
5. Migrate archive + manifest publication and verification metadata; keep retention pruning disabled until deletion is journaled.
6. Integrate protected local effects + receipts; require an idempotent adapter for effects outside the local transaction.
7. Run exact-head application/native CI and deterministic crash matrix, then obtain an independently authenticated Agent 2 review on that exact head.

Acceptance requires source inspection, all crash failpoints, fresh-process restart tests, preservation of unknown artifacts, exact-head CI, and an independent review. A green CI run or design document is not acceptance.

## 9. Supabase bridge deployment gate (read-only checkpoint)

Live project `nekhagvhliunivnqyeje` is ACTIVE_HEALTHY. Edge Function `recoin-private-bridge` is ACTIVE version 2 with `verify_jwt=true` and deployed digest `401e1f1ec8c339f92ce56c637a4bb5da2ddb4eb604c1d428c339c8d8ec5ba574`.

The deployed v2 body path calls `req.text()` before checking `raw.length`, so the check is post-buffering rather than a streaming byte cap. It passes Supabase Auth's UUID `user.id` as `p_actor_local_id`.

The live database catalog currently contains no `resolve_recursive_earth_sync_identity` function. The following RPCs were found:
- `is_recursive_earth_owner()`: SECURITY DEFINER; EXECUTE allowed to authenticated; denied to anon and service_role.
- `read_recursive_earth_recoin_snapshot()`: SECURITY INVOKER; EXECUTE allowed to service_role only.
- `commit_recursive_earth_recoin_snapshot(bigint, uuid, jsonb, text, text, text)`: SECURITY INVOKER; EXECUTE allowed to service_role only.

This is a deployment blocker for any bridge source that calls the missing identity resolver. Before any deployment is separately authorized, inspect the exact source migration/function definition, table mapping and constraints, function body, grants, actor identity semantics and owner authorization path. Do not create a migration, grant, alter RLS, deploy, rotate secrets or mutate production data as part of this preparation.

## 10. Explicit non-claims

- No C/Node-API/TypeScript implementation of journaled tombstone recovery is present in this change.
- No restore rollback migration or backup/manifest atomicity is implemented here.
- No RE-AUTH-003 atomic effect/receipt integration is implemented here.
- No Supabase deployment or migration has occurred.
- No existing PR head or history has been changed.


### Supabase source-to-live reconciliation (read-only verification)

The exact PR #295 source head `c927561f55610f3c4a0e34af9fcc8667be1d7e34` contains `supabase/migrations/20261213020000_resolve_recursive_earth_sync_identity.sql`. That migration:
- preflights `public.identities(id uuid NOT NULL, external_auth_id uuid, status text NOT NULL)`;
- requires a valid, non-partial, single-column unique index on `identities.external_auth_id`;
- creates `public.resolve_recursive_earth_sync_identity(uuid) RETURNS uuid` as `STABLE SECURITY DEFINER` with an empty search_path;
- returns the internal `identities.id` only for an active row;
- revokes execution from PUBLIC, anon and authenticated and grants it only to service_role.

The live migration inventory has seven entries through `20261206131355`; it does not contain `20261213020000`. A catalog search across schemas returned no function named `resolve_recursive_earth_sync_identity`. Live `public.identities` has the expected id/external_auth_id/status columns, but the exact unique-index predicate/validity and migration preflight still need separate verification before any migration is authorized. The live RPC grants for owner check, snapshot read and snapshot commit were inspected; the owner check is SECURITY DEFINER and authenticated-only, while snapshot read/commit are SECURITY INVOKER and service_role-only. No resolver deployment or SQL change was performed.

**Deployment gate:** PR #295's code expects the resolver RPC, but the deployed v2 Edge Function does not call it. A deployment of the PR #295 bridge code before applying the separately reviewed resolver migration will fail closed with HTTP 503 for commits. Applying that migration is a separate production schema change and is not authorized by this task.
