# Native archive service runtime — implementation and qualification record

Date: 2026-12-12
Scope: PR #199 / Issue #200; disposable synthetic archives only.

## Current implementation

The test/development broker is implemented in `tests/helpers/nativeArchiveService.cjs`. It opens a service-private archive root through `NativeReceiptArchive`, opens private `quarantine` and `journal` child capabilities, verifies the authoritative manifest, and replays the quarantine journal before creating its IPC listener. A moved-but-uncommitted journal state is completed only after the manifest generation matches the recorded generation. Corrupt, incomplete, colliding, mismatched, or otherwise unresolved journal states leave the broker in read-only-unresolved mode. Startup fails closed if the manifest cannot be verified.

The current IPC allowlist contains only `health`. Archive verification is performed before the listener opens; a client-triggered `verify` operation is deliberately rejected until its concurrent service path is separately qualified.

There is no IPC operation for append, backup, restore, quarantine, cleanup, path selection, arbitrary file access, or execution. The broker accepts only a canonical bounded request frame with a version, UUID request ID and allowlisted operation. Duplicate keys, extra fields, malformed frames, replayed request IDs, oversized requests, unauthorized peers, and unknown operations are rejected. The peer UID and GID are taken from Linux `SO_PEERCRED`, not from request content. Connections are capped and timed out.

The broker no longer reads `socket._handle.fd` and no longer depends on the separate peer-credential addon. `tests/native/native_archive_acceptor_napi.c` creates or adopts a Unix-domain listening socket, polls and accepts connections in a Node-API async worker, and captures `SO_PEERCRED` before exposing the accepted descriptor. JavaScript wraps only that accepted descriptor using the documented `net.Socket({ fd })` constructor. The native acceptor also validates systemd's inherited listener descriptor as an AF_UNIX listening stream. Its manually created CI socket is mode `0660` and is assigned to the configured client group; the systemd socket unit owns the production-style path and applies the same group/mode before the service starts.

The example service unit uses systemd socket activation and a dedicated non-login static service UID/GID (`DynamicUser=no`). `DynamicUser=yes` is incompatible with this `openat2` profile on the tested systemd version because its implied `RestrictSUIDSGID=yes` seccomp policy returns `ENOSYS` for `openat2`. The qualification uses `RestrictSUIDSGID=no` while retaining `NoNewPrivileges=yes`, an empty capability set, private state, and the filesystem syscall allowlist. The paired socket example creates a root-owned, client-group `0660` socket. The service adopts systemd's listener FD 3 only when `LISTEN_PID` and `LISTEN_FDS=1` match the running process. Readiness is sent only after manifest verification and journal replay. Both units remain examples; no host service was installed or enabled.

## CI qualification added

- Native acceptor test checks listener ownership/mode, timeout behavior, `SO_PEERCRED` PID/UID/GID capture, and transfer into the documented Node `net.Socket({ fd })` API.
- Service bootstrap test terminates a child immediately after the quarantine rename, starts bootstrap against the same archive, verifies that replay completes the matching moved-but-uncommitted record exactly once, then repeats startup and verifies stable state.
- End-to-end service runtime shell test provisions distinct disposable service and client UIDs, creates a mode-0700 service-owned archive, launches the broker with the native acceptor and a group-restricted `0660` socket, authorizes the configured client UID/GID, rejects an unrelated caller, exercises health, rejects unqualified verify/cleanup operations and duplicate/extra fields and replayed IDs, verifies that the client cannot read the archive directly, stops and restarts the broker, and repeats the authorized calls.
- A separate real-systemd qualification script provisions throwaway service/client users and groups plus transient `.service`/`.socket` units under `/run/systemd/system`; it requires a live systemd PID 1, checks `DynamicUser=no`, explicit service `User=`/`Group=`, `RestrictSUIDSGID=no`, `NoNewPrivileges`, `ProtectSystem`, `PrivateTmp`, syscall allowlist, socket ownership/mode, `openat2` preflight inside the unit, peer UID rejection, and stop/reactivation through the systemd-owned socket. It exits 77 when no live systemd manager is available; that outcome is explicitly a skip, never a pass.
- Existing journal crash matrix, service-UID filesystem isolation, reader/writer fencing, native/legacy differential tests, full verification and sanitizers remain in the workflow.

