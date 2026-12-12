# Native descriptor archive migration readiness — 2026-12-12

## Status

Partial implementation checkpoint. PR #199 now contains a native-backed receipt archive slice for append/verify, but it is not yet wired into the legacy `SyntheticReceiptArchive` test model or production callers. No production archive callers are migrated.

## New native-backed append/verify slice (PR #199)

`tests/helpers/nativeReceiptArchive.cjs` adds `NativeReceiptArchive`, which accepts only the opaque Node-API directory capability and never accepts or exposes a filesystem path. It implements bounded manifest reads, streaming segment reads with SHA-256 verification, duplicate transaction-ID detection, lookup, append, backup export, restore, and compaction. Append uses descriptor-relative lock-directory creation and owner-token verification, exclusive staging, a complete-write loop that rejects zero progress, file sync/close, no-replace segment publication, directory sync, atomic manifest replacement, and a final directory sync. Backup and restore use independently supplied opaque source/destination capabilities, verify segment digests while copying, publish segments before the manifest, and preserve the manifest as the commit authority. Compaction streams verified records into bounded new segments, publishes a new manifest last, and deliberately retains old segments rather than performing unqualified garbage collection. Failure hooks now cover staged writes, file sync/close, publication and directory sync across append, backup, restore and compaction. Tests exercise append retry behavior at each segment/manifest boundary; backup write failure and published-orphan behavior; backup-manifest acknowledgement reconciliation; restore segment-sync interruption, retry from verified already-published segments, missing-manifest recovery and restore-manifest acknowledgement reconciliation; and compaction segment-publication, directory-sync and manifest-acknowledgement boundaries. The existing facade is tested with the native backend injected, not merely by calling a separate helper: verify, lookup, append, compact, capability-only backup and restore are exercised through `SyntheticReceiptArchive`. `tests/native/native_receipt_archive_test.cjs` additionally covers replay, identity conflict, manifest generations, concurrent append through two independent capabilities, reopen/persistence, backup export, restore, compaction, ambiguous publication retry, and digest-tamper rejection. The native workflow invokes both the CJS acceptance test and the TypeScript facade integration suite.

The native backend is injectable into the existing `SyntheticReceiptArchive` facade in `tests/durableReceiptArchive.test.ts`. With it supplied, verify, lookup, append and compaction delegate to opaque native capabilities, while new capability-accepting backup/restore entry points delegate to native export/restore. The native workflow runs the existing TypeScript archive test file with `NATIVE_DIRFD_ADDON` set, including a native-facade integration test. The legacy path backend and `.path`-based pinned wrappers remain present as a parity oracle; they are not used by the native-injected facade. This facade integration and the expanded native archive fault/recovery test matrix passed current-head CI. The native verifier now uses bounded descriptor-backed external-sort runs rather than retaining all transaction IDs in memory. Binary-level merge scheduling keeps run metadata to O(log(number of runs)); run contents are streamed through pinned descriptor capabilities. On exact head `0922a4dd90ec49f1575c9f6b84fc804afda6dbaf`, the native workflow passed the 250,001-receipt acceptance fixture plus duplicate-ID and conflicting-identity cases deliberately split across separate sort runs. The same exact-head workflow passed the archive-integrated, writer-locked, read-only orphan inventory, facade integration (69 tests) and ASan/UBSan lifecycle checks. The sort helper currently unlinks its own temporary run names by basename. This is not treated as a safe hostile-directory cleanup primitive and remains a race-qualification item. Restore retries cover verified published segments and manifest-ack ambiguity, but interrupted temporary staging files remain preserved pending a qualified recovery/cleanup procedure. A new read-only orphan inventory classifies manifest-referenced and unreferenced candidate artifacts and explicitly performs no deletion or adoption. The new hooks inject failures at archive-operation boundaries in the Node adapter; they do not replace the separate C syscall fault harness or prove every filesystem crash/power-loss scenario. Stale-lock recovery policy, safe orphan cleanup, full external-sort parity, and parity with all existing synthetic archive behaviors remain outstanding.

## Current synthetic archive boundary

