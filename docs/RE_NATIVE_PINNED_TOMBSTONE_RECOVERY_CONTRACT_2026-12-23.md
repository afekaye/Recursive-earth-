# RE-NATIVE — pinned-removal tombstone recovery contract (2026-12-23)

Status: design contract / implementation blocker. This document does not claim restart recovery is implemented.

## Source facts

The Linux native primitive in `tests/native/native_dirfd_capability.c` currently:

1. Requires a private parent directory and its cooperative exclusive flock.
2. Pins the target inode through an already-open file or directory capability.
3. Checks the current basename with `fstatat(..., AT_SYMLINK_NOFOLLOW)`.
4. Renames the basename to a random same-directory `.re-pin-<128-bit-random>` name using `renameat2(RENAME_NOREPLACE)`.
5. Checks the moved tombstone inode against the retained descriptor.
6. Unlinks the tombstone, then fsyncs the parent directory.
7. Returns typed `removed`, `stale`, `absent` or `uncertain` outcomes.

The random tombstone name contains no operation ID, original basename, expected identity or durable intent reference. The native directory listing can enumerate such names, but there is no restart reconciliation routine that can safely associate a tombstone with its interrupted caller. The staged-import tree remover treats unexpected entries as an error and preserves the stage record; this is safe preservation, not tombstone recovery.

## Crash-state matrix — current protocol

| Crash boundary | Possible namespace after restart | Safe current conclusion |
|---|---|---|
| Before rename | Original basename may remain | Re-check exact pinned identity; do not infer deletion |
| After rename, before moved-inode verification | Random tombstone may contain original object; original basename absent | Orphan candidate; preserve and report uncertain |
| After moved-inode verification, before unlink | Random tombstone contains intended object | Orphan candidate; preserve and report uncertain |
| During/after unlink, before parent fsync | Tombstone may be absent or may reappear after crash depending on filesystem durability | Preserve uncertainty; absence alone is not a durable receipt |
| After parent fsync succeeds | Tombstone deletion is durably acknowledged | Removed |
| Any unexpected tombstone substitution or identity mismatch | Tombstone may contain a replacement or displaced object | Never unlink based on name/prefix; preserve and escalate |

No code may treat “original basename absent” as proof that the tombstone is absent or that deletion is durable.

## Required journaled protocol (next implementation)

A recovery-capable protocol must persist a durable intent before moving the basename:

1. Under the parent namespace lock, pin and validate the target descriptor and current basename identity.
2. Allocate a cryptographically random operation ID and tombstone basename. Bind both in one canonical intent record with: format version, operation ID, original basename, tombstone basename, object type, exact native identity (device, inode, mount identity where available, and seconds+nanos timestamps), boot identity where required, and intent digest.
3. Write the intent to a private exclusive stage file, fsync the file, publish it no-replace, and fsync the parent directory. Do not rename the target until this barrier is confirmed.
4. Rename original basename to the recorded tombstone using no-replace semantics; fsync the parent directory.
5. Reopen the tombstone relative to the retained parent, compare its exact identity to the intent and retained descriptor, then unlink/rmdir only that verified tombstone.
6. Fsync the parent directory after deletion.
7. Remove the intent record by pinned identity and fsync the parent directory again.
8. Return `removed` only after the final directory barrier is confirmed. Any post-publication barrier failure is typed as uncertain and requires reconciliation.

The intent must be immutable and no-replace. Every record read during recovery is size-bounded, parsed strictly, identity-pinned and checked for canonical encoding/digest. Unknown versions and malformed records are preserved.

## Restart reconciliation rules

Recovery runs only while holding the same exclusive parent namespace lock and only after the service-private directory trust boundary is re-established.

- Intent + original basename matches expected identity + tombstone absent: operation did not visibly move the object; report retryable/not-started only after checking no conflicting tombstone.
- Intent + original absent + tombstone matches expected identity: the interrupted operation owns the tombstone; recovery may finish the recorded deletion and directory barriers.
- Intent + original absent + tombstone absent: report deletion-complete-but-receipt-uncertain; publish a durable completion receipt before removing the intent. Never infer success from the absent original name alone.
- Intent + original basename contains a different identity: preserve the replacement. Reconcile only the exact recorded tombstone; never overwrite or remove the replacement.
- Tombstone identity mismatch, multiple matching candidates, missing/corrupt intent, unknown type, unreadable entry, boot/mount mismatch, or any syscall uncertainty: preserve every candidate and intent, return unresolved, and require Owner-reviewed reconciliation.
- Tombstone with no matching durable intent: inventory only. Never automatically delete it, even if its name matches the reserved prefix.

## Required deterministic tests

1. Crash before intent fsync: target untouched; stage evidence may be cleaned only by exact pinned identity.
2. Crash after intent directory fsync but before rename: restart sees intent + original identity and safely resumes.
3. Crash immediately after rename and before verification: restart identifies exact tombstone via durable intent.
4. Crash after verification and before unlink: restart completes only the matching recorded deletion.
5. Crash after unlink and before parent fsync: test both possible post-restart namespace outcomes; no blind retry.
6. Crash after parent fsync and before intent removal: restart publishes/reuses completion receipt and removes only the exact intent.
7. Crash after intent unlink and before final parent fsync: restart is idempotent; no target resurrection or duplicate deletion.
8. Tombstone replacement between rename and verification: preserve replacement and displaced inode; never unlink the replacement.
9. Original basename concurrently replaced: preserve replacement and reconcile only the intent-bound object.
10. Corrupt, truncated, oversized, unknown-version, duplicated and mismatched intent records: preserve all evidence.
11. Same-UID non-cooperating namespace mutation: explicitly test and document the boundary; cooperative flock is not a security boundary against that actor.
12. Fresh-process restart with no in-memory capability state.

## Acceptance gates

- Implement the durable intent and completion-receipt protocol in C, Node-API and TypeScript as one versioned ABI.
- Keep old unjournaled `.re-pin-*` entries inventory-only; there is no trustworthy association to an original operation, so they cannot be auto-deleted.
- Add deterministic syscall failpoints at every boundary above and fresh-process recovery tests.
- Prove no name-based recursive cleanup fallback in native mode.
- Obtain independent Agent 2 review on the exact implementation head.
- Do not claim macOS/Windows support from this Linux-only implementation.

## Scope and safety

This contract is based on the preserved PR #298 native implementation plus PR #299's uncertain-cleanup preservation fix. It does not change production data, Supabase, migrations, permissions, secrets, deployment or any existing PR head.