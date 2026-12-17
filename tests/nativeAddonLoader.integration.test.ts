import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  loadNativeReceiptDescriptorAddon,
  openNativeReceiptRoot,
} from '../server/receiptArchive/nativeAddonLoader.ts';

test('production native addon loads and performs descriptor-relative async file lifecycle', async () => {
  assert.ok(process.env.RE_NATIVE_DIRFD_ADDON, 'CI must set RE_NATIVE_DIRFD_ADDON to the built production artifact');
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-loader-'));
  fs.chmodSync(rootPath, 0o700);

  let root: Awaited<ReturnType<typeof openNativeReceiptRoot>> | undefined;
  let child: Awaited<ReturnType<typeof openNativeReceiptRoot>> | undefined;
  try {
    const addon = loadNativeReceiptDescriptorAddon();
    root = await openNativeReceiptRoot(addon, rootPath);
    await root.mkdirAsync('transaction');
    child = await root.openChildAsync('transaction');

    const staged = await child.createExclusiveAsync('state.stage', 0o600);
    const payload = Buffer.from('production-addon-loader-contract');
    assert.equal(await staged.writeAsync(payload), payload.length);
    await staged.syncAsync();
    await staged.closeAsync();

    await child.publishAsync('state.stage', 'state.json', false);
    await child.syncAsync();

    const pinned = await child.openReadAsync('state.json');
    assert.deepEqual(await pinned.readAsync(1024), payload);
    await pinned.closeAsync();
    await child.closeAsync();
    child = undefined;
    await root.closeAsync();
    root = undefined;
  } finally {
    if (child) await child.closeAsync().catch(() => undefined);
    if (root) await root.closeAsync().catch(() => undefined);
    fs.rmSync(rootPath, { recursive: true, force: true });
  }
});
