import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { NativeReceiptDirectoryCapability } from '../server/receiptArchive/nativeCapability.ts';
import {
  loadNativeReceiptDescriptorAddon,
  openNativeReceiptRoot,
  openNativeReceiptStoreDirectory,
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


test('native store restores exact primary and .last-good bytes after primary or shadow directory-fsync failure', async (t) => {
  assert.ok(process.env.RE_NATIVE_DIRFD_ADDON, 'CI must set RE_NATIVE_DIRFD_ADDON to the built production artifact');
  for (const failAt of [1, 2]) {
    await t.test(failAt === 1 ? 'primary publication barrier' : '.last-good publication barrier', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-rollback-'));
      fs.chmodSync(root, 0o700);
      const previousNodeEnv = process.env.NODE_ENV;
      const previousDataFile = process.env.RECURSIVE_EARTH_DATA_FILE;
      const previousBackupRoot = process.env.RECURSIVE_EARTH_BACKUP_ROOT;
      process.env.NODE_ENV = 'production';
      process.env.RECURSIVE_EARTH_DATA_FILE = path.join(root, 'singleton-state.json');
      process.env.RECURSIVE_EARTH_BACKUP_ROOT = path.join(root, 'singleton-backups');
      try {
        const { RecursiveEarthStore } = await import('../server/store.ts');
        const store = new RecursiveEarthStore({
          dataFile: path.join(root, 'state.json'),
          backupRoot: path.join(root, 'backups'),
        });
        const internals = store as unknown as {
          state: { owner_email: string };
          nativeStoreDirectory: NativeReceiptDirectoryCapability;
          persistToDisk: (state: unknown) => boolean;
          lastPersistError: string | null;
          persistenceBlockedOnCorruption: boolean;
        };
        const primaryPath = path.join(root, 'state.json');
        const lastGoodPath = path.join(root, 'state.json.last-good');
        const beforePrimary = fs.readFileSync(primaryPath);
        const beforeLastGood = fs.readFileSync(lastGoodPath);
        const realDirectory = internals.nativeStoreDirectory;
        let syncCalls = 0;
        let injected = false;
        const wrappedDirectory = new Proxy(realDirectory, {
          get(target, property) {
            if (property === 'sync') {
              return () => {
                syncCalls += 1;
                if (!injected && syncCalls === failAt) {
                  injected = true;
                  const error = new Error(`injected directory fsync failure at barrier ${failAt}`);
                  (error as NodeJS.ErrnoException).code = 'EIO';
                  throw error;
                }
                return target.sync();
              };
            }
            const value = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        Object.defineProperty(store, 'nativeStoreDirectory', { value: wrappedDirectory });
        const proposed = structuredClone(internals.state);
        proposed.owner_email = `rollback-barrier-${failAt}@example.invalid`;

        assert.equal(internals.persistToDisk(proposed), false);
        assert.equal(injected, true, 'the intended native transaction barrier must be reached');
        assert.deepEqual(fs.readFileSync(primaryPath), beforePrimary,
          'primary bytes must be restored exactly');
        assert.deepEqual(fs.readFileSync(lastGoodPath), beforeLastGood,
          '.last-good bytes must be restored exactly');
        assert.equal(internals.persistenceBlockedOnCorruption, false,
          'successful rollback must not unnecessarily block future persistence');
        assert.match(internals.lastPersistError || '', /original persistence files were restored/);
      } finally {
        if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previousNodeEnv;
        if (previousDataFile === undefined) delete process.env.RECURSIVE_EARTH_DATA_FILE;
        else process.env.RECURSIVE_EARTH_DATA_FILE = previousDataFile;
        if (previousBackupRoot === undefined) delete process.env.RECURSIVE_EARTH_BACKUP_ROOT;
        else process.env.RECURSIVE_EARTH_BACKUP_ROOT = previousBackupRoot;
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

test('native store blocks subsequent commits when rollback durability is uncertain', async () => {
  assert.ok(process.env.RE_NATIVE_DIRFD_ADDON, 'CI must set RE_NATIVE_DIRFD_ADDON to the built production artifact');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-rollback-uncertain-'));
  fs.chmodSync(root, 0o700);
  const previousNodeEnv = process.env.NODE_ENV;
  const previousDataFile = process.env.RECURSIVE_EARTH_DATA_FILE;
  const previousBackupRoot = process.env.RECURSIVE_EARTH_BACKUP_ROOT;
  process.env.NODE_ENV = 'production';
  process.env.RECURSIVE_EARTH_DATA_FILE = path.join(root, 'singleton-state.json');
  process.env.RECURSIVE_EARTH_BACKUP_ROOT = path.join(root, 'singleton-backups');
  try {
    const { RecursiveEarthStore } = await import('../server/store.ts');
    const store = new RecursiveEarthStore({
      dataFile: path.join(root, 'state.json'),
      backupRoot: path.join(root, 'backups'),
    });
    const internals = store as unknown as {
      state: { owner_email: string };
      nativeStoreDirectory: NativeReceiptDirectoryCapability;
      persistToDisk: (state: unknown) => boolean;
      lastPersistError: string | null;
      persistenceBlockedOnCorruption: boolean;
    };
    const beforePrimary = fs.readFileSync(path.join(root, 'state.json'));
    const beforeLastGood = fs.readFileSync(path.join(root, 'state.json.last-good'));
    const realDirectory = internals.nativeStoreDirectory;
    let syncCalls = 0;
    const wrappedDirectory = new Proxy(realDirectory, {
      get(target, property) {
        if (property === 'sync') {
          return () => {
            syncCalls += 1;
            if (syncCalls === 1 || syncCalls === 2) {
              const error = new Error(`injected uncertain rollback barrier ${syncCalls}`);
              (error as NodeJS.ErrnoException).code = 'EIO';
              throw error;
            }
            return target.sync();
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    Object.defineProperty(store, 'nativeStoreDirectory', { value: wrappedDirectory });
    const proposed = structuredClone(internals.state);
    proposed.owner_email = 'rollback-uncertain@example.invalid';

    assert.equal(internals.persistToDisk(proposed), false);
    assert.equal(internals.persistenceBlockedOnCorruption, true);
    assert.match(internals.lastPersistError || '', /rollback failed/);
    assert.equal(internals.persistToDisk(proposed), false,
      'subsequent persistence must fail closed after uncertain rollback');
    assert.deepEqual(fs.readFileSync(path.join(root, 'state.json')), beforePrimary,
      'the replacement primary bytes should have been restored even though fsync failed');
    assert.deepEqual(fs.readFileSync(path.join(root, 'state.json.last-good')), beforeLastGood);
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousDataFile === undefined) delete process.env.RECURSIVE_EARTH_DATA_FILE;
    else process.env.RECURSIVE_EARTH_DATA_FILE = previousDataFile;
    if (previousBackupRoot === undefined) delete process.env.RECURSIVE_EARTH_BACKUP_ROOT;
    else process.env.RECURSIVE_EARTH_BACKUP_ROOT = previousBackupRoot;
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('production native root opener rejects pre-existing symlinked ancestors', () => {
  assert.ok(process.env.RE_NATIVE_DIRFD_ADDON, 'CI must set RE_NATIVE_DIRFD_ADDON to the built production artifact');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-ancestor-'));
  const realParent = path.join(root, 'real-parent');
  const aliasParent = path.join(root, 'alias-parent');
  const privateStore = path.join(realParent, 'store');
  fs.mkdirSync(privateStore, { recursive: true, mode: 0o700 });
  fs.chmodSync(realParent, 0o700);
  fs.chmodSync(privateStore, 0o700);
  fs.symlinkSync(realParent, aliasParent, 'dir');
  try {
    const addon = loadNativeReceiptDescriptorAddon();
    assert.throws(
      () => openNativeReceiptStoreDirectory(addon, path.join(aliasParent, 'store')),
      /Native descriptor|open trusted|too many levels|symbolic link|ELOOP/i,
      'native openat2 traversal must reject a symlink at an ancestor component',
    );
    const trusted = openNativeReceiptStoreDirectory(addon, privateStore);
    trusted.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('production startup quarantines corrupt primary state through retained descriptors and blocks writes without recovery', async () => {
  assert.ok(process.env.RE_NATIVE_DIRFD_ADDON, 'CI must set RE_NATIVE_DIRFD_ADDON to the built production artifact');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-corrupt-startup-'));
  fs.chmodSync(root, 0o700);
  const previousNodeEnv = process.env.NODE_ENV;
  const previousDataFile = process.env.RECURSIVE_EARTH_DATA_FILE;
  const previousBackupRoot = process.env.RECURSIVE_EARTH_BACKUP_ROOT;
  const primaryPath = path.join(root, 'state.json');
  const corruptBytes = Buffer.from('{"owner_email":');
  process.env.NODE_ENV = 'production';
  process.env.RECURSIVE_EARTH_DATA_FILE = path.join(root, 'singleton-state.json');
  process.env.RECURSIVE_EARTH_BACKUP_ROOT = path.join(root, 'singleton-backups');
  try {
    fs.writeFileSync(primaryPath, corruptBytes, { mode: 0o600 });
    const { RecursiveEarthStore } = await import('../server/store.ts');
    const store = new RecursiveEarthStore({ dataFile: primaryPath, backupRoot: path.join(root, 'backups') });
    assert.equal(fs.existsSync(primaryPath), false,
      'the corrupt primary pathname must be removed by descriptor-pinned quarantine');
    const quarantineDir = path.join(root, 'backups', 'quarantine');
    const quarantined = fs.readdirSync(quarantineDir).filter(name => name.startsWith('state-corrupt-') && name.endsWith('.json') && !name.endsWith('.meta.json'));
    assert.equal(quarantined.length, 1, 'exactly one corrupt primary inode must be quarantined');
    assert.deepEqual(fs.readFileSync(path.join(quarantineDir, quarantined[0])), corruptBytes,
      'quarantine must preserve the exact original corrupt bytes');
    assert.equal(fs.existsSync(path.join(quarantineDir, `${quarantined[0]}.meta.json`)), true,
      'quarantine metadata must be durably published through the retained descriptor');
    const internals = store as unknown as { persistenceBlockedOnCorruption: boolean };
    assert.equal(internals.persistenceBlockedOnCorruption, true,
      'without a verified recovery point, writes remain blocked after quarantine');
    const handles = store as unknown as {
      nativeStoreDirectory: { close(): void };
      nativeBackupDirectory: { close(): void };
      nativeQuarantineDirectory: { close(): void };
    };
    handles.nativeQuarantineDirectory.close();
    handles.nativeBackupDirectory.close();
    handles.nativeStoreDirectory.close();
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousDataFile === undefined) delete process.env.RECURSIVE_EARTH_DATA_FILE;
    else process.env.RECURSIVE_EARTH_DATA_FILE = previousDataFile;
    if (previousBackupRoot === undefined) delete process.env.RECURSIVE_EARTH_BACKUP_ROOT;
    else process.env.RECURSIVE_EARTH_BACKUP_ROOT = previousBackupRoot;
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('native startup reader rejects directory-entry replacement before accepting the pinned snapshot', async () => {
  assert.ok(process.env.RE_NATIVE_DIRFD_ADDON, 'CI must set RE_NATIVE_DIRFD_ADDON to the built production artifact');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-read-race-'));
  fs.chmodSync(root, 0o700);
  const displacedPath = path.join(root, 'state.displaced.json');
  const primaryPath = path.join(root, 'state.json');
  const previousNodeEnv = process.env.NODE_ENV;
  const previousDataFile = process.env.RECURSIVE_EARTH_DATA_FILE;
  const previousBackupRoot = process.env.RECURSIVE_EARTH_BACKUP_ROOT;
  process.env.NODE_ENV = 'production';
  process.env.RECURSIVE_EARTH_DATA_FILE = path.join(root, 'singleton-state.json');
  process.env.RECURSIVE_EARTH_BACKUP_ROOT = path.join(root, 'singleton-backups');
  let directory: NativeReceiptDirectoryCapability | undefined;
  try {
    const { RecursiveEarthStore } = await import('../server/store.ts');
    const store = new RecursiveEarthStore({
      dataFile: primaryPath,
      backupRoot: path.join(root, 'backups'),
    });
    const internals = store as unknown as {
      nativeStoreDirectory: NativeReceiptDirectoryCapability;
      readNativeStoreFile: (name: string) => { existed: boolean; bytes?: Buffer };
    };
    directory = internals.nativeStoreDirectory;
    const originalBytes = fs.readFileSync(primaryPath);
    const wrappedDirectory = new Proxy(directory, {
      get(target, property) {
        if (property === 'assertEntryIdentity') {
          return (name: string, pinnedFile: Parameters<NativeReceiptDirectoryCapability['assertEntryIdentity']>[1]) => {
            if (name === 'state.json') {
              fs.renameSync(primaryPath, displacedPath);
              fs.writeFileSync(primaryPath, Buffer.from('attacker replacement'), { mode: 0o600 });
            }
            return target.assertEntryIdentity(name, pinnedFile);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    Object.defineProperty(store, 'nativeStoreDirectory', { value: wrappedDirectory });

    assert.throws(
      () => internals.readNativeStoreFile('state.json'),
      (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ESTALE',
      'a changed directory entry must not be accepted as the source of startup state',
    );
    assert.deepEqual(fs.readFileSync(displacedPath), originalBytes,
      'the descriptor continues reading the originally opened inode');
    assert.equal(fs.readFileSync(primaryPath, 'utf-8'), 'attacker replacement',
      'the replacement path remains distinct from the pinned original');
  } finally {
    if (directory) directory.close();
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousDataFile === undefined) delete process.env.RECURSIVE_EARTH_DATA_FILE;
    else process.env.RECURSIVE_EARTH_DATA_FILE = previousDataFile;
    if (previousBackupRoot === undefined) delete process.env.RECURSIVE_EARTH_BACKUP_ROOT;
    else process.env.RECURSIVE_EARTH_BACKUP_ROOT = previousBackupRoot;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
