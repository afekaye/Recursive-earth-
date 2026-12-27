# Production integration release gates — 27 December 2026

**Branch:** `agent1/production-integration-release-gates-20261227`  
**Base:** PR #341 branch `agent1/lease-history-canonical-append-restore-20261227`, exact head `a7081eb029fb0358df942324885e41d55fee2d38`.  
**Status:** implementation contract and audit ledger only. This document does not claim that the production integrations below have been implemented.

## Non-negotiable boundaries

- Preserve PR #320–#341 branch heads and histories. No rebases, force pushes, retargeting, blanket merges, or branch deletion.
- Keep all remediation PRs OPEN/DRAFT/UNMERGED until exact-head CI, a genuine independent Agent 2 review, and explicit Owner acceptance are recorded.
- No production Supabase/database writes, schema/RLS/Auth changes, migrations, deployments, secret provisioning/rotation, permission changes, protected-record changes, backup deletion, or RECOIN transactions without separate authorization.
- Do not treat an in-memory model, Python prototype, CI pass, or a successful local write as evidence of production peer replication, cross-directory atomicity, or Owner approval.

## Current exact-head audit

| PR | Current exact head | Current state | Verified scope / remaining boundary |
|---|---|---|---|
| #320 | `dba00c45a0d9abceafe0dca83d3a8e0eacd70eb4` | OPEN/DRAFT/UNMERGED | displaced archive hardening |
| #321 | `e41e2a0cd8948b742a39675f47ff3597e05bef60` | OPEN/DRAFT/UNMERGED | cross-directory recovery contract |
| #322 | `74400fae5194ac49c9442dee8d5de4b119327ea0` | OPEN/DRAFT/UNMERGED | archive delivery acknowledgement |
| #323 | `f51e06967ab56ac32a575a0afc1c4366c7005d32` | OPEN/DRAFT/UNMERGED | receipt conflict tests |
| #324 | `c4cc3a59d85578848c1d84bbe6091819068076f0` | OPEN/DRAFT/UNMERGED | receipt conflict tests |
| #325 | `23cd675414d2996e66e09d1d4abc35f781c58230` | OPEN/DRAFT/UNMERGED | Owner proof receipt tests |
| #326 | `904c3e90aefa9d1b9055cafd03a432e53548e666` | OPEN/DRAFT/UNMERGED | Cycle 227 approval receipt prototype |
| #327 | `deebcaa4b63057051a1e573eefd7841686d9ca7d` | OPEN/DRAFT/UNMERGED | predecessor CAS/recovery contract |
| #328 | `3e80245a09862f7e5169e03388c54243a9c10c27` | OPEN/DRAFT/UNMERGED | bounded Cycle 220–227 prototype tests |
| #329 | `b36cb8ccfe1211fcf7b3a810a42a8f1615dcf0c4` | OPEN/DRAFT/UNMERGED | cross-directory root-CAS reference model |
| #330 | `6fa03b625fccf47eb3627c76df2c0dc6ffac24c5` | OPEN/DRAFT/UNMERGED | Cycle 226 approval candidate binding |
| #331 | `d31e7423834f7941df877fb9fc08998e7e2ce4f7` | OPEN/DRAFT/UNMERGED | strict Cycle 220 replay prototype |
| #332 | `48310433702b4b36453d3fedb0cb645c9260ad71` | OPEN/DRAFT/UNMERGED | consolidated Cycle 220–227 replay |
| #333 | `d99f3b4f3c3711be83ef9a5c5882323ebf81d4a3` | OPEN/DRAFT/UNMERGED | Cycle 226 Owner binding integration |
| #334 | `e35690aca07f12bc35bd115013fd5cff66217041` | OPEN/DRAFT/UNMERGED | root-journal coordinator prototype |
| #335 | `597477db65679b798ac63e9daff1a9868c30e601` | CLOSED/UNMERGED | superseded; preserve branch history |
| #336 | `4bba2bd53b98f8cb128da00282250d15c8ba4ba8` | CLOSED/UNMERGED | superseded; preserve branch history |
| #337 | `1bb8d9e16726fb02f5b02319b3538ec7c90ad351` | OPEN/DRAFT/UNMERGED | preserve foreign occupant on pinned rename race |
| #338 | `7dbdf69a91d02dbf3364dc53646b0b89a1267c5c` | OPEN/DRAFT/UNMERGED | predecessor CAS, mount identity and root-gate design |
| #339 | `43570ce1e9cd6ee6a90ce001be313f903af618b8` | OPEN/DRAFT/UNMERGED | production encrypted-restore proof gate only |
| #340 | `87ff26b3580abff49fe9385186bf377d9c02f581` | OPEN/DRAFT/UNMERGED | durable Python outbox reference model only |
| #341 | `a7081eb029fb0358df942324885e41d55fee2d38` | OPEN/DRAFT/UNMERGED | Python lease-history canonical-journal reference model only |

