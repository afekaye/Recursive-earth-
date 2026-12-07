# Authentication Session Lock Replacement — Implementation-Ready Design

**Cycle:** 137  
**Scope:** local authentication-session persistence and revocation serialization in draft PRs #33 and #36.  
**Method:** read-only inspection of exact open PR heads and regression tests. No source, lock file, session record, signing key, database, or deployment was changed.

## Executive decision

The current directory/PID and exclusive-file-create locks are not safe foundations for authentication-session concurrency and recovery. Do not add more timestamp checks, PID checks, or rename retries. Replace path-based stale-lock reclamation with an operating-system-owned lock primitive or a transactional persistence backend.

**Recommended target:** one authoritative `SessionPersistence` repository, with a platform-specific lock adapter for supported single-host local filesystems. The lock is held by an open OS handle and released by the kernel when the process exits. The lock file is stable and is never deleted during normal release. Unsupported or unverified platforms fail closed.

This design preserves the existing durable session commit/recovery-marker protocol. A released process lock does not mean an interrupted session commit is safe; the recovery marker remains the separate integrity gate.

## Exact evidence

### PR #33 — session repository

- Current draft head: `10257a9be088905968bbc89062aea0d87f4677ce`.
- `server/sessionRepository.ts` blob `015583e1d3b528b03bff60d9cd43152acff7006c`, lines 105–139: `acquireLock()` creates a `.lock` directory, writes `owner.json` with PID/time, reads owner metadata after contention, and automatically renames/removes a stale lock path.
- The stale-owner check and the later `renameSync(lockPath, abandoned)` are separate filesystem operations. A waiter can observe an abandoned owner, pause, then rename a new live owner's directory after release/reacquisition. Atomic rename does not make the prior check and rename one atomic ownership operation.
- `tests/sessionRepositoryRecovery.test.ts` blob `c94917427385ee5e5312a66187b47d52c6e4e503` covers dead-PID reclamation, incomplete metadata, a live-PID timeout, interrupted durable commits and filesystem failure injection. It does not include a deterministic stale-observation → owner-release → new-owner-acquire → waiter-rename race test.
- The existing `.recovery-required` marker, file fsync, directory fsync and fail-closed startup behavior are valuable safeguards and must be preserved. They do not repair the lock ownership race.

### PR #36 — application-state/revocation lock

- Current draft head: `fddf85ac5fe2c1071e1e627d05f82366486a97b9`.
- `server/store.ts` blob `736ce82359eba815c354cd356c7274ae1c2ad380`, lines 2583–2640 and 2880–2921: writers acquire a lock by exclusive file creation (`openSync(..., 'wx')`), then close the descriptor and remove the lock path. A process crash can leave the path permanently present. Closing before unlinking also permits a release/reacquisition race in which the prior owner can remove a new owner's lock path.
- `persistToDisk()` includes an internal `sessionRevocationLockHeld` bypass flag so a revocation operation can call the ordinary state writer while already holding the lock. This couples authentication revocation to general application-state persistence and creates a second session/revocation authority.
- `ws1_ws2_hardening.test.ts` blob `9d527b9928d17c3b7fd0c5498be5bbc9f8924871` tests same-process concurrency, multiple store instances, contention and stale-snapshot preservation. It does not test process death while holding the lock or deterministic release/reacquisition of the same path.

## Root causes

1. Lock ownership is inferred from mutable path metadata (PID and timestamps) rather than held by a kernel lock object.
2. Lock reclamation is a check-then-rename sequence; there is no atomic compare-and-swap over the lock directory's identity.
3. PR #36 treats a filesystem pathname as an exclusive lock and deletes it after closing the descriptor, which creates crash and ownership-handoff hazards.
4. Session issue/authorize/revoke responsibilities are split between PR #33's dedicated session repository and PR #36's ordinary application-state snapshot. This permits competing authorities and makes it harder to prove revocation cannot be resurrected by a stale state writer.
5. Tests cover important crash and contention cases but omit the exact adversarial ownership-handoff race and process-kill lock release.

## Target architecture

### A. One authoritative session/revocation repository

- `SessionPersistence` is the only authority for session issuance, authorization, exact-token revocation and upstream session-wide revocation.
- All authentication middleware, logout paths and refresh/revocation checks use this interface.
- Remove revocation IDs from ordinary application-state snapshots as an authentication authority. General state writes must not be able to add, remove or resurrect session records.
- Eliminate the `sessionRevocationLockHeld` boolean bypass. The session repository owns its transaction/lock lifecycle internally; no public or cross-domain caller can claim that a lock is already held.
- Keep Owner authorization separate: a valid session does not itself grant Owner, sector, hardware, export, descendant or financial capabilities.

