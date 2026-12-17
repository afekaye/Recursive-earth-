import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { NativeReceiptDirectoryCapability } from '../server/receiptArchive/nativeCapability.ts';
import {
  NativeBackupCommitUncertainError,
  publishNativeBackupFile,
  quarantineNativeBackupFile,
  readNativeBackupFile,
} from '../server/receiptArchive/nativeBackupOperations.ts';
import {
  loadNativeReceiptDescriptorAddon,
  openNativeReceiptRoot,
} from '../server/receiptArchive/nativeAddonLoader.ts';

function openFixture() {
  assert.ok(process.env.RE_NATIVE_DIRFD_ADDON, 'CI must set RE_NATIVE_DIRFD_ADDON to the built production artifact');
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-backup-'));
  fs.chmodSync(rootPath, 0o700);
  const addon = loadNativeReceiptDescriptorAddon();
  const root = addon.openTrusted(rootPath);
  root.assertPrivate();
  root.mkdir('source', 0o700);
  root.mkdir('quarantine', 0o700);
  return {
    rootPath,
    root,
    source: root.openChild('source'),
    quarantine: root.openChild('quarantine'),
    close() {
      this.source.close();
      this.quarantine.close();
      this.root.close();
      fs.rmSync(rootPath, { recursive: true, force: true });
    },
  };
}

test('native backup publication writes, syncs, publishes and reads the exact pinned bytes', () => {
  const f = openFixture();
  try {
    const payload = Buffer.from('recursive-earth-backup-payload');
    publishNativeBackupFile(f.source, 'backup.json.gz', payload);
    assert.deepEqual(readNativeBackupFile(f.source, 'backup.json.gz', 1024), payload);
    assert.equal(f.source.list().includes('backup.json.gz'), true);
    assert.equal(f.source.list().some(name => name.startsWith('.re-backup-stage-')), false);
  } finally {
    f.close();
  }
});

test('native quarantine moves the pinned inode between retained directories and preserves exact bytes', () => {
  const f = openFixture();
  try {
    const payload = Buffer.from('corrupt-state-exact-bytes');
    publishNativeBackupFile(f.source, 'state-corrupt.json', payload);
    quarantineNativeBackupFile(f.source, 'state-corrupt.json', f.quarantine, 'state-corrupt-1.json');
    assert.equal(f.source.list().includes('state-corrupt.json'), false);
    assert.deepEqual(readNativeBackupFile(f.quarantine, 'state-corrupt-1.json', 1024), payload);
  } finally {
    f.close();
  }
});

test('native quarantine rejects source directory-entry replacement after inode pinning', () => {
  const f = openFixture();
  try {
    publishNativeBackupFile(f.source, 'state-corrupt.json', Buffer.from('original'));
    const replacement = new Proxy(f.source, {
      get(target, property) {
        if (property === 'openRead') {
          return (name: string) => {
            const pinned = target.openRead(name);
            target.unlink(name);
            publishNativeBackupFile(target, name, Buffer.from('attacker replacement'));
            return pinned;
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    assert.throws(
      () => quarantineNativeBackupFile(replacement as NativeReceiptDirectoryCapability,
        'state-corrupt.json', f.quarantine, 'state-corrupt-2.json'),
      (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ESTALE',
    );
    assert.deepEqual(readNativeBackupFile(f.source, 'state-corrupt.json', 1024), Buffer.from('attacker replacement'));
    assert.equal(f.quarantine.list().includes('state-corrupt-2.json'), false);
  } finally {
    f.close();
  }
});

test('native quarantine reports uncertain commit after post-rename directory-sync failure', () => {
  const f = openFixture();
  try {
    const payload = Buffer.from('preserve-even-when-durability-is-uncertain');
    publishNativeBackupFile(f.source, 'state-corrupt.json', payload);
    let injected = false;
    const failingSource = new Proxy(f.source, {
      get(target, property) {
        if (property === 'sync') {
          return () => {
            injected = true;
            const error = new Error('injected source directory fsync failure') as NodeJS.ErrnoException;
            error.code = 'EIO';
            throw error;
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    assert.throws(
      () => quarantineNativeBackupFile(failingSource as NativeReceiptDirectoryCapability,
        'state-corrupt.json', f.quarantine, 'state-corrupt-3.json'),
      NativeBackupCommitUncertainError,
    );
    assert.equal(injected, true);
    assert.equal(f.source.list().includes('state-corrupt.json'), false);
    assert.deepEqual(readNativeBackupFile(f.quarantine, 'state-corrupt-3.json', 1024), payload);
  } finally {
    f.close();
  }
});

test('native backup publication survives descriptor close and process-style reopen', () => {
  const f = openFixture();
  const payload = Buffer.from('restart-recovery-payload');
  try {
    publishNativeBackupFile(f.source, 'restart.json.gz', payload);
    f.source.close();
    f.quarantine.close();
    f.root.close();

    const addon = loadNativeReceiptDescriptorAddon();
    const reopened = openNativeReceiptRoot(addon, f.rootPath);
    return reopened.then(root => {
      try {
        const source = root.openChild('source');
        try {
          assert.deepEqual(readNativeBackupFile(source, 'restart.json.gz', 1024), payload);
        } finally {
          source.close();
        }
      } finally {
        root.close();
      }
    });
  } finally {
    fs.rmSync(f.rootPath, { recursive: true, force: true });
  }
});
