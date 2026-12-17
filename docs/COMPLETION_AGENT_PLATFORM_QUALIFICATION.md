# Completion-agent cross-platform durability qualification matrix (Agent 1)

Status: qualification plan only. No Linux, macOS or Windows runtime test was run by this document. Passing CI on a hosted runner is not proof of filesystem or power-loss durability on all supported filesystems.

## 1. Scope and release rule

The completion-agent journal and any future local durable adapter must be qualified independently on Linux, macOS and Windows before a platform is declared supported for durable task, approval, worker-revocation or audit state.

Qualification is specific to:
- OS version and architecture;
- filesystem type and mount/options;
- local vs network/removable/virtualized storage;
- runtime and filesystem library versions;
- directory and file permission model;
- process model and locking primitive.

Do not generalize results from one filesystem or CI runner to all configurations. Network filesystems and synchronized folders remain unsupported until separately qualified.

## 2. Common invariants

Every supported target must demonstrate:
1. Exclusive lock acquisition across independent processes.
2. Lock ownership token is verified on release; another process's lock is never removed.
3. A failed lock acquisition never proceeds with writes.
4. Temp file is created in the target directory with exclusive creation and restrictive permissions.
5. Partial write, file flush/fsync, rename/replace and directory metadata durability are handled with explicit outcomes.
6. Pre-activation crash preserves the prior committed generation.
7. Post-activation uncertainty is reported as `commit_uncertain`, not falsely as success or failure-before-commit.
8. Reopen/read-back validates checksums, schema, revision continuity and event/task consistency.
9. Symlink/path replacement and parent-directory substitution cannot escape the configured data root.
10. Resource limits prevent unbounded snapshot, archive, event and orphan-file processing.
11. Revocation and anti-rollback high-water marks cannot be silently rolled back by restoring older data.
12. No unsupported filesystem is silently treated as qualified.

## 3. Platform-specific test matrix

| Area | Linux | macOS | Windows |
|---|---|---|---|
| Lock primitive | Test `O_EXCL` lock creation and, if adopted, `flock`/fcntl semantics on supported local FS | Test exclusive-create and any OS lock API on APFS/HFS+ configurations declared supported | Test exclusive-create and any Windows-native locking API; verify sharing modes and handle lifetime |
| Atomic replacement | Verify same-volume rename/replace semantics and directory fsync support on declared filesystems | Verify APFS rename/replace and directory metadata flush behavior; document unsupported fsync behavior | Verify ReplaceFile/MoveFileEx or selected runtime replacement semantics, sharing violations and antivirus/indexer interference |
| Durability | File fsync + directory fsync; document filesystem/mount caveats | File flush and directory durability behavior; document platform API limitations | FlushFileBuffers and directory/volume semantics; document what cannot be guaranteed by Node/Bun runtime |
| Permissions | umask, mode 0600, ownership, ACL and symlink tests | POSIX permissions, ACL, sandbox and quarantine metadata tests | DACL inheritance, owner, restricted ACL, reparse points and file attribute tests |
| Path safety | symlink, bind mount, case-sensitive path and parent swap | symlink, firmlink, APFS case-sensitive/insensitive volume and parent swap | junction, symlink, reparse point, drive/UNC path and case-insensitive collision tests |
| Process crash | SIGKILL at every write/rename boundary; restart and reconcile | forced process termination at every boundary; restart and reconcile | TerminateProcess/job-object kill at every boundary; restart and reconcile |
| Concurrent processes | independent processes race lock/CAS | independent processes race lock/CAS | independent processes race lock/CAS; test Windows file sharing conflicts |
| Resource limits | bounded files/events and descriptor exhaustion | bounded files/events and descriptor exhaustion | bounded files/events and handle exhaustion |
| Clock/PID assumptions | PID reuse, namespaces, reboot identity | PID reuse, launchd/process identity, reboot identity | PID reuse, process IDs, reboot identity and service sessions |

The matrix is a checklist, not a claim that each listed primitive is implemented or interchangeable across platforms.

## 4. Required failure injection per platform

For each supported OS/filesystem combination, inject:
- lock create: existing lock, permission denied, sharing violation, partial metadata write;
- temp create: collision, symlink/reparse-point substitution, no space, quota exhaustion;
- write: short write, ENOSPC/disk full, EIO, process termination;
- flush: file flush/fsync failure, handle invalidation, power interruption where lab facilities exist;
- replacement: rename/replace failure, target locked/open, cross-volume path rejection;
- directory durability: directory flush unsupported/fails, post-replace crash;
- read-back: missing file, short read, malformed JSON, digest mismatch, wrong generation;
- release: wrong lock token, unlink/delete denied, handle close failure;
- recovery: active/paused writer, abandoned lock, orphan temp, changed evidence bytes, concurrent recovery attempt;
- restore: stale generation, missing revocation tombstone, old approval replay and duplicate idempotency key.