The legacy `SyntheticReceiptArchive` backend remains path-based and is retained as the comparison implementation. The native-injected facade takes a separate opaque `NativeArchiveBackend`: `verify`, `lookup`, `append` and `compact` delegate to that backend, while explicit `exportBackupWithCapability` and `restoreBackupWithCapability` methods accept native directory capabilities. When native mode is active, the path-based `exportBackup(string)` and `restoreBackup(string)` methods reject instead of falling back to pathname operations. The older `.path`-based pinned wrappers remain legacy-only and are not a production security boundary. No production caller imports or constructs this native test backend.

## Native descriptor API available in the isolated branch

The Linux C capability core now provides trusted-root traversal, child-directory open, mkdir, regular-file open/create, bounded read/write calls, file sync, atomic rename publication, unlink, directory removal, enumeration, directory sync, and explicit close/destroy lifecycle.

The Node-API layer now exposes asynchronous operations for:
- trusted-root open and child-directory open;
- mkdir, exclusive file create, regular-file open;
- file read/write/sync/close;
- publish, unlink, rmdir, list, directory sync/close.

Async requests retain a strong reference to their owning JS capability wrapper until completion. Worker tests cover successful asynchronous operations and forced Worker termination while multiple native async writes are queued/running. This verifies clean Worker teardown for the exercised scenario; broader environment teardown and stress qualification remain part of archive acceptance.

The adapter is Linux-only at present. It requires `openat2` and `renameat2`, maps blocked/unsupported primitives to fail-closed errors, and intentionally has no pathname fallback.

## Operation-by-operation migration contract

| Archive operation | Required descriptor sequence | Evidence passed / remaining gate |
|---|---|---|
| Open archive root | `openTrustedAsync` once; retain opaque capability | Ancestor substitution, symlink, traversal and unsupported-syscall primitive tests passed; broader ownership/mode matrix remains. |
| Read manifest | `openReadAsync` → repeated `readAsync` → `closeAsync`; parse only bytes from that handle | Bounded reads and primitive EIO/EINTR tests passed; archive-level read interruption and close-failure injection remain. |
| Read/verify segments | Open each basename relative to pinned root; stream to EOF while hashing; close | Digest tamper and malformed/truncated-record rejection covered; replacement-race and archive-level read fault injection remain. |
| Append segment | `createExclusiveAsync` temp → write-all loop over `writeAsync` → `syncAsync` → `closeAsync` → `publishAsync` → parent `syncAsync` | Adapter-level write/sync/close/publish/directory-sync matrix and retry/replay checks passed; broader crash/power-loss schedules remain. |
| Publish manifest | Same staged-file sequence; manifest publication last | Append, backup, restore and compaction ambiguous-manifest acknowledgements reconcile by exact manifest verification and directory sync; power-loss qualification remains. |
| Backup export | Independently pin source and destination roots; stream verified source segments to exclusive destination temps; hash, sync, close, no-replace publish, sync destination; publish manifest last | Interrupted copy, orphan segment, and ambiguous manifest-ack recovery passed; concurrent source mutation, collision and cleanup stress remain. |
| Backup restore | Independently pin source and target; verify source manifest and segments through source capability; copy into target temps; sync/close/publish/sync segments; publish target manifest last | Interrupted segment retry, verified existing-segment reuse, missing-manifest recovery and ambiguous manifest-ack reconciliation passed; stale-generation and collision stress remain. |
| Compaction | Read committed segments through one pinned root; stream into exclusive compact temps; sync/close/publish outputs; sync directory; publish manifest; sync again | Interrupted output publication, compact-output directory-sync failure and ambiguous manifest-ack reconciliation passed; multi-segment stress and orphan cleanup remain. |
| Delete/cleanup | Verify authoritative manifest first; unlink only unreferenced regular files; rmdir only known empty staging/lock directories; sync parent | ENOENT/EIO/ENOSPC, non-empty directory, symlink, concurrent mutation and retry behavior |
| Writer fence | `mkdirAsync` lock directory relative to pinned root; write/sync owner token inside; release only after ownership verification via `rmdirAsync` | Cross-process serialization, stale/abandoned lock policy, token mismatch and crash recovery |
| Reconciliation | Enumerate through `listAsync`; reopen candidate names through the same capability; verify identity/digest/manifest authority | Ambiguous rename/fsync/close outcomes must never be reported as committed without verified authoritative state |

