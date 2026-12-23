import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { NativeReceiptDirectoryCapability } from '../server/receiptArchive/nativeCapability.ts';
import { NativeJournaledDeletion } from '../server/receiptArchive/nativeJournaledDeletion.ts';
import {
  loadNativeReceiptDescriptorAddon,
  openNativeReceiptRoot,
  openNativeReceiptStoreDirectory,
} from '../server/receiptArchive/nativeAddonLoader.ts';


test('fresh OS process recovers a durable journaled tombstone using the production Node-API addon', () => {
  assert.ok(process.env.RE_NATIVE_DIRFD_ADDON, 'CI must set RE_NATIVE_DIRFD_ADDON to the built production artifact');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-journaled-delete-'));
  fs.chmodSync(root, 0o700);
  const target = 'recovery-target.bin';
  fs.writeFileSync(path.join(root, target), Buffer.from('exact durable deletion target'), { mode: 0o600 });
  const childProgram = `
    import { loadNativeReceiptDescriptorAddon, openNativeReceiptStoreDirectory } from './server/receiptArchive/nativeAddonLoader.ts';
    import { NativeJournaledDeletion } from './server/receiptArchive/nativeJournaledDeletion.ts';
    const addon = loadNativeReceiptDescriptorAddon();
    const directory = openNativeReceiptStoreDirectory(addon, process.env.RE_TEST_ROOT);
    const deletion = new NativeJournaledDeletion(directory, (phase) => {
      if (process.env.RE_TEST_CRASH_AT && phase === process.env.RE_TEST_CRASH_AT) process.exit(73);
    });
    if (process.env.RE_TEST_MODE === 'remove') deletion.remove(process.env.RE_TEST_TARGET);
    else deletion.recover();
    directory.close();
  `;
  try {
    const crash = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childProgram], {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...process.env,
        RE_TEST_ROOT: root,
        RE_TEST_TARGET: target,
        RE_TEST_MODE: 'remove',
        RE_TEST_CRASH_AT: 'after_tombstone_moved',
      },
    });
    assert.equal(crash.status, 73, `first process must terminate at the injected crash point: ${crash.stderr}`);
    assert.equal(fs.existsSync(path.join(root, target)), false);
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-tombstone-')), true,
      'the first process leaves its caller-bound tombstone for recovery');
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-delete-intent-')), true,
      'the durable intent remains after the process exits');

    const recovery = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childProgram], {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...process.env,
        RE_TEST_ROOT: root,
        RE_TEST_MODE: 'recover',
      },
    });
    assert.equal(recovery.status, 0, `fresh process must recover the journal: ${recovery.stderr}`);
    const remaining = fs.readdirSync(root);
    assert.equal(remaining.some(name => name.startsWith('.re-tombstone-')), false);
    assert.equal(remaining.some(name => name.startsWith('.re-delete-intent-')), false);
    assert.equal(remaining.some(name => name.startsWith('.re-delete-receipt-')), true,
      'the durable completion receipt survives journal cleanup');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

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


