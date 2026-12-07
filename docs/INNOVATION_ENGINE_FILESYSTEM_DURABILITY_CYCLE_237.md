# Cycle 237 — filesystem durability and interrupted atomic replacement

**Status:** prototype-only; draft review. No production integration.

## Finding and root cause
Cycle236 used in-memory state, marker, and active-pointer test doubles. It therefore could not establish filesystem ordering or demonstrate preservation of the previous committed snapshot across interrupted writes. A replacement protocol needs a clear durable commit point and must distinguish an incomplete candidate from a committed snapshot after restart.

## Prototype resolution
Added docs/prototypes/durable_snapshot_filesystem.py and focused tests. The POSIX-oriented prototype:
- Writes a transaction marker, fsyncs the marker, then fsyncs its parent directory.
- Writes snapshot bytes to a new immutable candidate file, fsyncs the file, atomically renames it to its content-addressed final name, then fsyncs the directory.
- Writes a new manifest to a temporary file and fsyncs it; atomically replaces CURRENT.json; then fsyncs the parent directory. The manifest replacement is the logical commit point.
- Keeps the prior immutable snapshot file rather than overwriting it in place.
- On recovery, trusts only a schema- and digest-validated current manifest. It discards an uncommitted candidate when the prior manifest remains valid, finalizes cleanup when the manifest already names the candidate, and quarantines malformed markers or unverifiable committed state without deleting the marker evidence.
- Rejects sequence rollback and a second install while a transaction is pending.

## Verification evidence
- **14/14 focused tests passed** in an isolated local temporary-directory test harness.
- Python syntax compilation passed for the locally reconstructed test harness.
- Failure injection covered interruption after transaction-marker fsync, snapshot-file fsync, snapshot rename, snapshot-directory fsync, manifest-file fsync, manifest rename, manifest-directory fsync, and transaction cleanup.
- Tests also cover prior-snapshot preservation, candidate cleanup, malformed marker quarantine/evidence preservation, manifest and snapshot tampering, missing committed manifest, and sequence rollback.
- **Execution qualification:** the GitHub files were fetched and reviewed, but the local test harness was reconstructed from their contents and was not byte-for-byte verified against the committed Git blobs. Therefore these results are local prototype verification, not exact-blob execution or independent CI verification.

## Mandatory resolution register
| Finding | Outcome | Remaining dependency / blocker | Acceptance criteria | Next action |
|---|---|---|---|---|
| In-memory snapshot installation did not prove filesystem durability | Prototype remedy supplied and locally tested | Independent review; platform/filesystem qualification; no power-loss test | Exact committed source runs in CI; tests on each supported filesystem; power-cut/torn-write and disk-full tests; old committed state always recoverable or replica quarantined | Continue with independent review and real crash-test plan |
| Transaction-marker corruption could be mistaken for an incomplete candidate | Hardened: strict marker schema/type/path/digest checks; malformed evidence is preserved and recovery quarantines | Independent review and adversarial fuzzing | Malformed marker never authorizes promotion or cleanup; evidence remains available | Add fuzz/property tests in a later isolated cycle |
| Concurrent writers are outside this prototype's safety guarantee | Explicitly blocked as unsupported; class documents single-writer requirement | A process-wide and cross-process lock or consensus-backed fencing token | Concurrent writer and stale-owner tests prove one fenced writer; stale process cannot replace manifest | Design a durable cross-process fencing mechanism before integration |

## Production blockers and safety
This prototype is not production-ready. It assumes POSIX-style fsync, directory fsync, and same-filesystem atomic os.replace semantics. It has no cross-process lock, authenticated manifest, signed quorum checkpoint, independent monotonic anti-rollback store, or actual power-loss validation. A successful process-level failure-injection test does not prove survival of hardware power loss, filesystem bugs, controller caches, torn writes, or storage-device failure.

Before any production use: independently review the exact code; qualify each supported OS/filesystem; add process fencing; authenticate quorum-approved manifests; anchor anti-rollback state independently; test disk-full, short writes, permission failures, torn metadata, abrupt VM/power interruption, restore, and repeated restart. If any committed state cannot be proven, preserve all evidence and keep the replica quarantined/non-voting until an independently verified checkpoint is restored under Owner authorization.

## Scope and governance
This is a draft prototype branch only. No production runtime, user data, SQL/Supabase, deployment, permissions, keys, backups, canonical roots/descendants, or canonical 500-cycle ledger was changed. No PR was merged. Canonical accepted count remains **162/500**.
