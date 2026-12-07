# Recursive Earth — Cycle 253: non-destructive snapshot recovery and marker ownership

Date: 2026-12-07  
Base: `a083c4b122a429c68c085cdeb6cbdf020ac20d1e` (Cycle 237 prototype head)  
Branch: `prototype/cycle-253-nondestructive-snapshot-recovery-2026-12-07`  
Scope: isolated POSIX-oriented filesystem prototype and synthetic temporary-directory tests only.

## Finding and root cause

Cycle 237 recovery validates that a transaction marker contains a basename beginning with `snapshot-`, but does not bind that filename to the exact sequence and digest. For any marker that differs from the current manifest, recovery unlinks the named candidate and its temporary file. A validly shaped but altered marker can therefore name a retained historical snapshot, and cleanup can delete that historical file. The recovery loop also deletes all matching snapshot temporary files and CURRENT.json.tmp without proving they belong to the active transaction.

## Resolution implemented

- Require the transaction filename to equal exactly `snapshot-{sequence}-{sha256}.bin`; sequence must be a non-boolean nonnegative integer and digest must be 64 lowercase hexadecimal characters.
- A marker exactly matching the independently verified current manifest is treated as completed-commit cleanup; only that transaction marker is removed.
- A valid but uncommitted candidate is preserved with its marker and all candidate/temp files. Recovery raises `SnapshotQuarantined` rather than deleting files or guessing transaction ownership.
- A marker with a sequence that does not advance the current committed sequence is quarantined.
- Malformed/ambiguous markers are preserved and quarantined.
- Removed blanket cleanup of `snapshot-*.bin.tmp` and `CURRENT.json.tmp`; recovery no longer deletes unowned temporary evidence.
- New installs fail closed when a transaction marker or known temporary file remains, pending manual review.

## Alternative and trade-off

The preferred safe behavior is non-destructive quarantine, not automatic cleanup. It may leave an interrupted candidate and block subsequent installs until Owner-supervised review, but it preserves the previous committed snapshot and all ambiguous evidence. If later automation is required, add a unique transaction ID and a signed, durable ownership receipt for each temporary artifact; never infer ownership from a filename prefix alone.

## Verification status

The inherited Cycle 237 suite had 14 tests. Four new adversarial tests were added:
1. A marker pointing at a retained historical snapshot cannot delete it.
2. A marker filename not bound to its sequence/digest is rejected and preserved.
3. An uncommitted candidate and marker remain available while the previous committed snapshot remains readable.
4. A stale CURRENT.json.tmp is preserved rather than blanket-deleted.

**Exact-head verification:** GitHub Actions PR run `47916723188` on final PR head `cb25991f6818ef190d17e6b66949e1612c06e017` passed **18/18 tests, 0 failures, 0 errors**; strict py_compile passed. Application run `47916723117` on the same head passed persistence/authorization tests (**88 passed, 0 failed, 2 skipped**), both TypeScript validation jobs, and production build. The earlier push run `47916670050` also passed 18/18 on workflow commit `6b2e36410e74d9bbe4f952c379922bf78bd93a15`.

## Security and data preservation

Temporary-directory fixtures only. No production filesystem, user data, backups, SQL/Supabase, database, credentials, permissions, canonical roots, protected descendants or deployments changed. No snapshot or backup was deleted or overwritten.

Production still requires filesystem qualification, durable transaction ownership, process fencing, authenticated manifests, signed quorum checkpoints, independent anti-rollback state and power-loss testing. If an artifact cannot be proven transaction-owned, preserve it and quarantine.

## Next action

Exact-head CI confirms the non-destructive recovery suite. Next: independently review that no recovery branch unlinks a snapshot or unowned temporary artifact, then reconcile with Cycle 252's final commit-boundary check. Keep Draft/unmerged pending sequential review and Owner authorization.
