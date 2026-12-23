import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NativeJournaledDirectoryDeletion, NativeJournaledDirectoryDeletionError } from '../server/receiptArchive/nativeJournaledDirectoryDeletion.ts';
import { loadNativeReceiptDescriptorAddon, openNativeReceiptStoreDirectory } from '../server/receiptArchive/nativeAddonLoader.ts';

test('production native addon journals and removes an empty directory', () => {
  assert.ok(process.env.RE_NATIVE_DIRFD_ADDON, 'CI must provide the production native addon');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-dir-delete-'));
  fs.chmodSync(root, 0o700);
  try {
    fs.mkdirSync(path.join(root, 'empty-target'), { mode: 0o700 });
    const addon = loadNativeReceiptDescriptorAddon();
    const parent = openNativeReceiptStoreDirectory(addon, root);
    try {
      const operationId = new NativeJournaledDirectoryDeletion(parent).remove('empty-target');
      assert.match(operationId, /^[a-f0-9-]{36}$/);
      assert.equal(fs.existsSync(path.join(root, 'empty-target')), false);
      assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-dir-tombstone-')), false);
      assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-dir-delete-intent-')), false);
      assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-dir-delete-receipt-')), true);
    } finally { parent.close(); }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('non-empty directory is preserved and no deletion intent is published', () => {
  assert.ok(process.env.RE_NATIVE_DIRFD_ADDON, 'CI must provide the production native addon');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-dir-delete-nonempty-'));
  fs.chmodSync(root, 0o700);
  try {
    fs.mkdirSync(path.join(root, 'nonempty-target'), { mode: 0o700 });
    fs.writeFileSync(path.join(root, 'nonempty-target', 'keep.bin'), 'preserve');
    const addon = loadNativeReceiptDescriptorAddon();
    const parent = openNativeReceiptStoreDirectory(addon, root);
    try {
      assert.throws(
        () => new NativeJournaledDirectoryDeletion(parent).remove('nonempty-target'),
        (error: unknown) => error instanceof NativeJournaledDirectoryDeletionError && error.code === 'NOT_EMPTY'
      );
      assert.equal(fs.readFileSync(path.join(root, 'nonempty-target', 'keep.bin'), 'utf8'), 'preserve');
      assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-dir-delete-intent-')), false);
    } finally { parent.close(); }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