## Important semantic constraints

1. A short native write is not a complete write. Archive writers must loop on the returned byte count and fail on zero progress.
2. A successful rename followed by failed directory sync is an uncertain durability outcome. Do not blindly republish or delete; reconcile by reading the authoritative manifest and referenced files through the pinned capability.
3. Backup source and destination must be separately pinned. A source capability does not authorize destination paths, and vice versa.
4. Manifest publication is the commit point for segment sets. Orphan segments are not authoritative and may be reclaimed only after verifying they are not referenced by the current manifest.
5. Enumeration is not a snapshot transaction. Writer serialization and post-enumeration identity/digest checks are still required.
6. `mkdir` can create a directory before a later validation/open step reports an error. Callers must reconcile the directory's existence and owner state rather than assume an error means no side effect.
7. The current API exposes basename-only operations. No caller may concatenate a capability's display path and pass it to filesystem APIs as a substitute for descriptor-relative operations.
8. `rmdir` is non-recursive and must fail on non-empty directories. Cleanup must enumerate and validate contents before removal.

## Gates before archive migration

- [x] Deterministic syscall fault suite for read/write/fsync/rename/unlink/enumeration and partial capability initialization, including file and directory fsync EINTR retry plus EIO/ENOSPC propagation.
- [x] Concurrent enumeration/mutation stress and close-vs-active-operation lifecycle test.
- [x] Async Node binding for all archive-facing file and directory operations.
- [x] Node Worker success lifecycle tests.
- [x] Worker termination while native async work is queued/running; the Node test terminates a Worker with multiple writes queued and verifies clean process exit.
- [x] Native descriptor writer-lock primitive serializes two independent OS processes, verifies token ownership, and removes the lock directory through descriptor-relative operations.
- [x] Add native descriptor writer-lock integration to the new native append slice; concurrent append through two independent capabilities is covered by the new native archive test.
- [x] Wire the native helper into the existing `SyntheticReceiptArchive` facade as an injectable opaque backend; native CI ran the TypeScript archive suite plus native-facade integration successfully.
- [x] Compare append/replay/conflict/lookup/generation outcomes against an independent reference contract model and exercise the existing TypeScript facade against the native backend.
- [ ] Remove the legacy `.path`-delegating pinned wrappers after parity tests and migration gates establish a safe replacement.
- [x] Explicit mkdir-after-side-effect failure reconciliation: mkdirat ENOSPC, post-mkdir openat2 EIO/ENOSYS, and rollback of the empty directory are fault-injected.
- [x] Replace the temporary 250,000-receipt in-memory duplicate check with bounded descriptor-backed external sort runs; a native acceptance fixture verifies 250,001 unique receipts.
- [ ] Complete end-to-end native migration parity for every legacy synthetic archive behavior; the native-injected facade is tested, but the legacy path implementation remains as a separate comparison backend.
- [x] Adapter-level failure injection across append, backup, restore and compaction staging/publication/sync boundaries, with retry/reconciliation assertions.
- [ ] Extend syscall-level native fault injection through the complete archive operation schedule and qualify crash/power-loss recovery at each commit boundary.
- [x] Add a read-only orphan inventory that distinguishes manifest-referenced files from unreferenced segment/backup/compaction/staging/sort candidates and proves candidates are retained; it does not delete, rename, or adopt files.
- [x] Complete the fail-closed cleanup/recovery decision: archive-root orphan inventory is diagnostic only; no candidate is renamed, adopted or deleted. Identity-bound deletion is explicitly blocked because basename unlink cannot bind the deleted inode and a same-UID actor can race a quarantine name. See [cleanup/recovery decision](NATIVE_ARCHIVE_CLEANUP_RECOVERY_DECISION_2026-12-12.md). Destructive cleanup remains unimplemented.
- [x] Add inventory boundary fault injection, candidate-name-to-symlink substitution test, and exclusive-create collision tests proving sort cleanup never unlinks a pre-existing object.
- [ ] If destructive cleanup is ever required, implement a dedicated service-UID isolation or qualified kernel identity-bound deletion primitive, then complete adversarial race and power-loss tests. Stale-lock recovery policy remains fail-closed and open.
- [ ] Independent review of recovery rules and ambiguous commit outcomes.

