# Pinned backup directory qualification — 2026-12-12

## Scope

This is an isolated, test-only qualification of independently pinned backup source and destination directory capabilities. It builds on the Linux `/proc/self/fd` adapter from PR #181. It does not modify application or production code.

## Evidence added

- `BACKUP-PIN-01` opens the backup source and destination independently, then renames their common trusted ancestor and replaces its old pathname with an attacker-controlled symlink.
- The test includes an intentionally unpinned control write and proves it is redirected into the attacker directory.
- The pinned source read and destination segment/manifest publication remain under the displaced original directories; the attacker destination's sentinel remains unchanged.
- `BACKUP-PIN-02` injects interruption before manifest publication and verifies no manifest is published; it also verifies no-replace publication fails with `EEXIST` and preserves the existing manifest.

## What this does not prove

The tests qualify the directory capability itself. They do **not** yet route `SyntheticReceiptArchive.exportBackup()` or `restoreBackup()` through these source/destination capabilities. Those methods remain path-based in the current archive model, as documented in PR #181. Therefore this PR must not be interpreted as closing the archive-level backup path race.

The next integration step is to add explicit pinned-capability parameters to the synthetic archive backup methods, move every segment, staging, manifest, cleanup and directory-sync operation through the relevant capability, and add end-to-end failure injection at each publication boundary.

## Platform and filesystem limits

This remains Linux-only and depends on procfs descriptor paths. It does not qualify Windows handle/reparse-point semantics, extended ACLs, mount-namespace attacks, cross-process locking, or native `openat2`/`renameat2` implementations. The adapter's no-replace publication uses same-filesystem hard-link creation and is limited to regular files; it does not claim general rename semantics.

## Safety

Draft/unmerged test-only work. No production integration, merge, deployment, SQL/Supabase writes, canonical-root changes, or `re_descendants` changes.