### B. Local OS lock adapter

Define a small asynchronous interface such as:
- `acquireExclusive(resourcePath, timeout, abortSignal) -> LockLease`
- `LockLease.release()` is idempotent and releases the exact OS handle acquired by that lease.
- The adapter never infers ownership from PID/time files and never renames or unlinks the lock file.
- The stable lock file is opened with restrictive permissions and no-follow/symlink protections where supported; it is verified as a regular file. It remains present across normal release.
- All readers and writers that require cross-process consistency use the same lock adapter and the same canonical resource identity.
- If lock acquisition, handle verification or release is uncertain, the repository fails closed and records a bounded diagnostic without exposing session data.

**Candidate platform implementations — not yet selected or tested:**
- Linux and Android/Termux: POSIX advisory locking (for example, `flock`) through a maintained native binding or a reviewed small native adapter. Android must be tested on the actual Termux Node ABI and filesystem.
- macOS: POSIX advisory locking through a supported adapter, tested on the intended filesystem.
- Windows: a dedicated `LockFileEx`/equivalent handle-based adapter. Do not claim Windows support by substituting directory creation or PID-based stale cleanup.
- Unknown OS, unsupported native build, or unverified/network filesystem: fail closed until a verified adapter is available.

POSIX advisory locks are generally local-filesystem coordination primitives; do not assume reliable semantics on NFS/SMB or arbitrary shared mounts. All participating processes must obey the same lock protocol.

### C. Preserve commit/recovery semantics

- Keep the current durable `.recovery-required` marker protocol and its strict file/directory fsync requirements.
- Acquire the OS lock before inspecting the marker or reading authoritative session bytes.
- Read and validate the authoritative file while holding the lock.
- Stage the candidate, write and fsync the temporary file, atomically rename, fsync the parent directory, then remove and fsync the marker only after the commit is fully verified.
- If a process dies, the OS releases its lock handle automatically. If it died after the durable marker was written, the next process acquires the lock and then refuses authentication because the marker remains. Operator recovery remains mandatory.
- Never automatically clear a recovery marker or rewrite uncertain session data as part of lock acquisition.

### D. Multi-host alternative

A local OS lock is not a distributed lock. If multiple hosts/containers must share sessions, use one transactional shared persistence authority:
- Preferred future direction: private Supabase/PostgreSQL session table plus narrowly scoped transactional RPCs, only after separate Owner approval, disposable integration tests, grants/RLS review, backup/restore plan and migration approval.
- Alternative: a dedicated transactional session service/database with unique constraints and atomic issue/revoke/authorize operations.
- Never mount a local JSON session file over an unverified network filesystem and claim multi-host correctness.

### E. Alternative if native locking is not viable

Use a local SQLite session repository with transactions and unique constraints, provided a supported SQLite driver is available and verified on every target platform. Keep the current session JSON file immutable as a preserved migration source/backup; import only after exact hash/record reconciliation and Owner approval. Do not use SQLite as a multi-host database over arbitrary shared filesystems.

A single-process-only deployment can be a temporary constrained mode only if deployment is explicitly configured and independently verified to run exactly one server writer, all worker/cluster/replica paths are disabled, and unsupported second instances fail startup. This is not a substitute for a robust multi-process lock where multiple processes may share the file.

## Implementation sequence

1. Reconcile PR #33 and #36 so there is one session/revocation source of truth before changing locking.
2. Define the lock adapter interface and supported OS/filesystem matrix.
3. Build isolated platform adapters; keep unsupported targets fail-closed.
4. Add deterministic process-level race tests and kill/restart tests before wiring the adapter into session persistence.
5. Integrate the adapter only in the dedicated session repository; remove the app-state revocation lock/bypass after proving all call sites use the session repository.
6. Preserve session files, recovery markers, signing keys and backups. Drain all old processes before any controlled lock-format transition; inspect existing lock artifacts manually. Never automatically delete old lock directories/files.
7. Run exact-head type checks, complete auth/persistence tests, multi-process tests, filesystem failure injection and platform CI.
8. Obtain independent security review and Owner approval before merge, migration, production configuration or deployment.

## Mandatory verification matrix

| Test | Required result |
|---|---|
| Deterministic stale observation/reacquisition race | A waiter can never displace a newly acquired live lock |
| Lock file identity | Stable lock inode/path remains; normal release never unlinks it |
| SIGKILL while holding lock | Kernel releases lease; another process can acquire after death |
| Crash after durable marker, before data rename | New process obtains lock but remains blocked by marker |
| Crash after rename, before marker removal | New process remains blocked; no guessed commit/rollback |
| Concurrent issue/authorize/revoke | No lost session, no unauthorized session, no revocation resurrection |
| Ordinary app-state writer concurrent with logout | Cannot modify or resurrect session/revocation state |
| Lock release exception/duplicate release | No second owner's lease can be released by the first owner |
| Symlink/permissions/hard-link adversarial cases | Fail closed; no session file or external target modified |
| Unsupported platform/filesystem | Explicit startup failure; no unsafe fallback |
| Linux, Android/Termux, macOS, Windows | Platform-specific CI and device tests pass for each claimed support target |
| Multi-host attempt | Local adapter explicitly rejects/does not claim distributed correctness |