test('fresh OS process recovers an empty directory tombstone without deleting non-empty directory contents', () => {
  assert.ok(process.env.RE_NATIVE_DIRFD_ADDON, 'CI must set RE_NATIVE_DIRFD_ADDON to the built production artifact');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-directory-delete-'));
  fs.chmodSync(root, 0o700);
  fs.mkdirSync(path.join(root, 'empty-target'), { mode: 0o700 });
  fs.mkdirSync(path.join(root, 'nonempty-target'), { mode: 0o700 });
  fs.writeFileSync(path.join(root, 'nonempty-target', 'keep.txt'), 'must survive non-empty directory removal');
  const childProgram = `
    import { loadNativeReceiptDescriptorAddon, openNativeReceiptStoreDirectory } from './server/receiptArchive/nativeAddonLoader.ts';
    import { NativeJournaledDeletion } from './server/receiptArchive/nativeJournaledDeletion.ts';
    const addon = loadNativeReceiptDescriptorAddon();
    const directory = openNativeReceiptStoreDirectory(addon, process.env.RE_TEST_ROOT);
    const deletion = new NativeJournaledDeletion(directory, (phase) => {
      if (process.env.RE_TEST_CRASH_AT && phase === process.env.RE_TEST_CRASH_AT) process.exit(73);
    });
    try {
      if (process.env.RE_TEST_MODE === 'remove-empty') deletion.removeDirectory('empty-target');
      else if (process.env.RE_TEST_MODE === 'remove-nonempty') deletion.removeDirectory('nonempty-target');
      else deletion.recover();
      directory.close();
    } catch (error) {
      process.stderr.write(String(error?.message ?? error));
      process.exit(74);
    }
  `;
  const run = (mode: string, crashAt?: string) => spawnSync(
    process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childProgram],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, RE_TEST_ROOT: root, RE_TEST_MODE: mode, ...(crashAt ? { RE_TEST_CRASH_AT: crashAt } : {}) },
    },
  );
  try {
    const crash = run('remove-empty', 'after_tombstone_moved');
    assert.equal(crash.status, 73, `directory process must terminate after durable tombstone move: ${crash.stderr}`);
    assert.equal(fs.existsSync(path.join(root, 'empty-target')), false);
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-tombstone-')), true);
    const recovered = run('recover');
    assert.equal(recovered.status, 0, `fresh process must recover empty directory tombstone: ${recovered.stderr}`);
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-tombstone-')), false);
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-delete-intent-')), false);

    const nonempty = run('remove-nonempty');
    assert.equal(nonempty.status, 74, 'non-empty directory removal must report unresolved rather than recursively delete');
    const tombstone = fs.readdirSync(root).find(name => name.startsWith('.re-tombstone-'));
    assert.ok(tombstone, 'non-empty directory remains under its caller-bound tombstone');
    assert.equal(
      fs.readFileSync(path.join(root, tombstone, 'keep.txt'), 'utf8'),
      'must survive non-empty directory removal',
    );
    const retry = run('recover');
    assert.equal(retry.status, 74, 'recovery must continue to preserve a non-empty tombstone');
    assert.equal(
      fs.readFileSync(path.join(root, tombstone, 'keep.txt'), 'utf8'),
      'must survive non-empty directory recovery',
    );
    fs.unlinkSync(path.join(root, tombstone, 'keep.txt'));
    const completed = run('recover');
    assert.equal(completed.status, 0, `empty directory tombstone should complete after contents are independently removed: ${completed.stderr}`);
    assert.equal(fs.existsSync(path.join(root, tombstone)), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('native C failpoint after directory rename and before parent fsync is recovered by a fresh production process', () => {
  assert.ok(process.env.RE_NATIVE_DIRFD_ADDON, 'CI must set RE_NATIVE_DIRFD_ADDON to the production addon');
  const testAddon = process.env.RE_NATIVE_DIRFD_TEST_ADDON ?? path.resolve('build/native/native_dirfd_capability_test.node');
  assert.ok(fs.existsSync(testAddon), 'native build must produce the isolated test-only failpoint addon');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-c-failpoint-'));
  fs.chmodSync(root, 0o700);
  fs.mkdirSync(path.join(root, 'target'), { mode: 0o700 });
  const childProgram = `
    import { loadNativeReceiptDescriptorAddon, openNativeReceiptStoreDirectory } from './server/receiptArchive/nativeAddonLoader.ts';
    import { NativeJournaledDeletion } from './server/receiptArchive/nativeJournaledDeletion.ts';
    const addon = loadNativeReceiptDescriptorAddon();
    const directory = openNativeReceiptStoreDirectory(addon, process.env.RE_TEST_ROOT);
    const deletion = new NativeJournaledDeletion(directory);
    if (process.env.RE_TEST_MODE === 'remove') deletion.removeDirectory('target');
    else deletion.recover();
    directory.close();
  `;
  const run = (mode: string, nativeAddon: string, failpoint?: string) => spawnSync(
    process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childProgram],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...process.env,
        RE_TEST_ROOT: root,
        RE_TEST_MODE: mode,
        RE_NATIVE_DIRFD_ADDON: nativeAddon,
        ...(failpoint ? { RE_NATIVE_FAILPOINT: failpoint } : {}),
      },
    },
  );
  try {
    const crashed = run('remove', testAddon, 'directory_tombstone_after_rename_before_parent_fsync');
    assert.equal(crashed.status, 86, `native C failpoint must terminate inside the rename/fsync window: ${crashed.stderr}`);
    assert.equal(fs.existsSync(path.join(root, 'target')), false);
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-tombstone-')), true);
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-delete-intent-')), true);
    const recovered = run('recover', process.env.RE_NATIVE_DIRFD_ADDON);
    assert.equal(recovered.status, 0, `fresh production addon process must reconcile the tombstone: ${recovered.stderr}`);
    const remaining = fs.readdirSync(root);
    assert.equal(remaining.some(name => name.startsWith('.re-tombstone-')), false);
    assert.equal(remaining.some(name => name.startsWith('.re-delete-intent-')), false);
    assert.equal(remaining.some(name => name.startsWith('.re-delete-receipt-')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('native C failpoint after rmdir but before parent fsync retains an uncertain journal', () => {
  assert.ok(process.env.RE_NATIVE_DIRFD_ADDON, 'CI must set RE_NATIVE_DIRFD_ADDON to the production addon');
  const testAddon = process.env.RE_NATIVE_DIRFD_TEST_ADDON ?? path.resolve('build/native/native_dirfd_capability_test.node');
  assert.ok(fs.existsSync(testAddon), 'native build must produce the isolated test-only failpoint addon');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-c-rmdir-failpoint-'));
  fs.chmodSync(root, 0o700);
  fs.mkdirSync(path.join(root, 'target'), { mode: 0o700 });
  const childProgram = `
    import { loadNativeReceiptDescriptorAddon, openNativeReceiptStoreDirectory } from './server/receiptArchive/nativeAddonLoader.ts';
    import { NativeJournaledDeletion } from './server/receiptArchive/nativeJournaledDeletion.ts';
    const addon = loadNativeReceiptDescriptorAddon();
    const directory = openNativeReceiptStoreDirectory(addon, process.env.RE_TEST_ROOT);
    const deletion = new NativeJournaledDeletion(directory);
    if (process.env.RE_TEST_MODE === 'remove') deletion.removeDirectory('target');
    else deletion.recover();
    directory.close();
  `;
  const run = (mode: string, nativeAddon: string, failpoint?: string) => spawnSync(
    process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childProgram],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...process.env,
        RE_TEST_ROOT: root,
        RE_TEST_MODE: mode,
        RE_NATIVE_DIRFD_ADDON: nativeAddon,
        ...(failpoint ? { RE_NATIVE_FAILPOINT: failpoint } : {}),
      },
    },
  );
  try {
    const crashed = run('remove', testAddon, 'directory_tombstone_after_rmdir_before_parent_fsync');
    assert.equal(crashed.status, 86, `native C failpoint must terminate after unlinkat(AT_REMOVEDIR): ${crashed.stderr}`);
    assert.equal(fs.existsSync(path.join(root, 'target')), false);
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-tombstone-')), false);
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-delete-intent-')), true);
    const recovery = run('recover', process.env.RE_NATIVE_DIRFD_ADDON);
    assert.notEqual(recovery.status, 0, 'absence without a durable receipt must remain uncertain after restart');
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-delete-intent-')), true,
      'uncertain recovery must preserve the intent as a reconciliation fence');
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-delete-receipt-')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
