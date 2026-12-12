# Recursive Earth native archive service process — security design

Status: **design and test-only qualification; not implemented or deployed**.
Scope: PR #199 / Issue #200 synthetic native archive work only.

## 1. Security objective and explicit non-goals

Move all native archive filesystem authority into one narrowly scoped Linux service process with an OS-managed identity distinct from every application, plugin, worker, shell, and other untrusted process. The service owns the archive root and quarantine state. Clients submit bounded archive-domain requests; they never submit filesystem paths, file descriptors, arbitrary syscalls, or caller-selected cleanup names.

This design does not authorize general cleanup. It specifies a future boundary and the recovery contract that must pass tests and independent review before any destructive caller is enabled. Existing archive data remains retained.

The trust boundary does not defend against host root, kernel compromise, a malicious service binary, or a service-process exploit that obtains the service UID. Those are privileged/service compromise cases and require separate controls and incident recovery.

## 2. Process and identity model

### Archive service

Run one service under a dedicated, non-login static service UID/GID that is distinct from every application, plugin, worker, shell, and other untrusted process. Do not use `DynamicUser=yes` for this Linux `openat2` implementation: systemd makes `DynamicUser=yes` imply `RestrictSUIDSGID=no`, whose seccomp policy returns `ENOSYS` for `openat2` because it cannot inspect the indirect `struct open_how` argument. The exact-head qualification therefore uses `DynamicUser=no`, explicit `User=`/`Group=`, and `RestrictSUIDSGID=no`. Keep `NoNewPrivileges=yes`, an empty capability set, a private mode-0700 `StateDirectory=`, and no supplementary groups. Provision and protect the dedicated account as an OS-level service identity; never reuse an application account. No interactive login, shell, SSH key, cron entry, user-controlled executable, or plugin runs under it.

The service is the only process allowed to open the configured archive root. Its startup sequence is:

1. systemd creates the private state/runtime directories with mode 0700.
2. The service starts directly under its dedicated service UID/GID with no ambient or bounding capabilities.
3. It opens the archive root by trusted ancestor traversal and verifies the pinned descriptor with `fstat`: directory, effective UID owner, and no group/other permission bits.
4. It opens the quarantine and journal directories through child capabilities and applies the same private-root check.
5. It acquires the archive writer lock, verifies the manifest and every referenced segment, replays the recovery journal read-only, and resolves only safe no-collision restoration cases under the rules below.
6. Any malformed/partial journal tail, generation mismatch, identity mismatch, ambiguous filesystem result, or restore collision sets a durable unresolved-recovery state. The service remains read-only for cleanup and does not unlink or overwrite candidates.
7. Only after successful recovery validation does it notify systemd that it is ready to accept archive-domain requests.

Do not use PID scans or a process-name allowlist as proof that the UID is exclusive. They are race-prone observations. The enforceable boundary is the dedicated non-login service account, service-manager launch policy, private state/runtime directory ownership, no supplementary groups or login access, `NoNewPrivileges=yes`, and the fact that untrusted code cannot launch under the service identity. `RestrictSUIDSGID=no` is required for this `openat2` systemd profile; it is not treated as a privilege boundary because `NoNewPrivileges=yes` and the empty capability set remain enforced. Host root remains trusted.

### Application and plugin processes

The application backend, plugin workers, desktop workers, and user-facing processes must run under identities distinct from the archive service. A plugin must never be loaded into the archive service process. The archive service must not load application modules, plugins, scripts, templates, user-provided native libraries, or dynamically selected executables.

The CI fixture uses a separate application/plugin UID and proves that it cannot read, rename, replace, or unlink the service-owned archive. The real-systemd qualification additionally checks `DynamicUser=no`, the configured dedicated `User=`/`Group=`, `RestrictSUIDSGID=no`, `NoNewPrivileges=yes`, zero capabilities, private state ownership, socket ACLs, peer UID rejection, and stop/restart replay. A deployment qualification must also inspect supplementary groups, cgroup membership, and the effective, real, saved and filesystem UIDs from `/proc/<pid>/status` while the service is running.

A UID boundary does not distinguish two pieces of code running inside the same application process. If plugin code is untrusted, it must not execute inside a trusted broker process. It must run in a separate sandboxed process with a separate UID and constrained IPC. The archive service still exposes only the small protocol below; it does not trust the application to provide paths or object identity.

