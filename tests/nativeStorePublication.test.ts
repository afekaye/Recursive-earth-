import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  NativeReceiptDirectoryCapability,
  NativeReceiptFileCapability,
} from '../server/receiptArchive/nativeCapability.ts';
import {
  NativeStorePublicationError,
  publishNativeStoreSnapshot,
} from '../server/receiptArchive/nativeStorePublication.ts';

function fixture(options: { failSync?: boolean; failReadBack?: boolean; corruptReadBack?: boolean } = {}) {
  const events: string[] = [];
  const files = new Map<string, Buffer>();
  let stagedName = '';
  let open = false;
  let pinnedOpen = false;
  let pinnedFile: NativeReceiptFileCapability | null = null;
  const file: NativeReceiptFileCapability = {
    assertIdentity: () => events.push('file.assertIdentity'),
    read: () => Buffer.alloc(0),
    assertUnchanged: () => events.push('file.assertUnchanged'),
    write: (chunk) => {
      events.push('file.write');
      files.set(stagedName, Buffer.concat([files.get(stagedName) ?? Buffer.alloc(0), chunk]));
      return chunk.length;
    },
    sync: () => events.push('file.sync'),
    close: () => { events.push('file.close'); open = false; },
    readAsync: async () => Buffer.alloc(0),
    writeAsync: async (chunk) => chunk.length,
    syncAsync: async () => undefined,
    closeAsync: async () => undefined,
  };
  let directory!: NativeReceiptDirectoryCapability;
  let targetDirectory!: NativeReceiptDirectoryCapability;
  directory = {
    assertPrivate: () => undefined,
    lockExclusive: () => undefined,
    assertLocked: () => undefined,
    unlock: () => undefined,
    assertIdentity: () => undefined,
    assertChildIdentity: () => undefined,
    assertChildArchiveIdentity: () => undefined,
    assertArchiveEntryIdentity: () => undefined,
    listEntries: () => [],
    openChild: () => directory,
    openChildArchive: () => directory,
    openReadArchive: () => file,
    mkdir: () => undefined,
    openRead: (name: string) => {
      const data = files.get(name);
      if (!data) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      pinnedFile = {
        ...file,
        read: () => data,
        assertUnchanged: () => events.push('pinned.assertUnchanged'),
        close: () => { events.push('pinned.close'); pinnedOpen = false; },
      };
      pinnedOpen = true;
      return pinnedFile;
    },
    openLock: () => file,
    assertEntryIdentity: (name: string, pinned: NativeReceiptFileCapability) => {
      events.push('directory.assertEntryIdentity');
      assert.equal(name, 'state.json');
      assert.equal(pinned, pinnedFile);
    },
    createExclusive: (name: string) => {
      events.push('directory.createExclusive');
      stagedName = name;
      open = true;
      files.set(name, Buffer.alloc(0));
      return file;
    },
    publish: () => { throw new Error('mutable-name publish must not be used'); },
    publishFileBetween: (source: string, pinned: NativeReceiptFileCapability, targetDir: NativeReceiptDirectoryCapability, target: string) => {
      events.push('directory.publishFileBetween');
      assert.equal(open, false, 'write descriptor is closed before pinning completed bytes');
      assert.equal(pinnedOpen, true, 'read-pinned descriptor must remain open during publication');
      assert.equal(source, stagedName);
      assert.equal(target, 'state.json');
      assert.equal(targetDir, targetDirectory);
      assert.equal(pinned, pinnedFile);
      const payload = files.get(source)!;
      files.delete(source);
      files.set(target, payload);
    },
    unlink: (name: string) => { events.push('directory.unlink'); files.delete(name); },
    rmdir: () => undefined,
    list: () => [...files.keys()],
    sync: () => {
      events.push('directory.sync');
      if (options.failSync) throw new Error('injected directory sync failure');
    },
    close: () => undefined,
    openChildAsync: async () => directory,
    mkdirAsync: async () => undefined,
    openReadAsync: async () => file,
    createExclusiveAsync: async () => file,
    publishAsync: async () => undefined,
    unlinkAsync: async () => undefined,
    rmdirAsync: async () => undefined,
    listAsync: async () => [],
    syncAsync: async () => undefined,
    closeAsync: async () => undefined,
  } as unknown as NativeReceiptDirectoryCapability;
  targetDirectory = { ...directory } as NativeReceiptDirectoryCapability;

  return {
    directory,
    targetDirectory,
    events,
    files,
    readBack(name: string) {
      events.push('readBack');
      if (options.failReadBack) throw new Error('injected read-back failure');
      const bytes = files.get(name);
      if (!bytes) return { existed: false };
      return { existed: true, bytes: options.corruptReadBack ? Buffer.from('corrupt') : Buffer.from(bytes) };
    },
  };
}

test('native store publication keeps the pinned descriptor open through rename and verifies exact bytes', () => {
  const f = fixture();
  const payload = Buffer.from('recursive-earth-store-snapshot');
  publishNativeStoreSnapshot(f.directory, f.targetDirectory, 'state.json', payload, f.readBack);
  assert.deepEqual(f.files.get('state.json'), payload);
  assert.equal(f.events.includes('directory.unlink'), false);
  assert.ok(f.events.indexOf('file.close') < f.events.indexOf('pinned.assertUnchanged'));
  assert.ok(f.events.indexOf('pinned.assertUnchanged') < f.events.indexOf('directory.publishFileBetween'));
  assert.ok(f.events.indexOf('directory.publishFileBetween') < f.events.indexOf('pinned.close'));
  assert.ok(f.events.indexOf('directory.sync') < f.events.indexOf('readBack'));
});

test('native store publication preserves stage evidence when directory sync fails', () => {
  const f = fixture({ failSync: true });
  assert.throws(() => publishNativeStoreSnapshot(f.directory, f.targetDirectory, 'state.json', Buffer.from('payload'), f.readBack), /injected directory sync failure/);
  assert.equal(f.files.has('state.json'), true, 'rename may have happened before the durability error');
  assert.equal(f.events.includes('directory.unlink'), false);
  assert.equal(f.events[f.events.length - 1], 'pinned.close');
});

test('native store publication rejects a mismatched read-back digest', () => {
  const f = fixture({ corruptReadBack: true });
  assert.throws(
    () => publishNativeStoreSnapshot(f.directory, f.targetDirectory, 'state.json', Buffer.from('expected'), f.readBack),
    (error: unknown) => error instanceof NativeStorePublicationError && /digest verification/.test(error.message),
  );
  assert.equal(f.files.has('state.json'), true, 'published evidence is not deleted after verification failure');
});

test('native store publication does not delete stage evidence after read-back failure', () => {
  const f = fixture({ failReadBack: true });
  assert.throws(() => publishNativeStoreSnapshot(f.directory, f.targetDirectory, 'state.json', Buffer.from('payload'), f.readBack), /injected read-back failure/);
  assert.equal(f.files.has('state.json'), true);
  assert.equal(f.events.includes('directory.unlink'), false);
});

test('native store publication enforces the bounded snapshot size before creating a stage', () => {
  const f = fixture();
  assert.throws(
    () => publishNativeStoreSnapshot(f.directory, f.targetDirectory, 'state.json', ({ length: 128 * 1024 * 1024 + 1 } as unknown as Buffer), f.readBack),
    NativeStorePublicationError,
  );
  assert.equal(f.events.includes('directory.createExclusive'), false);
});
