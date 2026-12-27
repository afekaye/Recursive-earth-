import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBackupBundle, recoverStateFromBackups } from '../server/backupManager.ts';
import { NativeStoreTransactionCoordinator } from '../server/nativeStoreTransactionCoordinator.ts';
import { loadNativeReceiptDescriptorAddon } from '../server/receiptArchive/nativeAddonLoader.ts';

test('native recovery enumerates a renamed backup directory through its capability under one shared writer scope', () => {
  assert.ok(process.env.RE_NATIVE_DIRFD_ADDON, 'CI must build and configure the production native descriptor addon');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-backup-recovery-snapshot-'));
  fs.chmodSync(root, 0o700);
  const globalRoot = path.join(root, 'global');
  const backupRoot = path.join(root, 'backup');
  const displacedBackupRoot = path.join(root, 'backup-displaced');
  fs.mkdirSync(globalRoot, { mode: 0o700 });
  fs.mkdirSync(backupRoot, { mode: 0o700 });

  const addon = loadNativeReceiptDescriptorAddon();
  const globalDirectory = addon.openTrusted(globalRoot);
  const backupDirectory = addon.openTrusted(backupRoot);
  const coordinator = new NativeStoreTransactionCoordinator(backupDirectory, undefined, globalDirectory);
  const state = {
    owner_email: 'owner@test.invalid',
    owner_claimed: true,
    users: [{ id: 'owner-1', email: 'owner@test.invalid', role: 'owner' }],
    policies: {},
    sectors: [{ id: 'positive' }],
    descendants: [],
    audit_logs: [],
  };
  let sharedScopeCalls = 0;
  const originalRunWithSharedWriterScope = coordinator.runWithSharedWriterScope.bind(coordinator);
  coordinator.runWithSharedWriterScope = ((write: (scope: { markUncertain(): void }) => unknown) => {
    sharedScopeCalls += 1;
    return originalRunWithSharedWriterScope(write);
  }) as typeof coordinator.runWithSharedWriterScope;

  try {
    const manifest = createBackupBundle({
      state,
      trigger: 'manual_owner',
      actorEmail: 'owner@test.invalid',
      backupDir: backupRoot,
      reason: 'prove native capability recovery enumeration and generation fencing',
      nativeDirectory: backupDirectory,
      nativeTransactions: coordinator,
    });
    assert.equal(backupDirectory.list().includes(`${manifest.id}.manifest.json`), true);
    assert.equal(backupDirectory.list().includes(manifest.archive_filename), true);

    // Remove the pathname used by legacy enumeration while retaining the
    // already-open directory capability. Recovery must not silently return
    // "no backups" merely because the directory name moved.
    fs.renameSync(backupRoot, displacedBackupRoot);
    sharedScopeCalls = 0;

    const recovered = recoverStateFromBackups({
      lastGoodFile: path.join(globalRoot, 'state.json.last-good'),
      backupDir: backupRoot,
      validateState: (value: unknown): value is typeof state =>
        Boolean(value && typeof value === 'object' && !Array.isArray(value)),
      nativeDirectory: backupDirectory,
      nativeStoreDirectory: globalDirectory,
      nativeBackupTransactions: coordinator,
    });

    assert.equal(recovered?.source, 'backup_archive');
    assert.equal(recovered?.backupId, manifest.id);
    assert.deepEqual(recovered?.recoveredState, state);
    assert.ok(sharedScopeCalls >= 3, 'recovery, verification and verified consumption each enter the shared writer scope');
  } finally {
    backupDirectory.close();
    globalDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