## 3. systemd hardening profile (deployment template, not installed)

The service unit should be reviewed against the target distribution/systemd version and then include at least:

```ini
[Service]
Type=notify
DynamicUser=no
User=recursive-earth-archive
Group=recursive-earth-archive
SupplementaryGroups=
StateDirectory=recursive-earth-archive
StateDirectoryMode=0700
RuntimeDirectory=recursive-earth-archive
RuntimeDirectoryMode=0700
UMask=0077
NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
ProtectProc=invisible
ProcSubset=pid
RestrictSUIDSGID=no
LockPersonality=yes
MemoryDenyWriteExecute=yes
RestrictRealtime=yes
RestrictAddressFamilies=AF_UNIX
SystemCallArchitectures=native
TasksMax=16
LimitNOFILE=128
KillMode=control-group
Restart=on-failure
RestartSec=2s
TimeoutStopSec=30s
```

The service must not receive network access, cloud credentials, GitHub/Supabase credentials, database credentials, general application secrets, or RECOIN signing keys. The service has one configured archive root and no API that accepts an arbitrary root path.

A socket-activation unit may expose a Unix `SOCK_SEQPACKET` endpoint to one trusted application broker identity. The socket ACL must not grant access to plugin-worker identities. The service validates `SO_PEERCRED` on every accepted connection and rejects unknown UID/GID values. File descriptors sent with `SCM_RIGHTS` are rejected. The socket is not a general-purpose shell or filesystem endpoint.

Socket permissions cannot distinguish plugins running inside the same process/UID as the permitted application broker. Therefore, either plugin execution is outside that broker and under a separate UID, or the broker must not expose privileged operations to plugin code. Do not claim that a Unix socket ACL isolates in-process code.

## 4. Narrow request protocol

Use a versioned, length-prefixed, bounded `SOCK_SEQPACKET` message format. Reject truncated packets, unknown versions, duplicate fields, invalid UTF-8, oversized messages, replayed request IDs, unknown operations, and trailing data. Apply per-connection and global request limits.

Initial allowlist:
- `health`: service readiness and recovery state only.
- `verify`: verify the manifest and referenced segments.
- `append_receipt`: schema-validated receipt append under the native writer lock, preserving existing idempotency/conflict semantics.
- `export_backup`: export only to a service-configured destination policy, never a client path.
- `restore_preview`: read-only validation and proposed effects.
- `restore_commit`: disabled until separately owner-authorized and qualified.

No generic `read_file`, `write_file`, `unlink`, `rename`, `mkdir`, `exec`, path, glob, or arbitrary archive-name operation is exposed. Cleanup/quarantine operations are not in the initial protocol. They remain disabled until Owner approval after independent review.

For any future cleanup request, the service must independently verify the manifest and candidate, acquire the writer lock, compare the exact manifest generation, check that no reader/verification lease is active, and require a one-use Owner-authorized capability bound to archive ID, manifest generation, candidate identifier/digest, operation, nonce, and expiry. A client assertion alone is not authorization. The service writes a durable audit receipt before and after the action. Generation mismatch invalidates the capability.

## 5. Quarantine journal and restart state machine

Quarantine is not deletion. It is a reversible move to a service-private child directory. The journal is append-only, framed, checksummed, sequence-numbered, and hash-chained. Every complete record is fsynced before the next irreversible filesystem step. Never truncate or silently skip a malformed tail; retain it and enter read-only unresolved state.

For a candidate eligible for a future Owner-authorized quarantine:

1. Acquire the native writer lock; verify manifest and all referenced segments.
2. Record and fsync `QUARANTINE_INTENT` with transaction ID, archive ID, exact manifest generation, candidate logical ID, source name, quarantine name, and expected metadata/digest.
3. Open/validate source through the pinned directory capability. Recheck manifest generation and ensure the candidate is not referenced.
4. Move source to a unique quarantine name using cross-directory `renameat2(RENAME_NOREPLACE)`; no fallback to overwriting rename is permitted.
5. Fsync both source and quarantine directories. If either result is ambiguous, retain both names and mark unresolved; do not retry a destructive operation by name.
6. Append and fsync `QUARANTINE_MOVED`. Keep the object in quarantine; no automatic deletion.