No review submissions were returned for PR #334, #338, #339, #340 or #341 in the latest review-list query. No genuine independent Agent 2 review is evidenced.

## Audit findings and implementation contracts

### A. Cycle 220 emergency-stop replication

**Current state:** PR #331 is a strict-replay Python control-journal prototype; PR #340 is a separate fsync-backed Python peer-outbox prototype. Neither is connected to the production TypeScript server/store or native descriptor capability.

Required production composition:

1. The canonical stop append must first durably commit the immutable local stop event (sequence, operation ID, event hash, prior hash, Owner authorization evidence and quorum-unavailable/pending state) before any network send.
2. A deterministic outbox intent must be derived from that committed event, not from caller-supplied stop data. Bind protocol version, stop sequence, operation ID, event hash, peer-set version, quorum policy version, expiry and idempotency key.
3. Persist the outbox intent through the retained store-root native descriptor capability and the same root transaction journal/gate as the canonical stop event. A crash may leave a committed local stop with a pending outbox; it must never produce a false replicated/cleared state.
4. Use a configured, authenticated peer transport with peer identity pinning, per-peer key IDs and rotation policy. Acknowledgements must bind the exact intent hash, stop sequence, peer identity, peer epoch, acknowledgement time and nonce; reject replay, wrong-peer, stale, duplicate, malformed and unauthenticated acknowledgements.
5. Persist every acknowledgement and retry schedule before exposing updated replication state. Quorum must be derived from the immutable membership/policy snapshot in the stop event.
6. On startup, replay the canonical stop journal and outbox under the root gate, validate the complete hash chain and acknowledgement signatures, then resume due retries. Network I/O occurs only after durable retry intent is recorded and outside filesystem locks; the result is committed under the gate with a compare-against-intent check.
7. Emergency stop remains latched until a separate authorized resume/clear event is committed. Peer quorum evidence alone cannot clear it.

Required tests: child-process restart at every append/outbox/ack/retry boundary; duplicate and reordered transport delivery; forged/replayed/wrong-peer acknowledgements; key rotation; peer membership changes; quorum-policy changes; network timeout after remote acceptance; journal corruption; disk-full/fsync errors; clock rollback; no-network startup; and proof that pending or unknown delivery never appears replicated.

### B. Lease history in production TypeScript

**Current state:** PR #341 modifies only `docs/prototypes/innovation_engine_journal_model.py` and Python tests. The fetched production `server/store.ts` has no innovation-engine canonical journal, lease-history binding, or `withConsistentRead` coordinator call. Do not report the prototype as production integration.

Required production work:

1. Identify the authoritative TypeScript canonical journal module and all append, grant, export, restore, migration, and replay entry points. If no production module exists, explicitly identify the missing service boundary rather than silently creating a parallel source of truth.
2. Make the verified lease ledger a required dependency for the production journal. Remove or hard-fail every bypass grant path once history mode is enabled.
3. Validate a candidate lease-history append against a cloned/transactional ledger and the same durable transaction as the canonical lease record; only publish current lease state after both validate and commit.
4. Before mutating event/task/idempotency state, validate event task, layer, epoch and timestamp against the exact historical grant and expiry window.
5. Export the history with the canonical journal under a strict bounded schema. Restore must require the production certificate verifier, validate the entire chain, voter/quorum configuration, current lease equality, and every event reference before publishing restored state.
6. Preserve explicit legacy compatibility only for identified legacy schema versions; do not infer or auto-upgrade an unbound journal into trusted history.

