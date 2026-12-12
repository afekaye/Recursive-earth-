# Native archive service runtime — implementation and qualification record

Date: 2026-12-12
Scope: PR #199 / Issue #200; disposable synthetic archives only.

## Current implementation

The test/development broker is implemented in `tests/helpers/nativeArchiveService.cjs`. It opens a service-private archive root through `NativeReceiptArchive`, opens private `quarantine` and `journal` child capabilities, verifies the authoritative manifest, and replays the quarantine journal before creating its IPC listener. A moved-but-uncommitted journal state is completed only after the manifest generation matches the recorded generation. Corrupt, incomplete, colliding, mismatched, or otherwise unresolved journal states leave the broker in read-only-unresolved mode. Startup fails closed if the manifest cannot be verified.

The current IPC allowlist contains only `health`. Archive verification is performed before the listener opens; a client-triggered `verify` operation is deliberately rejected until its concurrent service path is separately qualified.

There is no IPC operation for append, backup, restore, quarantine, cleanup, path selection, arbitrary file access, or execution. The broker accepts only a canonical bounded request frame with a version, UUID request ID and allowlisted operation. Duplicate keys, extra fields, malformed frames, replayed request IDs, oversized requests, unauthorized peers, and unknown operations are rejected. The peer UID and GID are taken from Linux `SO_PEERCRED`, not from request content. Connections are capped and timed out.

The Node peer-credential bridge is a separate Linux Node-API addon in `tests/native/native_archive_peercred_napi.c`. The broker currently obtains the accepted socket descriptor from Node's internal `socket._handle.fd`; this is explicitly a Node-version-sensitive implementation detail and must be pinned and requalified for any packaged runtime. It is not a stable public Node API.

The example systemd unit at `deploy/systemd/recursive-earth-archive.service.example` specifies `DynamicUser=yes`, private state/runtime directories, no capabilities, no-new-privileges, filesystem/kernel restrictions, and `Type=notify`. The broker sends readiness only after archive verification and journal replay. The unit is an uninstalled example; no host service was installed or enabled.

## CI qualification added

- Kernel peer-credential binding test checks PID, UID and GID returned for a connected Unix socket.
- Service bootstrap test terminates a child immediately after the quarantine rename, starts bootstrap against the same archive, verifies that replay completes the matching moved-but-uncommitted record exactly once, then repeats startup and verifies stable state.
- End-to-end service runtime shell test provisions distinct disposable service and client UIDs, creates a mode-0700 service-owned archive, launches the broker as the service UID, authorizes the configured client UID/GID, rejects an unrelated caller, exercises health, rejects unqualified verify/cleanup operations and duplicate/extra fields and replayed IDs, verifies that the client cannot read the archive directly, stops and restarts the broker, and repeats the authorized calls.
- Existing journal crash matrix, service-UID filesystem isolation, reader/writer fencing, native/legacy differential tests, full verification and sanitizers remain in the workflow.

These tests run in GitHub Actions on disposable temporary directories and throwaway UIDs. They do not touch a real Recursive Earth archive.

## Explicit remaining qualification limits

1. CI simulates the service identity with dedicated local UIDs and `sudo`; it does not execute the example unit under a real systemd manager with `DynamicUser=yes`. Host-level systemd properties, cgroup membership, effective/real/saved/filesystem UIDs, capabilities, supplementary groups, runtime directory lifecycle, and readiness notification still require a disposable VM.
2. The service currently exposes read-only health/verify only. The production archive caller migration, append/backup/restore protocol, Owner-authorized mutation protocol, and manifest-bound one-use cleanup capability are not implemented.
3. The journal helper is still a test-support implementation. Its current manifest-generation input is not independently bound to an Owner-approved authoritative candidate capability. The service startup verifies the archive manifest and checks the recorded generation, but no cleanup request is accepted.
4. `socket._handle.fd` is internal Node API. The packaged Node release must be pinned; a public/stable native acceptor interface should replace this before production.
5. The unit template is not installed, enabled, or deployed. No actual host runtime or target-filesystem power-loss test has been performed.
6. CI process termination and injected fsync errors do not prove power-loss durability. Target filesystem/VM crash testing and independent security review remain required.

## Safety decision

**General cleanup remains disabled.** The broker contains no cleanup operation. Existing archive-root orphan inventory remains read-only. No production archive caller, canonical root, historical backup, database, deployment, permission, RECOIN transaction, or descendant data is modified. PR #199 remains draft/open and is not merged.

## Latest exact-head CI evidence

On PR head `f7eb9ec9e3c91689249a535e3e7d83b232856dc3`:
- Native Linux descriptor workflow [49016340342](https://github.com/afekaye/Recursive-earth-/actions/runs/49016340342) — success. The SO_PEERCRED addon compile/test and the end-to-end service UID/IPC/stop-restart qualification passed, as did journal replay, native archive, external sort, facade, and sanitizer steps.
- Full Recursive Earth verification [49016340346](https://github.com/afekaye/Recursive-earth-/actions/runs/49016340346) — all four jobs passed.

The end-to-end test ran the broker under a disposable dedicated service UID and the authorized client under a separate UID. It also proved an unrelated UID was rejected, the client could not read the service-owned archive directly, duplicate/extra/replayed request frames were rejected, the client-facing protocol exposed health only, and the broker restarted against the same synthetic archive. This is CI qualification with throwaway UIDs, not a real systemd DynamicUser host qualification.
