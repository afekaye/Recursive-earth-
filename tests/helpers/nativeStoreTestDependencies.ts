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
      path.dirname(paths.quarantineDirectoryPath) !== paths.storeDirectoryPath) {
    throw new Error('Native store test directories must be direct children of the retained store root.');
  }
  const root = openNativeReceiptStoreDirectory(loadNativeReceiptDescriptorAddon(), paths.storeDirectoryPath);
  let backupDirectory: ReturnType<typeof root.openChild> | null = null;
  let quarantineDirectory: ReturnType<typeof root.openChild> | null = null;
  try {
    const backupName = path.basename(paths.backupDirectoryPath);
    const quarantineName = path.basename(paths.quarantineDirectoryPath);
    for (const name of [backupName, quarantineName]) {
      try { root.mkdir(name, 0o700); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    backupDirectory = root.openChild(backupName);
    backupDirectory.assertPrivate();
    quarantineDirectory = root.openChild(quarantineName);
    quarantineDirectory.assertPrivate();
    return { storeDirectory: root, backupDirectory, quarantineDirectory, onTransactionPhase };
  } catch (error) {
    for (const directory of [quarantineDirectory, backupDirectory, root]) {
      try { directory?.close(); } catch { /* preserve construction failure */ }
    }
    throw error;
  }
}