Exact-head native workflow [49009399243](https://github.com/afekaye/Recursive-earth-/actions/runs/49009399243) passed on `27bd6d4167c1c700bcf9eb755e85cbe706fc5e4b`: native lifecycle, syscall fault matrix, 250,001-receipt external sort, cross-run duplicate/conflict, read-only orphan inventory with injected failure boundaries, candidate-to-symlink substitution, exclusive-create collision protection, facade integration, and ASan/UBSan lifecycle checks. Full Recursive Earth verification [49009399247](https://github.com/afekaye/Recursive-earth-/actions/runs/49009399247) passed on the same exact head. The synthetic archive migration is not complete: race-qualified cleanup of orphan/staging artifacts, archive-level read/close syscall injection, stale-lock policy, wider concurrency/crash recovery, and independent review remain. Production integration remains a later, separately reviewed decision.

## Safety boundary

No production store, backup manager, Supabase/SQL/Auth, canonical roots, historical backups, or `re_descendants` changes. No merge or deployment.

## External-sort workspace and interrupted-stage recovery boundary

The native verifier now creates a fresh .verify-work-<uuid> directory with mode 0700 beneath its already pinned archive directory capability, opens a separate opaque child capability, and performs all external-sort run creation, merge, read and normal cleanup relative to that child capability. The workspace is removed and the parent directory synced on normal completion and on handled verification failures. Adapter fault hooks cover sort-run write/sync/close, merge write/sync/close, workspace-open and pre-cleanup boundaries. The acceptance test verifies 250,001 receipts, cross-run duplicate and identity-conflict detection, an injected sort-run write failure, malformed-segment interruption, and removal of the private workspace.

This is a bounded cleanup boundary, not a general hostile-same-UID cleanup guarantee: mode 0700 excludes other local users, but a process running under the same UID can still manipulate names within the workspace. The native API still exposes basename unlink rather than an inode-bound unlink primitive. Accordingly:
- External-sort workspace cleanup is limited to the verifier's private, random, mode-0700 workspace and its pinned child capability.
- This mechanism is not authorized for general archive orphan reclamation or cleanup of committed segment, backup, compaction, writer-lock, or restore artifacts.
- A process crash may leave a .verify-work-<uuid> directory. The read-only orphan inventory reports it as an unreferenced candidate; it is never automatically adopted or deleted.
- Interrupted .stage-* files remain diagnostic candidates. Recovery is by re-reading the manifest and verifying already-published segments; no stage file is promoted merely because it looks complete.
- A stale-looking writer lock remains fail-closed. Age, PID appearance, or an abandoned-looking owner token do not authorize lock breaking. Owner-controlled recovery is required before resuming writes.

The new adapter fault hooks complement but do not replace native syscall fault injection. They do not prove power-loss behavior for every filesystem, nor do they qualify a hostile same-UID directory attacker. Those remain explicit acceptance gates.

## Cleanup/recovery decision

The fail-closed policy and its threat model are recorded in [NATIVE_ARCHIVE_CLEANUP_RECOVERY_DECISION_2026-12-12.md](NATIVE_ARCHIVE_CLEANUP_RECOVERY_DECISION_2026-12-12.md). Archive-root orphan recovery is now specified as read-only inventory and retention; it does not perform a scan-then-unlink operation. The updated native tests inject inventory failures, replace a candidate name with a symlink after enumeration, and force exclusive-create collisions for external-sort run/merge files to prove pre-existing names are never unlinked. Exact-head CI for these newest tests is pending. General destructive cleanup remains blocked pending a real identity boundary; basename-only unlink is not accepted.


The C lifecycle harness additionally demonstrates the precise basename-unlink race: after the originally inspected inode is moved aside and a replacement occupies the same name, `re_dir_unlink(name)` deletes the replacement name occupant. This test is intentionally a negative security qualification, not an accepted cleanup behavior. The current recovery policy therefore retains archive-root candidates.


## Dedicated service-UID boundary qualification (test-only)

The native CI now runs tests/native/qualify_service_uid_cleanup_boundary.sh with tests/native/native_dirfd_service_uid_boundary_test.c. On exact PR head cf80472a23fb5fdd18d6ab89bb11cd3d1a01034b, the test passed: two distinct temporary UIDs were created; the adversary UID could not rename, symlink-substitute, or unlink a service-owned candidate in a mode-0700 archive directory; the service UID verified the original bytes and performed descriptor-relative cleanup; and an abrupt process exit after staging-file and directory sync was followed by a fresh service process that retained the unpublished stage. The external sentinel remained unchanged.

Exact-head CI passed: native descriptor workflow [49010513410](https://github.com/afekaye/Recursive-earth-/actions/runs/49010513410) and full Recursive Earth verification [49010513412](https://github.com/afekaye/Recursive-earth-/actions/runs/49010513412).

This proves only a Linux different-UID discretionary-access boundary in the CI fixture. It does not implement the archive service in the application, guarantee exclusive service-UID use in production, protect against a hostile process sharing that UID, or qualify power-loss durability. General archive-root cleanup remains blocked until the service architecture and deployment controls are implemented and independently reviewed. Existing archive candidates continue to be retained by read-only inventory; no production archive data was modified.


## Archive service process design and quarantine collision qualification

Design record: `docs/NATIVE_ARCHIVE_SERVICE_PROCESS_DESIGN_2026-12-12.md`. It specifies a systemd `DynamicUser` service, private state/runtime directories, separate application/plugin identities, bounded `SOCK_SEQPACKET` IPC with `SO_PEERCRED`, no arbitrary paths or generic filesystem methods, recovery-before-readiness, and an append-only journal state machine. It explicitly states that process/UID separation does not isolate malicious code loaded inside the same application process; untrusted plugins must run in separate sandboxed processes.

Test-only native work adds cross-directory `RENAME_NOREPLACE` using pinned private directory capabilities, a rename-failure injection case, and service-UID process-restart fixtures. The fixtures cover a crash after quarantine move plus directory sync, successful restore when the original destination is absent, and a restore collision where `EEXIST` must leave both the replacement and quarantined original unchanged. These tests do not yet exercise a real systemd service or a durable recovery journal and do not simulate power loss. Production archive callers remain untouched; read-only orphan inventory and retention remain mandatory.


## Exact-head verification — archive service design and quarantine recovery fixtures

Exact PR head `2818968c0c428bbba394cf49347f912b6dab99ac` passed both required workflows:
- Native Linux descriptor capability core [49011430971](https://github.com/afekaye/Recursive-earth-/actions/runs/49011430971) — success.
- Full Recursive Earth verification [49011431061](https://github.com/afekaye/Recursive-earth-/actions/runs/49011431061) — success.

The native workflow compiled and passed the dedicated service/application-plugin UID qualification, private cross-directory no-replace quarantine move, process-exit/restart restoration when the destination is absent, restoration collision (`EEXIST`) preserving both objects, cross-directory rename EIO injection and retry, external-sort, orphan inventory, native/legacy facade and sanitizer steps. The full verification workflow passed all four jobs including build, server/test typecheck, canonical typecheck and persistence/authorization tests.

Qualification limits remain: this is a Linux test fixture, not a systemd `DynamicUser` service or deployment inspection; the restart test uses separate helper processes, not an installed service; no append-only recovery journal or journal replay has been implemented; process termination is not power-loss simulation. General archive-root cleanup remains disabled and existing orphan candidates remain retained.

## Enforced service-private root and scoped staging cleanup

The Node-API capability now exposes assertPrivate, backed by fstat on the pinned directory descriptor. NativeReceiptArchive.open requires the root to be a directory owned by the effective UID with no group/other permission bits (mode 0700); missing validation support or a non-private root fails closed. This establishes the service-UID boundary for the native test adapter and its CI qualification.

NativeReceiptArchive.cleanupStagingOrphans revalidates the private root, acquires the native writer lock, verifies the manifest, selects only strict .stage-UUID.tmp names, opens each candidate through the pinned capability as a regular file, unlinks it, and syncs the directory. The cleanup test proves lock contention fails closed and that directory and symlink candidates are retained.

This cleanup is deliberately narrow. It does not remove active .verify-work directories or unreferenced segment, backup, or compaction artifacts. Those require separate reader/writer fencing and recovery protocols. The service-private boundary excludes different UIDs; it does not protect against malicious code running as the service UID. Process-exit recovery tests do not establish power-loss durability.
## Bidirectional archive reader/writer fencing (implementation under exact-head CI)

The native archive test adapter now uses a shared-reader lease protocol alongside the existing exclusive writer marker. A reader creates and syncs a unique lease directory beneath `.receipt-readers`, then checks for `.receipt-writer.lock` before reading. A writer creates and syncs its exclusive marker, then waits for the reader directory to drain before mutating. This closes both interleavings: readers that begin first are visible to the writer; readers that begin after the writer marker back out and retry.

Public verify, lookup and backup export hold a reader lease for the complete read lifetime. Backup restore holds a lease on its source archive while copying, then acquires the destination writer lock. Append, restore, compaction, orphan inventory and staging cleanup use internal verified reads while already holding the writer lock, avoiding self-deadlock.

A crash-left reader lease is intentionally fail-closed: writers time out and retain the marker rather than guessing whether the reader is dead. There is no automatic stale-reader lease reclamation. The current protocol is test-adapter coordination for cooperating processes using this API; it does not fence arbitrary external readers that bypass the API, and it does not establish power-loss durability. The native CI tests both directions of contention and stale-lease preservation.


## Test-only durable quarantine journal and restart-replay state machine

Added `tests/helpers/nativeArchiveQuarantineJournal.cjs`, `tests/native/native_archive_quarantine_journal_test.cjs`, and `docs/NATIVE_ARCHIVE_QUARANTINE_JOURNAL_2026-12-12.md`. The helper uses native directory/file capabilities and a SHA-256 hash chain over immutable sequenced INTENT/MOVED record files. Record publication is stage-create → complete write → file fsync → close → no-replace publication → journal-directory fsync. Restart replay validates strict sequence, exact record shape, previous-hash chain, record digest, expected object digest and source/quarantine presence. Staged/torn/corrupt/ambiguous states are retained and fail closed. The only recovery transition in the test prototype is to re-sync both directories and append MOVED when the source is absent and the exact recorded object is present in quarantine; it does not delete or overwrite anything.

The CI matrix now injects process exits after INTENT and MOVED stage creation, record write, record file sync, close, final-name publication and journal-directory sync; after quarantine rename; and after source and quarantine directory syncs. It checks replay state and byte-for-byte retention at every boundary, plus injected pre-sync errors, recovery of moved-but-uncommitted objects, collision preservation and tampered hash-chain rejection. The test is synthetic and runs only after the native Node-API addon is built.

This remains test-only. The caller supplies manifest generation and does not independently prove candidate unreferenced status. There is no production journal/service integration, systemd DynamicUser runtime, IPC authorization, manifest-bound Owner capability, restore-intent journal, journal compaction, or power-loss qualification. No general cleanup is enabled. CI on the new head must pass before these test results can be claimed; earlier native CI stopped in the existing backup-restore test before this new journal test executed. A concurrent reader-lease addition exposed an empty `.receipt-readers` infrastructure directory during manifest-missing restore recovery; the restore scan now permits that directory only after verifying it is private and empty.

## Identity-qualified reader lease and verifier-workspace recovery

Reader lease directories now contain a synced owner record with PID, boot ID, process start ticks from `/proc/<pid>/stat`, and a random token. Ordinary writer operations do not reclaim stale leases: an abandoned or malformed lease continues to block them and causes a fail-closed timeout. Explicit verifier-workspace recovery runs under the exclusive writer marker and may remove a lease only when the process is demonstrably gone, the boot ID changed, the PID's start ticks no longer match, or the process is a zombie/exited state. Unreadable or malformed identity metadata remains a hard blocker.

After stale reader leases are reconciled, `recoverAbandonedVerifyWorkspaces` verifies the authoritative manifest, then considers only strict `.verify-work-<UUID>` directory names. Each workspace must itself be service-owned and mode 0700. Its contents must be exclusively strict `verify-run-<UUID>.tmp` files that can be opened through the pinned directory capability before descriptor-relative unlink; the workspace and archive directory are synced after removal. Unexpected names, symlinks, non-regular entries, permission changes, and identity uncertainty fail closed. This recovers abandoned external-sort scratch only; it does not reclaim segment, backup, compaction, or staging artifacts.

The service-private boundary is for cooperating processes under the trusted service UID and excludes other UIDs. Malicious code sharing that UID remains outside this isolation model. The PID/start-time check is Linux-specific and does not establish power-loss durability. The native CI now includes a real child-process exit while a verifier workspace is open, ordinary-writer refusal to guess staleness, explicit identity-qualified recovery, and a separate two-process reader/writer contention test.


## Native IPC acceptor and real-systemd service qualification (2026-12-12)

The archive broker no longer depends on Node-private socket internals for accepting connections. `tests/native/native_archive_acceptor_napi.c` provides a native AF_UNIX stream listener/acceptor using `accept4()`, bounded asynchronous `poll()`, and kernel `SO_PEERCRED` capture before the accepted descriptor is handed to JavaScript. For systemd socket activation, the service validates `LISTEN_PID` and exactly one `LISTEN_FDS` descriptor, then validates/adopts fd 3 as a listening AF_UNIX stream socket. Accepted descriptors are wrapped through the public `new net.Socket({ fd, readable: true, writable: true })` API; no `_handle` or other Node-private fields are used. The standalone acceptor test verifies timeout, descriptor ownership, peer PID/UID/GID, and bidirectional stream behavior.

The test-only broker performs archive/journal replay before it emits systemd readiness, accepts only a strict bounded read-only health protocol, authorizes the peer UID/GID from kernel credentials, rejects replayed request IDs and extra/duplicate fields, and always reports `cleanupEnabled: false`. The runtime harness separately qualifies service/client/unauthorized identities and restart/replay. A real systemd manager qualification has passed with `DynamicUser=yes`, socket activation, 0660 group socket access, no effective capabilities, NoNewPrivileges, strict filesystem protection, peer rejection, and stop/restart readiness checks (native workflow run 49025766402, host-systemd qualification step: success).

A second, supplementary systemd manager nested inside a disposable Docker container still cannot run the required `openat2()` from the sandboxed service: the outside-unit probe succeeds, but the nested systemd service receives raw `ENOSYS`. The nested-container result is therefore environment-limited and is not represented as a pass. The nested-container-only job was removed from the required CI path because the host runner itself provides a live systemd manager and the direct host qualification is the authoritative gate. The nested-container syscall-filter discrepancy remains a portability/qualification follow-up; no workaround or syscall fallback was introduced. The service explicitly permits `openat2` and `renameat2` in its systemd `SystemCallFilter` allow-list, alongside `@system-service`, and sets denied-syscall errors to `EPERM`. This was necessary for the host systemd runner to complete the service test; the nested container systemd manager still returned `ENOSYS` and has been removed from the required CI gate. No path-based fallback has been added.

This is still a test/development service, not production integration. The service example remains disabled and marked experimental. There is no production socket installation, live archive migration, cleanup enablement, or permission/deployment change. The broker currently exposes only read-only health; archive mutation APIs, manifest-bound Owner authorization for candidate quarantine, production restore/cleanup orchestration, and power-loss qualification remain blocked. The nested-container syscall-filter discrepancy also remains an open portability/qualification item.
