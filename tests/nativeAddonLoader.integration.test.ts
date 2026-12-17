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


test('production store transaction remains pinned to its retained directory descriptor', async () => {
  assert.ok(process.env.RE_NATIVE_DIRFD_ADDON, 'CI must set RE_NATIVE_DIRFD_ADDON to the built production artifact');
  const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-store-'));
  fs.chmodSync(appRoot, 0o700);
  const displacedRoot = `${appRoot}-displaced`;
  const attackerRoot = `${appRoot}-attacker`;
  fs.mkdirSync(attackerRoot, { mode: 0o700 });

  const previousNodeEnv = process.env.NODE_ENV;
  const previousDataFile = process.env.RECURSIVE_EARTH_DATA_FILE;
  const previousBackupRoot = process.env.RECURSIVE_EARTH_BACKUP_ROOT;
  process.env.NODE_ENV = 'production';
  process.env.RECURSIVE_EARTH_DATA_FILE = path.join(appRoot, 'singleton-state.json');
  process.env.RECURSIVE_EARTH_BACKUP_ROOT = path.join(appRoot, 'singleton-backups');
  try {
    const { RecursiveEarthStore } = await import('../server/store.ts');
    const store = new RecursiveEarthStore({
      dataFile: path.join(appRoot, 'state.json'),
      backupRoot: path.join(appRoot, 'backups'),
    });
    const internals = store as unknown as {
      state: { owner_email: string };
      persistToDisk: (targetState: unknown) => boolean;
    };
    const originalState = structuredClone(internals.state);
    const proposed = structuredClone(internals.state);
    proposed.owner_email = 'descriptor-pinned-commit@example.invalid';

    const originalPrimary = fs.readFileSync(path.join(appRoot, 'state.json'));
    const originalLastGood = fs.readFileSync(path.join(appRoot, 'state.json.last-good'));
    assert.ok(originalPrimary.length > 0);
    assert.ok(originalLastGood.length > 0);

    // Replace the pathname after the store has retained its root descriptor.
    fs.renameSync(appRoot, displacedRoot);
    fs.symlinkSync(attackerRoot, appRoot);

    assert.equal(internals.persistToDisk(proposed), true);
    assert.equal(internals.state.owner_email, originalState.owner_email,
      'a proposed transaction must not mutate canonical in-memory state');
    const committedPrimary = fs.readFileSync(path.join(displacedRoot, 'state.json'));
    const committedLastGood = fs.readFileSync(path.join(displacedRoot, 'state.json.last-good'));
    assert.equal(JSON.parse(committedPrimary.toString()).owner_email, proposed.owner_email);
    assert.deepEqual(committedLastGood, committedPrimary,
      'primary and .last-good are committed through the same retained directory descriptor');
    assert.equal(fs.existsSync(path.join(attackerRoot, 'state.json')), false,
      'replacement pathname must not redirect the retained transaction');
    assert.deepEqual(fs.readFileSync(path.join(displacedRoot, 'state.json')), committedPrimary);
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousDataFile === undefined) delete process.env.RECURSIVE_EARTH_DATA_FILE;
    else process.env.RECURSIVE_EARTH_DATA_FILE = previousDataFile;
    if (previousBackupRoot === undefined) delete process.env.RECURSIVE_EARTH_BACKUP_ROOT;
    else process.env.RECURSIVE_EARTH_BACKUP_ROOT = previousBackupRoot;
    try { fs.rmSync(appRoot, { recursive: true, force: true }); } catch {}
    fs.rmSync(displacedRoot, { recursive: true, force: true });
    fs.rmSync(attackerRoot, { recursive: true, force: true });
  }
});