The test harness must record the exact injected boundary and resulting bytes/digests. Tests that simulate exceptions do not prove actual power-loss behavior.

## 5. Filesystem support declaration

For each qualified configuration, record:
- OS name/version/build, architecture, runtime version;
- filesystem and mount/options;
- storage medium and virtualization/container layer;
- exact lock and replacement primitives;
- file and directory flush APIs used;
- permissions/ACL configuration;
- test commit SHA, workflow/run URL, test command and result;
- crash/fault injection method;
- observed guarantees and unsupported cases;
- independent reviewer and qualification date.

If directory flush is unavailable or its semantics cannot be established, the adapter must downgrade its stated durability guarantee and must not claim power-loss-safe commit.

## 6. Acceptance gates

A platform/filesystem combination is supported for production durable state only when:
1. All common invariants pass.
2. All platform-specific tests pass on the declared configuration.
3. Crash/reopen and multi-process concurrency tests pass.
4. Security review accepts path, permission, lock and fencing behavior.
5. Backup/restore and anti-rollback tests pass.
6. Operational documentation identifies unsupported filesystems and recovery procedure.
7. The Owner explicitly approves any production use.

Until then, platform status is `NOT QUALIFIED`. A green cross-platform typecheck or build is not durability qualification.

## 7. Current status

- Linux: not qualified by this packet.
- macOS: not qualified by this packet.
- Windows: not qualified by this packet.
- Network/synchronized filesystems: unsupported pending separate qualification.
- No production local durable adapter is selected or enabled.

## 8. Repository environment discovery (read-only, 2026-12-17)

The following repository evidence was inspected to avoid mistaking CI for the deployment target:

- `README.md` at the reviewed PR head identifies the application as an Express/TypeScript server with local durable state and backup/recovery, plus a typed Supabase compatibility adapter. It says Bun is used by GitHub Actions and a compatible Node.js runtime is needed for deployment targets that run the Express server.
- `.github/workflows/recursive-earth-verify.yml` uses `ubuntu-latest`, Node.js 22 and Bun. This establishes the hosted verification runner only. It does not establish the Owner's deployed OS, filesystem, mount options, storage medium, container/VM layer or service identity.
- The same README describes the existing Netlify site as an unconfigured shell without a GitHub repository link, build settings, environment variables or published deploy. It also warns that static-only Vite hosting omits the API and ephemeral server storage is not durable. This document does not select Netlify or authorize configuring/deploying it.
- The repository's root `.env.example` names a local backup root (`RECURSIVE_EARTH_BACKUP_ROOT=backups`) but does not identify the actual runtime path, filesystem or storage provider.
- No deployment target can be responsibly inferred from these files. Linux remains only the current CI runner OS, not a qualified or confirmed production target.

Source identities inspected:
- PR-head README blob: `b5c55ec59d0fc049f17bbfcf075bb5e59a5d2612`.
- PR-head verification workflow blob: `5026d7d86d7627207921060e0cdc8c2b5625595f`.
- PR-head environment example blob: `89fa345c153a0069450df26d49ba433364857e0f`.

Next environment evidence must come from the actual intended runtime or its Owner/operator: OS/version/architecture, filesystem/mount/options, local vs network/virtualized storage, Node/Bun versions, service identity/ACLs, configured data and backup roots, and backup/restore location. Do not request or expose secret values. Until this is supplied and independently checked, all deployment platforms remain NOT QUALIFIED.

## 9. Netlify account state recheck (read-only, 2026-12-17)

The connected Netlify account was queried for the named existing project `recursive-earth-app`:

- Project record exists (site ID `539b7356-3083-46fc-aae7-3b4dfac42310`).
- Project listing reports a current-deploy state but does not provide a deploy object or commit identity.
- The read-only deployment listing returned **no deploys found** and no active deploys.
- Therefore there is no verifiable published deployment or deploy commit from this account response. The project record alone does not establish a running Express server or persistent storage.
- No build settings, runtime, filesystem, volume, service identity, backup path, or storage mount were changed or inferred.
- This supports retaining the status: deployment target NOT ESTABLISHED; Linux/Windows/macOS and all storage configurations remain NOT QUALIFIED.

This was a read-only account inspection only. No deploy was triggered, no site setting or environment variable was changed, and no secrets were requested or read.