The tests must use independent processes and barriers, not timing-only sleeps. Include randomized stress only as supplemental coverage, never as a substitute for deterministic race tests.

## Data preservation and rollback

- Preserve the existing session JSON file, all backups, `.recovery-required` markers and signing-key configuration.
- Do not rewrite or migrate sessions as part of the lock-only prototype.
- Keep old lock artifacts untouched until all processes are stopped and an operator has inspected them.
- Rollback must stop all writers, preserve the candidate and original files, restore the prior adapter/configuration only if session bytes and marker state are verified, and force reauthentication if signing-key continuity is uncertain.
- No session store reset, key rotation, or mass logout is authorized by this design.

## Approval and status

**Owner approval required:** dependency/native adapter selection, session persistence architecture changes, PR changes/merges, deployment topology, SQLite or Supabase schema/RPC work, migration, key rotation and production activation.

**Status:** inspected; root causes confirmed on current draft heads; implementation-ready replacement architecture and alternatives designed; awaiting Owner approval; not implemented; not runtime-tested; not independently verified. No code, dependency, session, lock artifact, database, key, backup or deployment changed.

**Exact next action:** Owner review of the single-authority decision and target platform matrix. After approval, implement the lock adapter and deterministic process-race harness in an isolated branch; do not merge or deploy until the full verification matrix passes.

## Cycle 138 call-site reconciliation — duplicate revocation authority confirmed

A follow-up trace of the PR #33 authentication call sites confirms that the dedicated `SessionPersistence` boundary is not yet the sole revocation authority:

- PR #33 `server.ts` blob `2a1301ed6ade819c557fed90043b894518b0b861`, lines 69–70: the active adapter is `LocalSessionPersistence(new SessionRepository())`.
- Lines 202–216: signed-token authentication checks `store.isSessionRevoked(payload.sid)` **and then** calls `sessionPersistence.authorize(...)`.
- Lines 683–705: logout first persists revocation through `sessionPersistence.revoke(...)`, then calls `store.revokeSession(req.sessionId)` as a second revocation write. The return value from the second call is not checked before the successful response.
- The Supabase adapter exists but is not wired as the active adapter; the PR explicitly leaves its proposed database path unwired.

**Interpretation:** the dedicated repository already provides the authoritative durable session check in the proposed architecture, but legacy application-state revocation remains an additional gate/write. This is not a newly counted issue; it confirms the competing-authority root cause already addressed by this design. It also means the phrase “session boundary isolated” must not be read as fully achieved until all legacy `store.isSessionRevoked` and `store.revokeSession` authentication call sites are removed or explicitly limited to a documented legacy compatibility period.

**Required acceptance addition:** add route-level tests proving that authentication and logout consult exactly one authoritative session/revocation repository; ordinary state persistence failures cannot override or resurrect a session; and a successful logout cannot be reported based on a partial write to one of two stores. Do not remove the legacy check until the dedicated repository's complete authorization/revocation behavior is verified and migration/compatibility approved.

## Cycle 158 route-level revalidation — Owner project archive bypasses SessionPersistence

The custom /api/owner/project-archive route in PR #33 server.ts blob 2a1301ed6ade819c557fed90043b894518b0b861, lines 1937–1952, still manually verifies the HMAC token and checks store.isSessionRevoked(payload.sid). It does not call sessionPersistence.authorize() for the local token, nor does the Supabase fallback consult the dedicated repository. The main branch has the same custom path at lines 1791–1805.

This is a concrete special-route manifestation of the competing session/revocation authority issue already tracked as R-005/RE-028 family; it is not assigned a new finding ID or counted separately. If a session is revoked in SessionRepository but the legacy store revocation write is absent or failed, the project archive route can still accept the signed token. The custom cookie-download path must use the same authoritative session validator as every other protected route.

**Acceptance addition:** add route-level tests for (1) local HMAC session revoked only in SessionRepository, (2) local session revoked in both repositories, (3) Supabase session revoked in SessionRepository, (4) expired/suspended Owner, and (5) valid Owner session. The archive route must reject every revoked/expired/suspended case and accept only the valid case. Do not use legacy store revocation as a fallback authority. No source or session state changed during this review.
