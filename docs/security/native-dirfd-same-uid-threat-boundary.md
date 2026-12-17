# Native descriptor capability: same-UID threat boundary

Status: design constraint / unresolved security requirement. This document does not qualify the current prototype for production.

## Current finding

The test-only implementation in `tests/native/native_dirfd_capability.c` pins directory and file descriptors, but several namespace mutations still use mutable entry names:

- `re_dir_mkdir()`: `mkdirat(parent_fd, name)`, followed by `openat2(parent_fd, name)`. The opened directory is checked only with `S_ISDIR`. A same-UID process can replace the name with another directory before the open; that replacement can pass the type check and the function can report success.
- `re_dir_publish_file_between()`: checks the source name against a pinned file descriptor, then calls `renameat2()` by source name. A replacement between check and rename can be moved. A later identity check detects the wrong object only after the namespace mutation.
- `re_dir_unlink()` and `re_dir_rmdir()`: unlink mutable names without a caller-supplied expected inode identity.

A mode-0700 directory owned by the service UID excludes other UIDs. It does not exclude another process running under that same UID. It is therefore not, by itself, a same-UID isolation boundary.

## Required threat model

The production design must choose and enforce one of these models before any production integration:

### Model A — broker-owned namespace (preferred)

1. A dedicated broker process owns the private project namespace and runs under a dedicated service UID that is not shared with the HTTP server, plugins, workers, build processes, or user-controlled subprocesses.
2. Only the broker can open or mutate the namespace. Other processes receive narrowly scoped IPC capabilities, never the broker's directory descriptors or credentials.
3. The broker validates peer credentials on every IPC connection and authorizes each operation against a typed capability and bounded operation policy.
4. Descriptor inheritance is disabled by default; every child process has an explicit descriptor allowlist. No untrusted process may join the broker UID or gain its supplementary groups/capabilities.
5. Broker death closes admission. A replacement broker must acquire a kernel-backed exclusive lock, validate durable ownership/fencing state, reconcile the journal, and only then reopen admission.
6. Namespace operations are serialized by the broker. Any unexpected lock loss, peer identity mismatch, or ambiguous mutation moves the namespace to a fail-closed recovery state.

The HTTP server must not share the broker UID. If deployment cannot establish distinct identities and IPC peer authentication, Model A is unavailable and production descriptor operations must remain disabled.

### Model B — defend against hostile same-UID processes

If same-UID sibling processes are in scope, the implementation must demonstrate an OS-enforced mechanism that prevents them from mutating the namespace or must use kernel primitives that bind mutation to the expected inode without a mutable-name race. A pathname precheck, postcheck, mode-0700 check, or advisory in-process mutex is not sufficient. No such mechanism is currently demonstrated by this prototype.

## Required API semantics

- Namespace mutation must be broker-authorized and serialized, not exposed as general-purpose `unlink(name)`, `rmdir(name)`, or `rename(source_name, target_name)` operations to untrusted callers.
- Cleanup requests must identify the expected object and return a distinct stale/uncertain result without deleting an unexpected occupant.
- Publication must stage and validate the exact source object under the broker's exclusive namespace authority; target replacement policy must be explicit (`RENAME_NOREPLACE` where required).
- Every ambiguous mutation result must be journaled as uncertain and reconciled before further writes. Never retry a non-idempotent rename/unlink blindly.
- Unsupported kernel, syscall, filesystem, lock, or broker-authentication behavior must fail closed. No Node.js pathname fallback is permitted.

## Required regression and qualification tests

1. Deterministic successful replacement between `mkdirat` and post-create open: the operation must never report success for an inode it did not create.
2. Deterministic source-name replacement between identity check and publication: an unexpected inode must never be moved or reported as successfully published.
3. Replacement immediately before unlink/rmdir cleanup: the replacement must remain untouched and the operation must return stale/uncertain.
4. Process-level adversary running under the HTTP-server UID must be unable to mutate the broker namespace or obtain broker descriptors.
5. Broker crash at each journal/publication boundary; restart must fence the old epoch, reconcile state, and preserve both old and new objects where outcome is uncertain.
6. Descriptor inheritance, fork/exec, concurrent requests, lock-holder death, PID reuse, and stale lease tests.
7. Filesystem/kernel matrix with explicit supported and unsupported results; power-loss testing on each supported filesystem.
8. Independent review of the threat model, broker IPC authorization, native code, and recovery protocol.

## Production integration gate

Do not integrate this prototype into `server/projectArchive.ts` until all of the following are true:

- A dedicated broker UID and authenticated IPC boundary exist and are verified in the actual deployment model.
- The native adapter has a reproducible build, ABI/version checks, integrity verification, and supported-runtime loading path.
- The Owner ZIP enumerator and reader use only descriptor capabilities; no path-based fallback exists.
- The single-writer authority, fencing, durable journal, and crash recovery are implemented and independently tested.
- All acceptance tests above pass on the declared support matrix.
- Owner approval and durable transaction boundaries are implemented separately; descriptor capabilities do not substitute for signed Owner authorization or an atomic transaction provider.

## Current disposition

The existing native code remains a test-only prototype. The current same-UID replacement, mutable-name publication, and mutable-name cleanup findings remain open. This document is a design gate, not evidence that any remediation has been implemented or tested.