Crash recovery under the writer lock:

- Intent exists, source exists, quarantine name absent: no move is proven. Keep source; record a non-destructive recovery observation.
- Intent exists, source absent, quarantine object matches expected metadata/digest: record that the move is present. Keep quarantined object.
- Both source and quarantine exist: do not choose or overwrite. Mark unresolved; retain both.
- Neither exists, metadata differs, manifest generation changed, journal checksum fails, or any syscall result is ambiguous: mark unresolved and retain every surviving object. No automatic deletion.

Restoration after a crash:

1. Re-verify manifest and require the recorded generation still matches. If it differs, keep the quarantined object and mark unresolved.
2. If destination is absent, use cross-directory `renameat2(RENAME_NOREPLACE)`; fsync both directories; append/fsync `RESTORED`.
3. If destination exists, `RENAME_NOREPLACE` must return `EEXIST`. Preserve the destination and quarantined source unchanged, append/fsync `RESTORE_COLLISION`, and expose an Owner-review record. Never use ordinary rename, copy-overwrite, truncation, or unlink as a collision workaround.
4. If the restore syscall or either directory fsync has an ambiguous outcome, re-open and inventory both sides, retain both where present, append an unresolved record only if the journal is still safely appendable, and remain read-only.

The journal records intent before mutation and completion only after directory durability barriers. A torn or ambiguous record cannot authorize deletion. Journal compaction is a separate future design; do not rewrite history during recovery.

## 6. Test plan and acceptance gates

### CI tests (synthetic archive only)

- Distinct service and application/plugin UIDs; service account has no interactive shell or supplementary groups.
- Application/plugin UID cannot read, rename, symlink-substitute, or unlink service state; service UID can operate through pinned capabilities.
- Process termination after synced staging and restart inventory retains the artifact.
- Process termination after quarantine rename and both directory syncs; restart with absent destination restores with no-replace semantics.
- Same crash boundary followed by a replacement at the original destination; restore returns `EEXIST`, and byte-for-byte checks prove both replacement and quarantined original remain.
- Inject `renameat2` EIO/ENOSPC/EINTR-equivalent errors and source/quarantine directory fsync failures; ambiguous outcomes never trigger overwrite or deletion.
- Parent-directory substitution, symlink replacement, source-name replacement before quarantine, quarantine-name replacement, and same-UID threat-limit tests.
- Journal crash points before/after intent fsync, rename, each directory fsync, completion append and completion fsync; malformed/torn journal tails remain retained and force read-only mode.
- Repeated service stop/start with unresolved collisions; recovery state and journal sequence remain stable.
- No test uses a real project archive or modifies existing project data.

### Deployment qualification (not yet available)

- Run under systemd with the dedicated static service UID/GID and the `openat2`-compatible syscall profile on each supported target distro/filesystem.
- Inspect `DynamicUser=no`, `User=`/`Group=`, `RestrictSUIDSGID=no`, syscall filters, `/proc/<pid>/status`, cgroup membership, capability sets, supplementary groups, state/runtime ownership and socket ACLs.
- Demonstrate no application/plugin process runs under the dedicated service UID and cannot access StateDirectory/RuntimeDirectory.
- Verify socket peer credentials and protocol rejection cases.
- Test service crash/restart and actual filesystem behavior on supported filesystems; process exit tests do not prove power-loss durability.
- Independent security review of unit, IPC, protocol, journal, lock/reader fencing, backup/restore, upgrade and operational recovery.
- Owner approval before any production caller migration or destructive cleanup.

## 7. Current decision

The current exact-head CI proves a distinct-UID filesystem permission boundary and a disposable real-systemd service using a dedicated static UID, socket activation, peer-credential rejection, and stop/restart replay. It does not prove production deployment, production archive callers, cgroup/process isolation on a target host, or power-loss durability.

The new cross-directory no-replace primitive and collision/restart tests are test-only building blocks. Until the service and journal state machine are implemented, reviewed and qualified on the target environment, general archive-root garbage collection remains blocked. The existing read-only inventory/retention policy remains in force.

No production callers, canonical root, existing archive data, live backups, Supabase/SQL/Auth, RECOIN transactions, or descendant data are changed by this design.
