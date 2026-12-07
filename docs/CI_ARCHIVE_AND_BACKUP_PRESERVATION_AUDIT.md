# CI, Project Archive and Backup Preservation Boundary Audit

**Cycle:** 169  
**Scope:** tracked source-control ignore policy, CI secret scanning, project ZIP archive exclusions, local backup retention/deletion behavior.  
**Baseline:** source branch `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; progress ledger branch `docs/recursive-earth-500-cycle-ledger-2026-12-06`.  
**Method:** read-only inspection of the tracked repository tree, both workflow definitions, `projectArchive.ts`, and `server/backupManager.ts`. No archive was generated, no backup operation was invoked, and no local files, secrets, backups, or production data were accessed.

## Evidence inspected

- Recursive Git tree for `main`: no tracked `.gitignore` entry is present. The tree contains `.env.example`, two workflows, `projectArchive.ts`, and `server/backupManager.ts`.
- `.github/workflows/ci.yml`, blob `4dbac2b40e01ab6639ba6c7f0529cc894531a61c`: runs locked dependency install, tests, type checks and production build; no secret-scanning step is defined.
- `.github/workflows/recursive-earth-verify.yml`, blob `5026d7d86d7627207921060e0cdc8c2b5625595f`: checks source revision and selected safe-template conditions, installs locked dependencies, runs tests/type checks/build; no secret scanner or archive-exclusion test is defined.
- `projectArchive.ts`, blob `f50a2bcab1b9209ab1675ce4a0ce711e556b9266`, lines 18–30 and 65–130: excludes node_modules, dist/build/coverage, .git, backups, tmp, .env* except .env.example, local state filename patterns, .rebackup, ZIP/log/map files, and several certificate/key extensions. Traversal recursively includes other regular files and skips symlinks.
- `server/backupManager.ts`, blob `9d104e748da7a49322f725c874537427a22600b8`, lines 274–298 and 302–345: after writing a backup archive and manifest, `createBackupBundle()` calls `pruneBackups()`; the retention routine unlinks archive and manifest pairs beyond 50 manual backups and 80 pre-operation backups.

## Finding RE-259 — no tracked ignore policy protects local secrets and state from accidental commits

**Root cause:** the inspected `main` tree has no `.gitignore`. There is therefore no repository-level default protection for local `.env` files, state snapshots, backups, logs, private keys and other local-only artifacts.

**Impact/evidence:** developers/operators can accidentally stage local credentials or state/backup files when working in a local checkout. The archive builder has separate exclusions, but those do not prevent Git commits. No claim is made that any secret or local state file is currently committed.

**Preferred solution:** add a reviewed `.gitignore` with explicit rules for real `.env` files (while allowing `.env.example`), local Recursive Earth state and last-good files, backups/quarantine, local logs, build outputs, dependency directories, and common credential/private-key files. Keep allowlisted safe templates and source fixtures tracked. Add a CI guard that fails if known prohibited local artifact patterns are tracked.

**Alternative:** use repository-level push protection/secret scanning and local pre-commit checks as compensating controls, but these do not replace a correct ignore file.

**Dependencies/resources:** additive repository change; review existing tracked paths before adding patterns so no legitimate source, user data, or protected historical record is removed from Git.

**Security/data implications:** do not untrack or delete any existing files as part of this audit. Adding ignore rules affects only future untracked files unless a separate approved untracking action is taken.

**Verification criteria:** test `git check-ignore` against synthetic filenames; assert `.env.example` remains trackable; CI detects prohibited tracked files; verify no existing tracked file is deleted or changed by the ignore-policy addition.

**Approval/status:** additive ignore-policy proposal is safe, but any untracking/deletion of already tracked content requires explicit Owner approval. Inspected; missing tracked ignore policy confirmed; no source/data changes; no runtime test; not independently verified.

## Finding RE-260 — project archive denylist does not cover common credential locations and names

**Root cause:** `projectArchive.ts` uses a finite filename/extension and directory denylist, then includes every other regular file encountered under the project root. It excludes common key/certificate extensions and `.env`, but does not explicitly exclude common credential directories and extensionless or JSON credential files (for example SSH/AWS/cloud credential stores, package-manager auth files, generic credentials JSON, or extensionless private-key names). The CI workflows do not run secret scanning or a project-archive exclusion test.

**Impact/evidence:** a locally stored credential file using an unlisted path/name can be included in an Owner-generated project ZIP even though obvious `.env`, state and backup files are excluded. No project archive was generated and no actual credential file was inspected; this is a static coverage gap, not evidence of an actual leak.

**Preferred solution:** move from a broad include-all traversal to an explicit source/project allowlist where feasible; otherwise expand denylisted credential directories and names, add content-based secret scanning over the exact collected file set, and fail closed or require explicit Owner review when a high-confidence secret match occurs. Produce a redacted pre-export manifest showing excluded paths and scan status before the Owner confirms export. Keep a safe override workflow only for false positives, with audit logging.

**Alternative:** retain the current traversal but add comprehensive path/name exclusions and a mandatory high-confidence secret scan before ZIP assembly. This is less robust than an allowlist because new credential formats can be missed.

**Dependencies/resources:** archive UI consumer review; maintained secret-pattern rules; test fixtures containing synthetic fake credentials only; performance budget for scanning up to the existing 10,000-file/128 MiB archive limits.

**Security/data implications:** never upload archive contents to an external scanner; scanning must be local/in-process or otherwise explicitly Owner-authorized. Do not silently omit ordinary user project data. No archive was created or shared.

**Verification criteria:** synthetic fixtures for .env, .ssh, cloud credentials, package auth, extensionless keys, certificate formats, generic credential JSON and benign lookalikes; prove secret fixtures are excluded/blocked while ordinary project assets and .env.example remain included; symlink traversal remains blocked; archive manifest/hash matches final included set; UI explains scan failures; independent review confirms no secret bytes in ZIP.

**Approval/status:** archive policy and user-facing export behavior require Owner approval before source changes. Inspected; static exclusion gap confirmed; solution and alternative designed; no archive generation or code changes; no runtime tests; not independently verified.

## Finding RE-261 — automatic backup retention deletes existing backup archives and manifests

**Root cause:** `pruneBackups()` partitions backup manifests into manual and pre-operation classes, then calls `fs.unlinkSync` on stale archive and manifest files when counts exceed `MAX_MANUAL_BACKUPS = 50` or `MAX_PREOP_BACKUPS = 80`. `createBackupBundle()` invokes this pruning automatically after writing each new backup.

**Impact/evidence:** creating a new backup can automatically delete older backup archives and their manifests. This conflicts with the current Owner instruction: never delete, overwrite, or discard existing backups or user data. The audit did not invoke backup creation or deletion; no existing backup was touched.

**Preferred solution:** disable automatic destructive pruning and preserve all existing backup archive/manifest pairs. Replace count-based deletion with non-destructive storage monitoring, warning thresholds and an Owner-visible capacity report. If storage reaches a configured safety ceiling, stop or pause new backup creation with an explicit error rather than deleting old backups. Any future retention/deletion policy must be separately authorized by the Owner and require verified off-host preservation plus a reversible approval record.

**Alternative:** move older backups to a separately provisioned, Owner-approved immutable archive tier only after checksum verification and confirmation that the original remains intact; this is not permission to delete the local original and may require additional storage/cost approval.

**Dependencies/resources:** Owner decision on storage capacity and backup pause behavior; non-destructive metrics; fault-injection tests; storage expansion planning if needed.

**Security/data implications:** this is a direct backup-preservation concern. Do not run the current prune path against real data, do not manually remove files, and do not change backup retention code without the approved remediation and tests. Existing backups must remain intact.

**Verification criteria:** with synthetic test directories above both thresholds, backup creation must preserve every prior archive and manifest; capacity limit must return a visible failure without deleting/overwriting prior data; checksums before/after remain identical; audit records explain paused backup creation; restart/recovery can enumerate all preserved manifests; independent file-level verification confirms no deletion.

**Approval/status:** the no-deletion constraint is explicit in the current Owner instruction. No backup was created or deleted. Source correction remains proposed pending an isolated implementation/test plan and review; no code changes or runtime tests; not independently verified.

## Cycle acceptance and remediation register

- RE-259: inspected; solution designed; additive ignore policy can be prepared, but no existing tracked files may be untracked or deleted without approval.
- RE-260: inspected; solution designed; archive policy/UI source changes require Owner approval.
- RE-261: inspected; high-priority conflict with the current no-backup-deletion instruction; remediation designed; no deletion operation was invoked.
- No finding is marked fixed. No archive was generated, no backup operation was invoked, and no secrets, user data, database, or production configuration were accessed or changed.
- **Exact next action:** Cycle 170 — audit CORS and cache behavior for public bootstrap/auth endpoints; determine whether cross-origin sites can read Owner bootstrap metadata or submit cross-site claim attempts. Read-only source review; do not send live cross-origin requests or change CORS configuration.
- **Meaningful cycles completed:** 110
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** distinct source-control, export-boundary and backup-preservation weaknesses have root causes, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. No artificial closure.

## RE-261 implementation update — 2026-12-07

The explicit Owner preservation instruction authorizes a non-destructive code correction in an isolated draft PR:

- **PR:** https://github.com/afekaye/Recursive-earth-/pull/37
- **Branch:** safety/preserve-all-backups-no-auto-pruning
- **Head:** 30cf28527afc5c7db99e9dba1b5a0ad6fdf8c40e
- **Changes:** removed automatic pruning from active server/backupManager.ts; removed the 50-manual/80-pre-operation deletion thresholds; added atomicCreateFile() using an exclusive same-directory hard link so an existing backup/manifest path fails with EEXIST instead of being replaced; increased new backup IDs to 128-bit random suffixes.
- **Regression tests:** 51 manual and 81 pre-operation backup pairs remain present; existing file collision returns EEXIST and original bytes remain unchanged; new atomic file leaves no temp residue. Tests use temporary fixtures only.
- **CI:** latest PR workflows passed, including persistence/authorization tests, hardening regression tests, TypeScript checks and production build. The package test script includes tests/backupRetentionPreservation.test.ts.
- **Diff review:** only package.json, active server/backupManager.ts and the new regression test file changed. No backup data was read or modified.
- **Legacy duplicate:** root backupManager.ts/store.ts remain unchanged to preserve historical files. Active server.ts imports ./server/store.ts, which imports ./server/backupManager.ts. The root-level duplicate is not used by the active server bootstrap and must not be reactivated without equivalent safeguards.
- **Status:** implemented in isolated branch; CI-tested; not merged, not deployed and not independently verified on Android/Windows/network filesystems. PR remains Draft pending Owner review. The main branch still contains the old pruning behavior until an approved merge, so do not treat RE-261 as resolved in production.
- **Follow-up:** design non-destructive capacity monitoring and pause-new-backup behavior; determine safe hard-link support or platform-specific exclusive-create adapters; ensure backup-required operations fail closed when backup creation fails (RE-255).
- **Exact next action:** Owner review of PR #37 and storage-capacity policy. Do not merge or deploy without explicit approval.
