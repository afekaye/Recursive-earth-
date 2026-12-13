# Archive Outcome Ledger — Power-Loss Durability Qualification Plan

Status: NOT QUALIFIED. This document is a gate specification, not evidence that a power-loss test has run.

## Scope

Qualify the native descriptor-backed outcome ledger and its relationship to the durable capability nonce journal across abrupt virtual-machine power loss. The existing process-crash tests kill the broker while the Linux kernel remains running; they do not establish persistence of directory entries or file data after a host/VM reset.

No production archive, production database, deployment, permissions, protected root, descendants, or RECOIN state may be used. Use a disposable VM and disposable filesystem image only.

## Required environment

- Dedicated disposable Linux VM with a real systemd PID 1 and the same filesystem type/mount options intended for the service.
- Dedicated virtual block device or copy-on-write image, with no host/shared production mount.
- Native descriptor addon and archive service built from the exact candidate commit.
- VM controller capable of hard power-off/reset without guest shutdown or filesystem unmount.
- Host-side controller stores test case ID, exact commit, VM image hash, filesystem/mount configuration, and controller-observed reset event outside the guest disk under test.
- Run at least once on the target filesystem and once on a second supported local filesystem if portability is claimed. Do not infer power-loss semantics from tmpfs.

## Crash points and expected recovery

For each case, run the broker operation, wait for a host-observed marker that identifies the intended persistence boundary, then hard-reset the VM. Reboot the same disposable VM image and inspect only through the native descriptor adapter before starting the broker listener.

1. Before stage creation: no outcome may exist; consumed capability remains consumed if its nonce journal was durable.
2. After stage creation, before record write: staging artifact may exist; service must fail closed and report incomplete/unresolved.
3. After record write, before file fsync: staging artifact may be absent, empty, partial or complete; it must never be treated as terminal.
4. After outcome file fsync, before publication: staging artifact may survive; it must never be treated as terminal.
5. After rename/publication, before parent-directory fsync: either old namespace (no terminal record) or new namespace (one fully valid terminal record) is acceptable; a torn, duplicate, or hash-chain-invalid record is not.
6. After parent-directory fsync: exactly one valid terminal outcome must survive; status must be stable after restart.
7. After response delivery: exactly one valid terminal outcome must survive; repeated authenticated status must return the same terminal receipt.

Repeat each boundary at least 20 times with fresh authorization IDs and archive images. Include abrupt reset during simultaneous status reads, but status must never report a terminal outcome before the outcome writer's directory fsync has completed. The broker must not be marked ready if either ledger has incomplete staging, gaps, unexpected entries, or invalid hash chains.

## Cross-ledger invariants

- A durable nonce consumption may survive without a terminal outcome; authenticated status must then report pending/unresolved, never re-run verification automatically.
- A terminal outcome may not survive without its exact authoritative consumed capability record.
- The same authorization ID, nonce, or capability digest may not receive a second terminal result.
- Every surviving terminal record must validate its complete hash chain and all fields against the nonce ledger.
- Directory-entry durability after publication is accepted only after the parent directory fsync boundary has been completed and the post-reset state has been independently read.

## Evidence required to close this gate

Store host-side, tamper-evident records for every iteration: commit SHA, test case/boundary, filesystem and mount options, VM image hash, block-device identity, controller reset timestamp/result, pre-reset stage marker, post-reset raw listing, native adapter ledger result, authenticated status result, and CI/test logs. A second independent operator must reproduce a sample of the cases from a clean VM image.

## Current qualification boundary

The existing native crash matrix demonstrates process-crash/restart behavior on the same running kernel, including stage/write/file-sync/publish/directory-sync fault injection. It does not satisfy the VM hard-reset procedure above. This gate remains open until the required environment and evidence exist.
