# Agent 1 — local backup resource and path review

Status: source-reviewed; documentation-only record. No live backup directory was accessed, no backup bytes were read or modified, and no production filesystem or restore operation was performed.

Reviewed source revision: `8b1b1c433b961ca8fe219360e3177c8312db9777`
PR: #230, branch `agent1/completion-agent-contracts-2026-12-16`

## 1. Resource ceilings now present in source

The current `server/backupManager.ts` implementation defines:

- Maximum decompressed local state: 128 MiB (`MAX_LOCAL_BACKUP_STATE_BYTES`).
- Maximum compressed local archive: 129 MiB (`MAX_LOCAL_BACKUP_ARCHIVE_BYTES`).
- Archive reads: 64 KiB chunks, with a running byte count that rejects growth beyond the compressed ceiling.
- Archive open: `O_NOFOLLOW` on the final archive pathname component, followed by regular-file and before/after descriptor metadata checks.
- Gzip verification: `gunzipSync` with `maxOutputLength` set to the decompressed-state ceiling.
- Backup creation: rejects serialized state and gzip output above the same respective limits before publishing.

Exact-head verification:
- Code head `8b1b1c433b961ca8fe219360e3177c8312db9777`:
  - Workflow `49915866742`: 4/4 jobs passed.
  - Workflow `49915866566`: typecheck-and-build passed.
- Documentation head `4b10d57645add2b7e4869cadd4e564f42fcbe479`:
  - Workflow `49916495594`: four jobs passed (persistence/authorization tests, both TypeScript validations, production build).
  - Workflow `49916495616`: typecheck-and-build passed.
- The decompression-bomb and sparse-oversize regression tests are included in the successful code verification workflow.

These results establish that the checked code and tests passed those CI jobs. They do not establish that existing user backup files fit the new ceilings.

## 2. Retained-backup size inventory — blocked on live data

A valid compatibility inventory requires read-only access to the actual configured backup directory (or an Owner-provided export of its manifest metadata and file sizes). The Git repository source and CI run do not expose the live installation's retained backup directory. No file-size distribution, largest archive, raw-state size, or outlier count can therefore be truthfully reported from this review.

Required read-only inventory before release:
1. Resolve and identify the configured backup directory without following untrusted path components.
2. Enumerate manifest/archive pairs without opening or modifying archive contents.
3. Record backup ID, trigger, creation time, manifest raw/compressed byte counts, and actual archive file size.
4. Compare actual sizes against 128 MiB raw and 129 MiB compressed limits; flag missing, mismatched, oversized, or malformed pairs.
5. Report totals, min/median/p95/max, counts above each limit, and orphan archive/manifest counts.
6. Preserve all files. Do not prune, rewrite manifests, verify by mutating the manifest, or run restore as part of the inventory.

Until this is completed, compatibility with previously retained backups remains unverified. A pre-release migration/exception policy must be designed if any legitimate retained backup exceeds the new limits; do not silently raise limits or delete oversized backups.

## 3. Parent-directory anchoring — confirmed unresolved

The current archive reader applies `O_NOFOLLOW` to the final archive path component. This does not anchor the parent directory. The caller-supplied `backupDir` is used by path-based operations including recursive directory creation, archive/manifest reads, atomic writes, listing, and retention. A symlink or directory substitution in a parent component can therefore redirect those operations even though the final archive component itself is opened with no-follow semantics.

The manifest path is also read with `existsSync` / `readFileSync` and later replaced through path-based `atomicWriteFile`; it does not receive the archive reader's final-component no-follow and descriptor-identity treatment. The existing approach must not be described as complete directory-path confinement.

A robust fix must be selected against the supported runtime/OS matrix. Prefer a trusted, pre-established backup-directory capability and descriptor-relative operations (openat-style, no-follow traversal, identity checks and descriptor-relative publication) where supported. If the Node runtime cannot provide the required primitive portably, use a narrowly scoped, reviewed native helper or explicitly constrain and qualify the supported platform/filesystem contract. A check-then-`realpath`-then-path-operation workaround alone is not an adequate race-free fix. Do not implement a weaker cosmetic guard and call the issue resolved.

Acceptance evidence must include:
- symlinked parent at each path component;
- parent replacement between validation and open/write;
- final archive and manifest symlink substitution;
- directory replacement and mount/path identity changes where testable;
- concurrent attacker-controlled rename/swap attempts;
- proof that no read, write, rename, prune, or cleanup escapes the anchored directory;
- supported-platform behavior and fail-closed behavior when required primitives are absent.

## 4. Immutable manifest generations — still unresolved

The current verifier writes `last_verified_at` and `last_verification` back into the manifest after verification. The archive and manifest are published by two independent atomic file writes, so they are not one atomic generation. A crash between those writes can leave an orphan archive. The directory fsync in `atomicWriteFile` is best-effort and suppresses failures.

A safe next design should separate:
- immutable backup identity/content manifest;
- append-only or immutable verification receipts;
- a generation/activation record that identifies a complete archive+manifest pair;
- recovery evidence for incomplete generations.

Do not change legacy manifest semantics in place without a versioned compatibility plan. Do not make a manifest immutable merely by renaming it if the containing directory and activation pointer remain path-raceable or mutable.

Required fault matrix: crash/failure after archive staging, archive fsync, archive publication, manifest staging, manifest fsync, manifest publication, generation activation, directory fsync, read-back, verification receipt publication, and retention. Each case must select either the previous complete generation or the new fully verified generation; uncertain outcomes preserve all evidence and block destructive cleanup.

## 5. Current safe disposition

- Keep PR #230 OPEN / DRAFT / UNMERGED.
- No live backup inventory was possible in this repository-only review.
- Parent-directory anchoring and manifest immutability are not implemented.
- No backup was pruned, rewritten, migrated, restored, or deleted.
- No production database, permission, deployment, protected-root, or `re_descendants` change was made.
- No RECOIN transaction was performed.
- Journal compaction and authenticated Owner recovery remain separate design/implementation gates.

## 6. Latest exact-head CI — 2026-12-16

The PR head `af61218466e20c0a399f09eb3dc12b48ea666744` was checked directly against GitHub Actions. Both workflows completed successfully:
- Workflow `49916764941`: all four jobs passed — production build, canonical application/server TypeScript validation, persistence/authorization tests, and server/test TypeScript validation.
- Workflow `49916765236`: `typecheck-and-build` passed.

Five jobs succeeded in total on this exact head. This verifies those CI jobs only; it is not independent security review, live-backup compatibility evidence, power-loss testing, or cross-platform filesystem qualification. PR #230 remains OPEN / DRAFT / UNMERGED.