These tests run in GitHub Actions on disposable temporary directories and throwaway UIDs. They do not touch a real Recursive Earth archive.

## Current exact-head CI evidence — PR #201

On PR #201 head `7f6037652ebdaf8bd23ffae4d8ed0082b50834cd`:
- Native Linux descriptor workflow [49030365556](https://github.com/afekaye/Recursive-earth-/actions/runs/49030365556) — `native-dirfd-core` and `systemd-isolation` both succeeded.
- Recursive Earth verification [49030365617](https://github.com/afekaye/Recursive-earth-/actions/runs/49030365617) — canonical application/server TypeScript validation, persistence/authorization tests, server/test TypeScript validation, and production build all succeeded.
- The native logs confirm cross-process writer serialization, bidirectional reader/writer lease fencing, native/legacy facade parity, hash-chained journal replay across 15 process-crash boundaries and 3 injected directory-sync error boundaries, and bootstrap recovery after a crash-left quarantine INTENT.
- The real-systemd log confirms the dedicated static service UID, socket activation, 0660 ACL, peer UID rejection, and stop/restart replay. This is disposable CI qualification only.

The exact-head checks do not establish target-filesystem power-loss durability, production archive caller integration, a production service deployment, or Owner-authorized cleanup. Keep cleanup disabled and retain read-only inventory in production.

## Explicit remaining qualification limits

1. The real-systemd harness passed on PR #201 head `7f6037652ebdaf8bd23ffae4d8ed0082b50834cd` in the disposable systemd qualification container. The job log reports: `PASS: real systemd dedicated service UID, socket activation, 0660 group ACL, service hardening, peer UID rejection and stop/restart replay.` The harness also executes an `openat2` preflight in `ExecStartPre` inside the unit. This does not qualify a production host, target distribution matrix, host cgroup policy, or target filesystem/power-loss behavior; a dedicated target-like VM remains required.
2. The service currently exposes read-only health/verify only. The production archive caller migration, append/backup/restore protocol, Owner-authorized mutation protocol, and manifest-bound one-use cleanup capability are not implemented.
3. The journal helper is still a test-support implementation. Its current manifest-generation input is not independently bound to an Owner-approved authoritative candidate capability. The service startup verifies the archive manifest and checks the recorded generation, but no cleanup request is accepted.
4. The native acceptor removes the Node-private socket field dependency. The packaged Node ABI and native addon build still require a pinned, reproducible build and supported Node release matrix.
5. The example units are not installed, enabled, or deployed on a real Recursive Earth host. No target-filesystem power-loss test has been performed.
6. CI process termination and injected fsync errors do not prove power-loss durability. Target filesystem/VM crash testing and independent security review remain required.

## Safety decision

**General cleanup remains disabled.** The broker contains no cleanup operation. Existing archive-root orphan inventory remains read-only. No production archive caller, canonical root, historical backup, database, deployment, permission, RECOIN transaction, or descendant data is modified. PR #199 remains draft/open and is not merged.

## Latest exact-head CI evidence

On PR head `f7eb9ec9e3c91689249a535e3e7d83b232856dc3`:
- Native Linux descriptor workflow [49016340342](https://github.com/afekaye/Recursive-earth-/actions/runs/49016340342) — success. The SO_PEERCRED addon compile/test and the end-to-end service UID/IPC/stop-restart qualification passed, as did journal replay, native archive, external sort, facade, and sanitizer steps.
- Full Recursive Earth verification [49016340346](https://github.com/afekaye/Recursive-earth-/actions/runs/49016340346) — all four jobs passed.

The end-to-end test ran the broker under a disposable dedicated service UID and the authorized client under a separate UID. It also proved an unrelated UID was rejected, the client could not read the service-owned archive directly, duplicate/extra/replayed request frames were rejected, the client-facing protocol exposed health only, and the broker restarted against the same synthetic archive. This is CI qualification with throwaway UIDs, not a real systemd DynamicUser host qualification.

## Native acceptor and systemd socket activation — implementation checkpoint

PR branch head at this checkpoint: `58016d714fcccd44172460a3d1a3bcf81a3a3f2f`.

The Node-private `socket._handle.fd` dependency has been removed from the broker. The replacement `tests/native/native_archive_acceptor_napi.c`:
- creates a Unix stream listener only beneath a service-owned parent directory with no group/other write permission, pins the bound socket inode while applying group and mode, and refuses stale socket-path collisions;
- adopts and validates an inherited AF_UNIX listening descriptor (for systemd socket activation);
- polls/accepts in a Node-API async worker and captures `SO_PEERCRED` before exposing the accepted descriptor;
- returns the accepted descriptor and kernel PID/UID/GID to JavaScript; JavaScript wraps it with the public `net.Socket({ fd })` API. No private Node socket fields remain in the service.

For the non-systemd CI harness, the native-created socket is `0660`, owned by the configured client group. The service process is added to that group only to create the test socket. The end-to-end test now uses a separate unauthorized UID that is still a member of the socket group, so the connection reaches the broker and is rejected by kernel-authenticated peer UID rather than merely failing filesystem permission checks.

The example deployment is split into:
- `deploy/systemd/recursive-earth-archive.socket.example`: systemd owns the socket pathname, mode `0660`, and dedicated client group;
- `deploy/systemd/recursive-earth-archive.service.example`: `DynamicUser=yes`, socket activation, no capabilities, `NoNewPrivileges`, read-only system paths, private tmp/devices, kernel/proc restrictions, and readiness notification only after archive verification and journal replay. Client UID/GID come from a root-managed `/etc/recursive-earth/archive-service.env`.

The new `tests/native/qualify_archive_service_systemd.sh` creates throwaway service/socket units under `/run/systemd/system`, provisions temporary client identities, and checks real manager state: DynamicUser allocation; real/effective/saved/filesystem UID and GID; zero effective capabilities; cgroup membership; socket mode/group; restricted client access to archive state; unauthorized peer rejection; and service stop/reactivation through the still-owned socket. It exits 77 when PID 1 is not systemd or no live system manager is available. The workflow reports that as a skip, not a pass.

**Verification status at this checkpoint:** the native acceptor compiled and its initial native listener/peer-credential/socket-wrapping test passed in the prior run. The end-to-end broker run on head `5fd93eceb1f05ae23c308a3eb00da3ed4c149056` exposed a JavaScript strict-mode octal-literal error (`0660`); this was corrected to `0o660`. Subsequent refinements added the real-systemd harness and tightened identity checks. CI for the current head has not yet been observed to complete; do not treat the integrated broker or real-systemd tests as passed until an exact-head run confirms them.

Remaining gates: exact-head native/full CI; inspect whether the runner actually has systemd PID 1 and therefore executes rather than skips the real-systemd harness; if skipped, run the harness in a disposable VM with a live systemd manager. Then perform independent security review, supported Node ABI/build qualification, and target-filesystem crash/power-loss testing. No production archive migration or cleanup is enabled.

### Live-systemd container finding

The first privileged Ubuntu systemd-container run successfully started a real systemd manager and reached the socket-activated unit, but the Node process crashed with SIGTRAP in V8's baseline compiler under `MemoryDenyWriteExecute=yes`. The service therefore did not qualify on that attempt. The likely conflict is V8 executable-memory/JIT allocation, not the native acceptor or peer-credential path. The example unit and disposable systemd test unit now set `NODE_OPTIONS=--jitless` while retaining `MemoryDenyWriteExecute=yes`. This is a targeted compatibility change; the next live-systemd run must prove that both the fixture `ExecStartPre` and broker `ExecStart` start, reach readiness, authorize/reject peers correctly, and survive service stop/reactivation. Do not mark systemd qualification complete until that rerun passes.
