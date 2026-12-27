import path from 'node:path';
import { openNativeReceiptStoreDirectory } from '../../server/receiptArchive/nativeAddonLoader.ts';
import { loadNativeReceiptDescriptorAddon } from '../../server/receiptArchive/nativeAddonLoader.ts';
import type {
  NativeStorePersistenceDependencies,
  NativeStorePersistencePaths,
} from '../../server/store.ts';

export function createNativeStoreTestDependencies(
  paths: NativeStorePersistencePaths,
  onTransactionPhase?: NativeStorePersistenceDependencies['onTransactionPhase'],
): NativeStorePersistenceDependencies {
  if (path.dirname(paths.backupDirectoryPath) !== paths.storeDirectoryPath ||
      path.dirname(paths.quarantineDirectoryPath) !== paths.storeDirectoryPath ||
      (paths.auditArchiveDirectoryPath && path.dirname(paths.auditArchiveDirectoryPath) !== paths.storeDirectoryPath) ||
      (paths.displacedCheckpointDirectoryPath && path.dirname(paths.displacedCheckpointDirectoryPath) !== paths.storeDirectoryPath) ||
      (paths.importStagingDirectoryPath && path.dirname(paths.importStagingDirectoryPath) !== paths.storeDirectoryPath)) {
    throw new Error('Native store test directories must be direct children of the retained store root.');
  }
  const root = openNativeReceiptStoreDirectory(loadNativeReceiptDescriptorAddon(), paths.storeDirectoryPath);
  let backupDirectory: ReturnType<typeof root.openChild> | null = null;
  let quarantineDirectory: ReturnType<typeof root.openChild> | null = null;
  let auditArchiveDirectory: ReturnType<typeof root.openChild> | null = null;
  let displacedCheckpointDirectory: ReturnType<typeof root.openChild> | null = null;
  let importStagingDirectory: ReturnType<typeof root.openChild> | null = null;
  try {
    const backupName = path.basename(paths.backupDirectoryPath);
    const quarantineName = path.basename(paths.quarantineDirectoryPath);
    const auditName = paths.auditArchiveDirectoryPath ? path.basename(paths.auditArchiveDirectoryPath) : null;
    const displacedName = paths.displacedCheckpointDirectoryPath ? path.basename(paths.displacedCheckpointDirectoryPath) : null;
    const stagingName = paths.importStagingDirectoryPath ? path.basename(paths.importStagingDirectoryPath) : null;
    for (const name of [backupName, quarantineName, auditName, displacedName, stagingName].filter((item): item is string => Boolean(item))) {
      try { root.mkdir(name, 0o700); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    backupDirectory = root.openChild(backupName);
    backupDirectory.assertPrivate();
    quarantineDirectory = root.openChild(quarantineName);
    quarantineDirectory.assertPrivate();
    if (auditName) {
      auditArchiveDirectory = root.openChild(auditName);
      auditArchiveDirectory.assertPrivate();
    }
    if (displacedName) {
      displacedCheckpointDirectory = root.openChild(displacedName);
      displacedCheckpointDirectory.assertPrivate();
    }
    if (stagingName) {
      importStagingDirectory = root.openChild(stagingName);
      importStagingDirectory.assertPrivate();
    }
    return {
      storeDirectory: root,
      backupDirectory,
      quarantineDirectory,
      auditArchiveDirectory: auditArchiveDirectory ?? undefined,
      displacedCheckpointDirectory: displacedCheckpointDirectory ?? undefined,
      importStagingDirectory: importStagingDirectory ?? undefined,
      onTransactionPhase,
    };
  } catch (error) {
    for (const directory of [importStagingDirectory, displacedCheckpointDirectory, auditArchiveDirectory, quarantineDirectory, backupDirectory, root]) {
      try { directory?.close(); } catch { /* preserve construction failure */ }
    }
    throw error;
  }
}
