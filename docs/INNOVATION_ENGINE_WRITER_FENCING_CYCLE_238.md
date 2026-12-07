# Cycle 238 — cross-process writer fencing prototype

**Status:** isolated prototype; draft PR only. No production integration.

## Finding and root cause
Cycle237 explicitly required a single writer and left cross-process coordination unresolved. Without a shared exclusion primitive, two processes could both read the same committed sequence and race to replace the active manifest. A process-local mutex is insufficient across independent processes.

## Resolution prototype
Added:
- docs/prototypes/cross_process_writer_fence.py
- docs/prototypes/test_cross_process_writer_fence.py

The POSIX prototype uses an advisory exclusive kernel file lock held for the complete writer turn. Once admitted, the writer increments a durable fencing epoch, persists the epoch record through temporary-file write, file fsync, atomic replacement, and parent-directory fsync, then verifies its epoch+nonce before authorizing operations. Lock contention denies a second writer. Corrupt epoch state, missing ownership, or token mismatch fails closed. Process termination releases the kernel lock; a subsequent writer must obtain a strictly higher epoch.

## Verification
- **6/6 focused tests passed** in a local isolated temporary-directory harness.
- Python syntax compilation passed.
- Tests cover lock contention, sequential monotonic epochs, durable token revalidation, corrupt epoch refusal, process termination and subsequent lock acquisition, and use without an active fence.
- Execution qualification: local test files were reconstructed from the committed source during verification; no byte-for-byte Git-blob execution was established. No independent CI run or cross-platform test was available.
- The process test uses Python multiprocessing and emitted a Python 3.13 fork deprecation warning because the current execution environment is multithreaded; the test itself passed.

## Mandatory resolution register
| Finding | Outcome | Remaining blocker | Acceptance criteria | Next action |
|---|---|---|---|---|
| Multiple local processes could race snapshot commits | POSIX advisory-lock prototype supplied and tested | Prove all write paths obey the lock; filesystem lock semantics must be qualified | Multiprocess contention/termination tests on every supported filesystem; no overlapping writer critical sections | Independent review and broader multiprocess stress tests |
| A writer may hold a stale token | Durable epoch+nonce is checked before authorized operations | A malicious/non-cooperating process can bypass advisory locks; no fencing is embedded in storage/consensus commit itself | Every commit checks a consensus-enforced fencing epoch at the actual commit point | Design integration with the durable snapshot commit protocol |
| Epoch durability may be lost under storage rollback/power failure | File and directory fsync included | No independent monotonic anchor; hardware/filesystem durability unproven | Epoch cannot decrease after crash/restore; anchored monotonic sequence validated independently | Add trusted anti-rollback anchor and crash/restore testing |

## Security and production limitations
This is POSIX-specific and assumes a local filesystem with reliable advisory flock semantics. Advisory locks coordinate only cooperating processes; they are not authorization and cannot stop a process that ignores the protocol or writes the manifest directly. A lock held over NFS, SMB, container overlays, or network/distributed filesystems may have different semantics and must not be assumed safe. The epoch file is not a hardware monotonic counter or consensus log; restoring an old filesystem image may roll it back. The prototype does not integrate with Cycle237's snapshot store and does not itself fence a commit at a distributed consensus layer.

Before production use: independent code review; filesystem and mount-option qualification; cross-process stress and kill/restart testing; lock-file directory protection; an independent monotonic anti-rollback anchor; and commit-path integration that validates the fencing epoch atomically with manifest publication. If any guarantee cannot be proven, refuse writer admission and keep the replica read-only/non-voting.

## Scope and governance
Prototype branch only. No production runtime/data, SQL/Supabase, deployment, permissions, keys, backups, protected roots/descendants, or canonical 500-cycle ledger changed. No merge requested. Canonical accepted count remains **162/500**.
