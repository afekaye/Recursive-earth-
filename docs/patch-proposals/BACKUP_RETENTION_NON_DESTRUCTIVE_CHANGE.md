# Cycle 60 — Owner Review Proposal: Non-Destructive Backup Retention

**Target file:** `server/backupManager.ts` on main at `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Target blob:** `9d104e748da7a49322f725c874537427a22600b8`  
**Status:** Review-only patch proposal. Not applied to main or any runtime branch.

## 1. Proposed minimal diff

The safest immediate change is to remove automatic pruning, not replace it with another automatic deletion policy. Keep all existing archives and manifests. Storage capacity monitoring can be implemented as a separate, non-destructive feature after the preservation fix is reviewed.

```diff
diff --git a/server/backupManager.ts b/server/backupManager.ts
--- a/server/backupManager.ts
+++ b/server/backupManager.ts
@@
-const MAX_MANUAL_BACKUPS = 50;
-const MAX_PREOP_BACKUPS = 80;
@@
-function pruneBackups(backupDir: string): void {
-  const manifests = listBackupManifests(backupDir);
-  const manuals = manifests.filter((m) => m.trigger === 'manual_owner');
-  const preOps = manifests.filter((m) => m.trigger !== 'manual_owner');
-
-  const removeManifest = (m: BackupManifest) => {
-    try {
-      const archivePath = path.join(backupDir, m.archive_filename);
-      const manifestPath = path.join(backupDir, `${m.id}.manifest.json`);
-      if (fs.existsSync(archivePath)) fs.unlinkSync(archivePath);
-      if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath);
-    } catch {
-      // Retention cleanup is best-effort
-    }
-  };
-
-  if (manuals.length > MAX_MANUAL_BACKUPS) {
-    for (const stale of manuals.slice(MAX_MANUAL_BACKUPS)) {
-      removeManifest(stale);
-    }
-  }
-  if (preOps.length > MAX_PREOP_BACKUPS) {
-    for (const stale of preOps.slice(MAX_PREOP_BACKUPS)) {
-      removeManifest(stale);
-    }
-  }
-}
-
@@
-  pruneBackups(backupDir);
   return manifest;
 }
```

This proposal removes only automatic deletion. It does not delete, move, rewrite or migrate any existing backup.

## 2. New regression test proposal

No backup-retention-specific test file was found in the inspected repository tree. Add a dedicated test after Owner approval:

1. Create an isolated temporary backup directory.
2. Create 51 manual-owner backup bundles with unique fixture states; verify all 51 archive and manifest files remain.
3. Create 81 pre-operation backup bundles; verify all 81 archive and manifest files remain.
4. Verify each manifest's archive SHA-256 and decompressed state SHA-256.
5. Confirm creating a new backup does not remove or overwrite any earlier path.
6. Simulate archive-write failure and manifest-write failure; verify prior backups remain unchanged and the operation reports failure.
7. Verify inventory before/after by exact filenames, sizes and hashes.
8. Confirm no test touches the user's real backup directory.

The test should fail against the current main behavior once it exceeds the retention thresholds and pass after the proposed change.

## 3. Non-destructive capacity management (separate follow-up)

Removing pruning means disk capacity must be monitored:
- report total/available bytes and backup directory growth;
- warn the Owner at configurable thresholds;
- pause creation of noncritical automatic backups if capacity is critically low, while clearly reporting that no new backup was created;
- allow an Owner to export/copy archives to a separately approved destination;
- verify copied archive and manifest hashes before declaring export complete;
- never delete originals automatically.

Any later deletion must be a distinct explicit Owner action with a reviewed retention policy, independently verified replacement copy, exact selected backup IDs, and audit evidence. The current instruction remains preservation-first.

## 4. Risks and safeguards

- **Risk:** unlimited local backup growth can exhaust storage.
  - **Mitigation:** capacity alerts, noncritical backup pause and Owner-approved verified export; never silent deletion.
- **Risk:** existing backup folders may already have fewer than the historical count due prior pruning.
  - **Mitigation:** read-only inventory and recovery-point gap report; do not claim deleted backups can be restored unless another verified copy exists.
- **Risk:** removing constants/function could leave stale tests or references.
  - **Mitigation:** search all references, typecheck, build and run the new >50/>80 retention tests before approval.
- **Data protection:** no current backup files are touched by this proposal.

## 5. Approval request and exact next action

**Requested decision:** approve or reject the minimal source change that disables automatic backup deletion and the accompanying isolated tests. This proposal does not authorize production deployment.

Until approval, do not modify `server/backupManager.ts` on main. Continue preserving all backups and document the risk.

**Next action after approval:** implement on a dedicated non-production branch, inspect the diff, run focused tests/typecheck/build, verify no backup deletion calls remain on automatic backup creation paths, and request independent review before any merge/release.
