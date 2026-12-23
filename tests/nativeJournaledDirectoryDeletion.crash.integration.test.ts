import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  NativeJournaledDirectoryDeletion,
  NativeJournaledDirectoryDeletionError,
} from '../server/receiptArchive/nativeJournaledDirectoryDeletion.ts';
import {
  loadNativeReceiptDescriptorAddon,
  openNativeReceiptStoreDirectory,
} from '../server/receiptArchive/nativeAddonLoader.ts';

const childProgram = `
  import { NativeJournaledDirectoryDeletion } from './server/receiptArchive/nativeJournaledDirectoryDeletion.ts';
  import { loadNativeReceiptDescriptorAddon, openNativeReceiptStoreDirectory } from './server/receiptArchive/nativeAddonLoader.ts';
  const addon = loadNativeReceiptDescriptorAddon();
  const directory = openNativeReceiptStoreDirectory(addon, process.env.RE_TEST_ROOT);
  try {
    const deletion = new NativeJournaledDirectoryDeletion(directory);
    if (process.env.RE_TEST_MODE === 'remove') {
      deletion.remove(process.env.RE_TEST_TARGET);
    } else {
      try {
        deletion.recover();
      } catch (error) {
        if (process.env.RE_TEST_EXPECT_UNCERTAIN === '1' && error && error.code === 'UNCERTAIN') process.exit(23);
        throw error;
      }
    }
  } finally {
    directory.close();
  }
`;

function child(
  root: string,
  mode: 'remove' | 'recover',
  addonPath: string,
  options: { target?: string; crashAt?: string; expectUncertain?: boolean } = {},
) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    RE_TEST_ROOT: root,
    RE_TEST_MODE: mode,
    RE_NATIVE_DIRFD_ADDON: addonPath,
  };
  if (options.target) env.RE_TEST_TARGET = options.target;
  else delete env.RE_TEST_TARGET;
  if (options.crashAt) env.RE_NATIVE_CRASH_AT = options.crashAt;
  else delete env.RE_NATIVE_CRASH_AT;
  if (options.expectUncertain) env.RE_TEST_EXPECT_UNCERTAIN = '1';
  else delete env.RE_TEST_EXPECT_UNCERTAIN;
  return spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childProgram], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 30_000,
    env,
  });
}

function roots(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-rmdir-crash-'));
  fs.chmodSync(root, 0o700);
  return root;
}

const productionAddon = process.env.RE_NATIVE_DIRFD_ADDON;
const testAddon = process.env.RE_TEST_NATIVE_DIRFD_ADDON;

test('production addon recovers a directory tombstone in a fresh OS process after native rename crash', () => {
  assert.ok(productionAddon, 'CI must provide the production native addon');
  assert.ok(testAddon, 'CI must provide the RE_TESTING native addon');
  const root = roots();
  const target = 'rename-recovery-target';
  try {
    fs.mkdirSync(path.join(root, target), { mode: 0o700 });
    const crash = child(root, 'remove', testAddon, {
      target,
      crashAt: 'after_tombstone_rename_after_parent_fsync',
    });
    assert.equal(crash.status, 197, `native rename failpoint must terminate the first process: ${crash.stderr}`);
    const afterCrash = fs.readdirSync(root);
    assert.equal(afterCrash.some(name => name.startsWith('.re-rmdir-intent-')), true);
    assert.equal(afterCrash.some(name => name.startsWith('.re-tombstone-dir-')), true);
    assert.equal(fs.existsSync(path.join(root, target)), false);

    const recovery = child(root, 'recover', productionAddon);
    assert.equal(recovery.status, 0, `fresh process must reconcile the durable directory tombstone: ${recovery.stderr}`);
    const remaining = fs.readdirSync(root);
    assert.equal(remaining.some(name => name.startsWith('.re-rmdir-intent-')), false);
    assert.equal(remaining.some(name => name.startsWith('.re-tombstone-dir-')), false);
    assert.equal(remaining.some(name => name.startsWith('.re-rmdir-receipt-')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('fresh-process recovery fails closed after native rmdir but before parent fsync and receipt', () => {
  assert.ok(productionAddon, 'CI must provide the production native addon');
  assert.ok(testAddon, 'CI must provide the RE_TESTING native addon');
  const root = roots();
  const target = 'ambiguous-rmdir-target';
  try {
    fs.mkdirSync(path.join(root, target), { mode: 0o700 });
    const crash = child(root, 'remove', testAddon, {
      target,
      crashAt: 'after_tombstone_unlink_before_parent_fsync',
    });
    assert.equal(crash.status, 197, `native rmdir failpoint must terminate the first process: ${crash.stderr}`);
    const afterCrash = fs.readdirSync(root);
    assert.equal(fs.existsSync(path.join(root, target)), false);
    assert.equal(afterCrash.some(name => name.startsWith('.re-tombstone-dir-')), false);
    assert.equal(afterCrash.some(name => name.startsWith('.re-rmdir-intent-')), true);
    assert.equal(afterCrash.some(name => name.startsWith('.re-rmdir-receipt-')), false);

    const recovery = child(root, 'recover', productionAddon, { expectUncertain: true });
    assert.equal(recovery.status, 23,
      `fresh process must report UNCERTAIN rather than infer completion from absence: ${recovery.stderr}`);
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-rmdir-intent-')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('production addon removes empty directories and preserves non-empty tombstones for explicit recovery', () => {
  assert.ok(productionAddon, 'CI must provide the production native addon');
  const root = roots();
  try {
    fs.mkdirSync(path.join(root, 'empty-target'), { mode: 0o700 });
    fs.mkdirSync(path.join(root, 'nonempty-target'), { mode: 0o700 });
    fs.writeFileSync(path.join(root, 'nonempty-target', 'keep.txt'), 'preserve exact bytes', { mode: 0o600 });
    const addon = loadNativeReceiptDescriptorAddon();
    const directory = openNativeReceiptStoreDirectory(addon, root);
    try {
      const deletion = new NativeJournaledDirectoryDeletion(directory);
      deletion.remove('empty-target');
      assert.equal(fs.existsSync(path.join(root, 'empty-target')), false);

      assert.throws(
        () => deletion.remove('nonempty-target'),
        (error: unknown) => error instanceof NativeJournaledDirectoryDeletionError && error.code === 'UNCERTAIN',
      );
      const tombstone = fs.readdirSync(root).find(name => name.startsWith('.re-tombstone-dir-'));
      assert.ok(tombstone, 'non-empty directory remains under its durable tombstone');
      assert.equal(fs.readFileSync(path.join(root, tombstone, 'keep.txt'), 'utf8'), 'preserve exact bytes');

      fs.unlinkSync(path.join(root, tombstone, 'keep.txt'));
      deletion.recover();
      const remaining = fs.readdirSync(root);
      assert.equal(remaining.some(name => name.startsWith('.re-tombstone-dir-')), false);
      assert.equal(remaining.some(name => name.startsWith('.re-rmdir-intent-')), false);
    } finally {
      directory.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
