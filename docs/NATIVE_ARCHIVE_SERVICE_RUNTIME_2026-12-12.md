# Native archive service runtime — implementation and qualification record

Date: 2026-12-12
Scope: PR #199 / Issue #200; disposable synthetic archives only.

## Current implementation

The test/development broker is implemented in `tests/helpers/nativeArchiveService.cjs`. It opens a service-private archive root through `NativeReceiptArchive`, opens private `quarantine` and `journal` child capabilities, verifies the authoritative manifest, and replays the quarantine journal before creating its IPC listener. A moved-but-uncommitted journal state is completed only after the manifest generation matches the recorded generation. Corrupt, incomplete, colliding, mismatched, or otherwise unresolved journal states leave the broker in read-only-unresolved mode. Startup fails closed if the manifest cannot be verified.

The current IPC allowlist contains only `health`. Archive verification is performed before the listener opens; a client-triggered `verify` operation is deliberately rejected until its concurrent service path is separately qualified.

There is no IPC operation for append, backup, restore, quarantine, cleanup, path selection, arbitrary file access, or execution. The broker accepts only a canonical bounded request frame with a version, UUID request ID and allowlisted operation. Duplicate keys, extra fields, malformed frames, replayed request IDs, oversized requests, unauthorized peers, and unknown operations are rejected. The peer UID and GID are taken from Linux `SO_PEERCRED`, not from request content. Connections are capped and timed out.

The broker no longer reads `socket._handle.fd` and no longer depends on the separate peer-credential addon. `tests/native/native_archive_acceptor_napi.c` creates or adopts a Unix-domain listening socket, polls and accepts connections in a Node-API async worker, and captures `SO_PEERCRED` before exposing the accepted descriptor. JavaScript wraps only that accepted descriptor using the documented `net.Socket({ fd })` constructor. The native acceptor also validates systemd's inherited listener descriptor as an AF_UNIX listening stream. Its manually created CI socket is mode `0660` and is assigned to the configured client group; the systemd socket unit owns the production-style path and applies the same group/mode before the service starts.

The example service unit now uses systemd socket activation and `DynamicUser=yes`; the paired `deploy/systemd/recursive-earth-archive.socket.example` creates a root-owned, client-group `0660` socket. The service adopts systemd's listener FD 3 only when `LISTEN_PID` and `LISTEN_FDS=1` match the running process. Readiness is sent only after manifest verification and journal replay. Both units remain examples; no host service was installed or enabled.

## CI qualification added

- Native acceptor test checks listener ownership/mode, timeout behavior, `SO_PEERCRED` PID/UID/GID capture, and transfer into the documented Node `net.Socket({ fd })` API.
- Service bootstrap test terminates a child immediately after the quarantine rename, starts bootstrap against the same archive, verifies that replay completes the matching moved-but-uncommitted record exactly once, then repeats startup and verifies stable state.
- End-to-end service runtime shell test provisions distinct disposable service and client UIDs, creates a mode-0700 service-owned archive, launches the broker with the native acceptor and a group-restricted `0660` socket, authorizes the configured client UID/GID, rejects an unrelated caller, exercises health, rejects unqualified verify/cleanup operations and duplicate/extra fields and replayed IDs, verifies that the client cannot read the archive directly, stops and restarts the broker, and repeats the authorized calls.
- A separate real-systemd qualification script provisions throwaway users/group and transient `.service`/`.socket` units under `/run/systemd/system`; it requires a live systemd PID 1, checks `DynamicUser`, `NoNewPrivileges`, `ProtectSystem`, `PrivateTmp`, `RestrictAddressFamilies`, socket ownership/mode, peer UID rejection, and stop/reactivation through the systemd-owned socket. It exits 77 when no live systemd manager is available; that outcome is explicitly a skip, never a pass.
- Existing journal crash matrix, service-UID filesystem isolation, reader/writer fencing, native/legacy differential tests, full verification and sanitizers remain in the workflow.

These tests run in GitHub Actions on disposable temporary directories and throwaway UIDs. They do not touch a real Recursive Earth archive.

## Explicit remaining qualification limits

1. The real-systemd harness is now present and wired into CI, but its result on the latest head must be inspected. If the runner lacks a live systemd PID 1, it reports skip (exit 77); a skip does not qualify host-level cgroup membership, effective/real/saved/filesystem UIDs, capabilities, supplementary groups, socket lifecycle, or readiness notification. A dedicated disposable VM remains the fallback qualification environment.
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
