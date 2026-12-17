# Native backup retention deletion threat model

Status: **DELETION DISABLED — SECURITY GATE**

Date: 2026-12-17  
Applies to: PR #248 native descriptor-backed backup and quarantine lifecycle.

## Decision

Native backup retention deletion remains disabled. The current native directory capability exposes name-based `unlink(name)` and `rmdir(name)`; neither operation accepts or atomically consumes a pinned inode identity. A prior `assertEntryIdentity(name, pinnedFile)` call does not make a later `unlink(name)` safe.

The implementation must preserve recovery artifacts rather than approximate pinned-inode deletion with a check-then-unlink sequence.

## Threat model

The retained backup and quarantine directories are service-private (service UID ownership and mode 0700). This excludes other unprivileged UIDs under the normal filesystem permission model, but it does **not** exclude another process running under the same service UID. Such a process can mutate names in the directory while the application is running.

A sequence of:

1. open and pin the file inode;
2. verify that the directory entry currently names that inode;
3. unlink the name;

has a race between steps 2 and 3. A same-UID process can remove the entry and bind a different file to the same name before the unlink operation. The unlink then consumes the replacement name, not the previously pinned inode.

A rename into quarantine is a useful preservation operation when the move is identity-checked and both directory durability barriers are confirmed. It is not, by itself, authorization to delete the quarantined entry later.

## Permitted current behavior

- Publish new artifacts through retained directory capabilities.
- Read and verify artifacts through pinned file capabilities.
- Quarantine by descriptor-relative rename with source identity validation, followed by fsync of both source and destination directories.
- Report uncertain publication/quarantine outcomes as uncertain; preserve evidence for restart reconciliation.
- Preserve all native retention candidates. Do not prune native manual or pre-operation backups.
- Keep the existing early return in `pruneBackups()` whenever a native directory capability is supplied.

Temporary staging cleanup remains best-effort and must never be reused as a retention-deletion mechanism. A cleanup failure may leave a recognizable staging artifact for later reconciliation; it must not justify deleting a recovery artifact by name.

## Future deletion authorization requirements

Destructive retention may be reconsidered only after a separately isolated deletion authority is designed and approved. The helper must have a directory-mutation boundary that untrusted same-UID application processes cannot share or bypass. Merely checking directory mode 0700, holding a directory descriptor, taking an advisory lock, or checking inode identity immediately before `unlinkat` is not sufficient unless the threat model proves every competing actor is excluded for the full destructive lifecycle.

Any proposed helper requires:

- a written privilege and process-isolation model, including compromise and same-UID assumptions;
- narrowly scoped authority over an explicitly selected retention candidate set;
- immutable candidate identity/digest records and an auditable decision receipt;
- fail-closed behavior on lock, identity, permission, helper-health, or durability uncertainty;
- adversarial replacement tests at every check/use boundary;
- crash/restart tests around selection, authorization, deletion, directory fsync, and receipt publication;
- independent security review and explicit Owner authorization before enabling deletion.

No privilege, ownership, mode, service, deployment, or production changes are authorized by this document.

## Regression evidence

The native integration suite includes a negative-capability test that demonstrates a same-UID replacement can be removed by name-based unlink after a separate successful identity check. This is intentionally a proof of why the sequence is unsafe, not an endorsement of the behavior.

A retention-gate regression test creates more manual backup manifests than the configured ceiling and verifies that the native retention path preserves every pre-existing manifest. Both tests are intended to prevent accidental enabling of name-based retention pruning.

## Related open gates

This decision does not close the separate archive/manifest transaction and restart-reconciliation work, descriptor-relative ZIP parent traversal, audit-overflow/displaced-checkpoint caller integration, or independent security review. Those remain separate acceptance gates.