Required tests: TypeScript unit tests, real store restart, concurrent grant/append races, duplicate operation IDs, stale epochs, time boundaries, malformed certificates, verifier outage, interrupted durable commit, and restore rejection with no partial in-memory or disk mutation.

### C. Cross-directory coordinator and universal reader/writer gate

**Current state:** PR #334 supplies a root-journal coordinator prototype; PR #338 documents the predecessor check-to-rename race, mount-identity limitation and root-gate adoption contract. The existing `RecursiveEarthStore` in `server/store.ts` shown on the PR #341 lineage has path-based persistence and backup operations and does not construct or use `NativeCrossDirectoryTransactionCoordinator`. The PR #338 design explicitly says it does not migrate all production call sites.

Required implementation:

1. Keep the existing `dataFile`, `.last-good`, local backup, quarantine, staging, audit archive, displaced checkpoint and Owner-proof paths unchanged. Open the common retained root by descriptor and bind every existing directory as a named participant; do not move or rename data to fit the prototype.
2. Define root-participant/nested-participant semantics: one exclusive root lock/generation journal; deterministic participant lock order; reentrant transaction context only for the same operation; no nested independent root transaction; readers must acquire the same root gate and recover before reading.
3. Route every store state reader/writer, `.last-good` path, backup manifest/archive reader/writer, audit archive, quarantine, displaced checkpoint, staging cleanup, Owner-proof ledger and restore/rollback through the gate. A partial call-site migration is not a consistent-read guarantee.
4. During migration, fail closed on any direct path-based mutator or reader that bypasses the root transaction context. Add an explicit read-only inventory/test that fails when new bypass call sites appear.
5. Bind participant identity to exact device/inode and mount-unique identity where available. If the ABI lacks a valid mount ID, fail closed for cross-mount assumptions; do not substitute device ID as mount identity.
6. Treat predecessor verification plus rename as serialized-writer protection only while exclusive namespace ownership and mandatory broker gating are enforceable. Do not call it kernel-atomic inode CAS. If hostile same-UID writers remain in scope, define the broker/UID boundary or stop and retain evidence.
7. Retain journals, receipts, tombstones and ambiguous staged objects until recovery is proven. No automatic deletion of displaced or uncertain occupants.

Required tests: all production call sites instrumented; parallel reader/writer consistency; two-root and nested transactions; crash after each stage/journal/tombstone/publication/receipt/unlink/fsync boundary; fresh-process recovery; disk-full and I/O errors; mount mismatch; predecessor race; foreign occupant preservation; lock-order/deadlock stress; and repeated-generation receipt validation.

### D. Owner proof and pending_unknown reconciliation

**Current state:** PR #339 gates the encrypted staged-import restore confirmation route. It does not gate every privileged route, and proof consumption and restore are not one atomic transaction. A crash after effect commit but before effect receipt publication can leave `pending_unknown`.

Required lifecycle:

- Enumerate privileged routes from server registration and store mutation call sites; classify each as read, reversible mutation, irreversible/destructive mutation, secret/permission operation, backup/restore, or RECOIN operation.
- Bind a one-time proof to authenticated Owner identity, current session generation, exact route/action, canonical request digest, target record/resource identity, expected predecessor/version, expiry, nonce and authorization ID. Derive these values server-side; never trust request body scope.
- Reserve proof durably before the operation. Revalidate Owner/session, scope, expiry and expected predecessor immediately before commit. Consume/commit proof and effect in one root-coordinator transaction whenever both are in the local namespace.
- For effects outside the local transaction domain, use a durable operation intent and an idempotent effect receipt protocol. A timeout or crash after dispatch is `pending_unknown`, not failure and not permission to replay.
- Reconciliation is read-only first: query the authoritative effect system using the stable operation ID and compare exact resource version/digest. If the effect is proven committed, append a verified completion receipt; if proven not committed, append a terminal-not-applied receipt and require a fresh proof before retry; if the result is ambiguous/unavailable, retain `pending_unknown`, block replay, alert Owner and require explicit adjudication. Never infer non-application from a timeout.
- Record who reconciled, evidence source, exact resource identity/version/digest, time, decision and verifier result. Reconciliation must be idempotent and append-only.

Required tests: crash before reservation, after reservation, before effect, after effect, before receipt, after receipt; duplicate requests; stale session; Owner demotion/revocation; wrong request digest; resource predecessor conflict; verifier/key unavailable; authoritative-system outage; ambiguous effect; and proof that no automatic replay occurs from unknown state.

## Native C / Node-API / TypeScript crash and power-loss qualification

Existing PR #338 tests exercise selected child-process crash boundaries and fresh-process recovery for the prototype coordinator. They do not prove complete production call-site adoption, strict kernel-atomic predecessor CAS, mount-unique ABI, or real power-loss durability on physical storage.

Release evidence must distinguish process termination from power-loss simulation. Require deterministic failpoints at every write/fsync/rename/unlink/close boundary; child-process restart; filesystem fault injection; VM/block-device power-cut or equivalent documented harness; fsck/remount validation; exact byte/hash verification; native descriptor lifetime/close/unlock tests; C and Node-API BigInt round trips beyond JS safe integer; seconds+nanos and mount identity validity; concurrent hostile/cooperating writer tests; and reproducible CI artifacts. A passing process-crash suite alone must not be called power-loss qualification.

## Agent 1 / Agent 2 independence

Agent 1 may author and test implementation candidates. Agent 2 must be a distinct, authenticated GitHub account with an actual review submission on the exact PR head, independently checking source, threat model, tests, failure paths and evidence. The PR author or repository-owner account cannot satisfy Agent 2. No reviewer identity is assumed here; do not self-approve or fabricate a review. If no independent reviewer can be established, keep the draft held and report the blocker.

## Progress and acceptance

- Canonical ledger last recorded blob: `8d828ca0efa705434e76dbaeb6ff6cfc5d3621aa`.
- Accepted cycles: **162/500 (32.4%)**; last accepted numbered cycle: **219**.
- Cycles 220–227 are remediation findings/prototypes and are not accepted cycles.
- Whole-platform completion: **NOT MEASURED**. Audit coverage is not development completion.
- No ledger update or cycle acceptance is made by this branch.

## 27 December 2026 source-tree feasibility recheck

The complete Git tree for `agent1/production-integration-release-gates-20261227` was fetched from GitHub with `recursive=1`. GitHub reported `truncated=false` and 374 tree entries. This is a repository-tree inventory, not a runtime inspection.

Observed source facts at this branch:

- The tree contains no `.c`, `.h`, `.cc`, `.cpp`, `.node`, `.gyp` or `.rs` files. Therefore this branch has no checked-in native C/Node-API implementation to extend or qualify. Native C/Node-API crash or power-loss qualification cannot honestly be claimed from the current source tree.
- The only innovation-engine implementation files found are Python prototypes under `docs/prototypes/`; the other innovation-engine files are design/audit Markdown. No production TypeScript innovation-engine journal, lease-history module, canonical control-event service, peer transport, or startup replay worker is present in this tree.
- The fetched production `server/store.ts` has the existing RecursiveEarthStore and path-based backup/persistence behavior, but no innovation-engine journal or cross-directory coordinator construction/use. It cannot safely become a canonical innovation journal merely by adding a second unreferenced module.
- `server/backupManager.ts` still provides path-based helpers such as `atomicWriteFile`; no universal root transaction gate is present in the inspected production call sites.

**Implementation hold / next prerequisite:** before production integration can be made safely, the repository needs an Owner-approved production service boundary and source architecture for the innovation journal and native storage module, plus a build/test target for the native addon. Creating a parallel TypeScript journal disconnected from any production routes would be misleading; claiming a native port without native source/build support would be false. The next implementation slice should first establish the authoritative TypeScript journal contract and native package/build boundary in an isolated branch, then wire it into the server lifecycle and existing store/backup roots. Do not change data paths or production secrets as part of that bootstrap.

This inventory does not change accepted-cycle count and is not counted as development completion.
