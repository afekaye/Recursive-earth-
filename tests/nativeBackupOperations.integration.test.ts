import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { archiveOverflowAuditEntries, createBackupBundle, listBackupManifests, listQuarantinedFiles, quarantineCorruptFile, readArchivedAuditEntries, readAuditArchiveSummary, readVerifiedBackupState, recoverStateFromBackups, verifyBackupRestorability } from '../server/backupManager.ts';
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

test('native backup publication survives descriptor close and process-style reopen', async () => {
  const f = openFixture();
  const payload = Buffer.from('restart-recovery-payload');
  const rootPath = f.rootPath;
  try {
    publishNativeBackupFile(f.source, 'restart.json.gz', payload);
    f.source.close();
    f.quarantine.close();
    f.root.close();

    const addon = loadNativeReceiptDescriptorAddon();
    const reopened = await openNativeReceiptRoot(addon, rootPath);
    try {
      const source = await reopened.openChildAsync('source');
      try {
        assert.deepEqual(readNativeBackupFile(source, 'restart.json.gz', 1024), payload);
      } finally {
        source.close();
      }
    } finally {
      reopened.close();
    }
  } finally {
    fs.rmSync(rootPath, { recursive: true, force: true });
  }
});


test('existing backup manager creates, verifies, lists and restores through the retained native backup descriptor', async () => {
  const f = openFixture();
  const previousNodeEnv = process.env.NODE_ENV;
  const previousDataFile = process.env.RECURSIVE_EARTH_DATA_FILE;
  const previousBackupRoot = process.env.RECURSIVE_EARTH_BACKUP_ROOT;
  process.env.NODE_ENV = 'production';
  process.env.RECURSIVE_EARTH_DATA_FILE = path.join(f.rootPath, 'singleton-state.json');
  process.env.RECURSIVE_EARTH_BACKUP_ROOT = path.join(f.rootPath, 'legacy-path-backups');
  try {
    const { RecursiveEarthStore } = await import('../server/store.ts');
    const store = new RecursiveEarthStore({
      dataFile: path.join(f.rootPath, 'store-state.json'),
      backupRoot: path.join(f.rootPath, 'legacy-path-backups'),
    });
    const state = (store as unknown as { state: unknown }).state;
    const backupDir = path.join(f.rootPath, 'descriptor-only-backups');
    assert.equal(fs.existsSync(backupDir), false, 'native recovery must not require a pathname directory');
    const manifest = createBackupBundle({
      state,
      trigger: 'manual_owner',
      actorEmail: 'owner@test.invalid',
      backupDir,
      reason: 'native backup manager integration',
      nativeDirectory: f.source,
    });
    assert.equal(verifyBackupRestorability(manifest.id, backupDir, f.source).valid_and_recoverable, true);
    assert.equal(listBackupManifests(backupDir, f.source).some(item => item.id === manifest.id), true);
    const restored = readVerifiedBackupState(
      manifest.id,
      backupDir,
      (value: unknown): value is { owner_email: string } =>
        Boolean(value && typeof value === 'object' && typeof (value as { owner_email?: unknown }).owner_email === 'string'),
      f.source,
    );
    assert.equal(restored?.state.owner_email, (state as { owner_email: string }).owner_email);

    publishNativeBackupFile(f.root, '.last-good', Buffer.from('{invalid json'));
    const recovered = recoverStateFromBackups({
      lastGoodFile: path.join(f.rootPath, '.last-good'),
      backupDir,
      validateState: (value: unknown): value is { owner_email: string } =>
        Boolean(value && typeof value === 'object' && typeof (value as { owner_email?: unknown }).owner_email === 'string'),
      nativeDirectory: f.source,
      nativeStoreDirectory: f.root,
    });
    assert.equal(recovered?.source, 'backup_archive');
    assert.equal(recovered?.backupId, manifest.id);
    const handles = store as unknown as {
      nativeStoreDirectory: NativeReceiptDirectoryCapability | null;
      nativeBackupDirectory: NativeReceiptDirectoryCapability | null;
      nativeQuarantineDirectory: NativeReceiptDirectoryCapability | null;
    };
    assert.ok(handles.nativeBackupDirectory, 'native workflow must exercise the store-retained backup directory');
    type ManualBackupOwner = Parameters<typeof store.createManualBackup>[0];
    const ownerUsers = (state as { users: ManualBackupOwner[] }).users;
    const owner = ownerUsers.find(user => user.role === 'owner');
    assert.ok(owner, 'test store must contain its verified owner record');
    const ownerBackup = store.createManualBackup(owner);
    assert.equal(ownerBackup.ok, true, ownerBackup.error);
    assert.ok(ownerBackup.backup);
    assert.equal(
      verifyBackupRestorability(ownerBackup.backup.id, path.join(f.rootPath, 'legacy-path-backups', 'local'), handles.nativeBackupDirectory).valid_and_recoverable,
      true,
      'Owner-initiated backup must use the retained native backup directory and verify successfully',
    );
    handles.nativeQuarantineDirectory?.close();
    handles.nativeBackupDirectory?.close();
    handles.nativeStoreDirectory?.close();
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousDataFile === undefined) delete process.env.RECURSIVE_EARTH_DATA_FILE;
    else process.env.RECURSIVE_EARTH_DATA_FILE = previousDataFile;
    if (previousBackupRoot === undefined) delete process.env.RECURSIVE_EARTH_BACKUP_ROOT;
    else process.env.RECURSIVE_EARTH_BACKUP_ROOT = previousBackupRoot;
    f.close();
  }
});

test('existing backup manager quarantines the exact native source inode and publishes readable metadata', () => {
  const f = openFixture();
  try {
    const original = Buffer.from('corrupt-primary-state-bytes');
    publishNativeBackupFile(f.source, 'state.json', original);
    const info = quarantineCorruptFile(
      path.join(f.rootPath, 'source', 'state.json'),
      path.join(f.rootPath, 'quarantine'),
      'native startup corruption test',
      { sourceDirectory: f.source, quarantineDirectory: f.quarantine },
    );
    assert.ok(info);
    assert.deepEqual(readNativeBackupFile(f.quarantine, info.filename, 1024), original);
    const listed = listQuarantinedFiles(path.join(f.rootPath, 'quarantine'), f.quarantine);
    assert.equal(listed.some(item => item.filename === info.filename && item.sha256 === info.sha256), true);
    assert.equal(f.source.list().includes('state.json'), false);
  } finally {
    f.close();
  }
});


test('native backup publication reports uncertain durability after rename and preserves the published bytes', () => {
  const f = openFixture();
  try {
    const payload = Buffer.from('published-but-directory-sync-uncertain');
    let injected = false;
    const failingDirectory = new Proxy(f.source, {
      get(target, property) {
        if (property === 'sync') {
          return () => {
            injected = true;
            const error = new Error('injected backup directory fsync failure') as NodeJS.ErrnoException;
            error.code = 'EIO';
            throw error;
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    assert.throws(
      () => publishNativeBackupFile(failingDirectory, 'uncertain.json.gz', payload, 0o600, true),
      NativeBackupCommitUncertainError,
    );
    assert.equal(injected, true);
    assert.deepEqual(readNativeBackupFile(f.source, 'uncertain.json.gz', 1024), payload,
      'the post-rename failure must not erase or overwrite the published recovery artifact');
  } finally {
    f.close();
  }
});

test('native backup publication preserves its staging artifact when the staged file fsync fails', () => {
  const f = openFixture();
  try {
    const failingDirectory = new Proxy(f.source, {
      get(target, property) {
        if (property === 'createExclusive') {
          return (name: string, mode?: number) => {
            const file = target.createExclusive(name, mode);
            return new Proxy(file, {
              get(fileTarget, fileProperty) {
                if (fileProperty === 'sync') {
                  return () => {
                    const error = new Error('injected staged file fsync failure') as NodeJS.ErrnoException;
                    error.code = 'EIO';
                    throw error;
                  };
                }
                const value = Reflect.get(fileTarget, fileProperty, fileTarget);
                return typeof value === 'function' ? value.bind(fileTarget) : value;
              },
            });
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    assert.throws(
      () => publishNativeBackupFile(failingDirectory, 'never-published.json.gz', Buffer.from('not durable')),
      /injected staged file fsync failure/,
    );
    assert.equal(f.source.list().includes('never-published.json.gz'), false);
    const retainedStages = f.source.list().filter(name => name.startsWith('.re-backup-stage-'));
    assert.equal(retainedStages.length, 1,
      'failed pre-publication staging remains available for safe restart reconciliation');
    assert.deepEqual(
      readNativeBackupFile(f.source, retainedStages[0], 1024),
      Buffer.from('not durable'),
      'the uncertain staging artifact must be preserved rather than unlinked by mutable name',
    );
  } finally {
    f.close();
  }
});


test('native backup reads continue across the Node-API 16 MiB per-read ceiling without truncation', () => {
  const f = openFixture();
  try {
    const payload = Buffer.alloc(16 * 1024 * 1024 + 257, 0x5a);
    publishNativeBackupFile(f.source, 'large-backup.bin', payload);
    const actual = readNativeBackupFile(f.source, 'large-backup.bin', payload.length);
    assert.equal(actual.length, payload.length);
    assert.deepEqual(actual, payload);
    assert.throws(
      () => readNativeBackupFile(f.source, 'large-backup.bin', payload.length - 1),
      /native_backup_read_exceeds_configured_limit/,
    );
  } finally {
    f.close();
  }
});


test('name-based unlink can delete a same-UID replacement after a separate identity check (negative capability proof)', () => {
  const f = openFixture();
  let pinned: ReturnType<typeof f.source.openRead> | undefined;
  try {
    publishNativeBackupFile(f.source, 'retention-candidate.bin', Buffer.from('original recovery point'));
    pinned = f.source.openRead('retention-candidate.bin');
    f.source.assertEntryIdentity('retention-candidate.bin', pinned);

    // Model another process sharing the service UID and private directory.
    // The identity check and unlink are separate operations, so the name can
    // be rebound after the check and before unlinkat consumes it.
    f.source.unlink('retention-candidate.bin');
    publishNativeBackupFile(f.source, 'retention-candidate.bin', Buffer.from('same-UID replacement'));
    f.source.unlink('retention-candidate.bin');

    assert.equal(
      f.source.list().includes('retention-candidate.bin'),
      false,
      'the name-based unlink removes the replacement, proving the check/unlink pair is not an inode-pinned deletion primitive',
    );
  } finally {
    pinned?.close();
    f.close();
  }
});

test('native retention gate preserves recovery manifests beyond the configured manual-backup ceiling', async () => {
  const f = openFixture();
  const previousNodeEnv = process.env.NODE_ENV;
  const previousDataFile = process.env.RECURSIVE_EARTH_DATA_FILE;
  const previousBackupRoot = process.env.RECURSIVE_EARTH_BACKUP_ROOT;
  let storeHandles: {
    nativeStoreDirectory: NativeReceiptDirectoryCapability | null;
    nativeBackupDirectory: NativeReceiptDirectoryCapability | null;
    nativeQuarantineDirectory: NativeReceiptDirectoryCapability | null;
  } | undefined;
  process.env.NODE_ENV = 'production';
  process.env.RECURSIVE_EARTH_DATA_FILE = path.join(f.rootPath, 'retention-state.json');
  process.env.RECURSIVE_EARTH_BACKUP_ROOT = path.join(f.rootPath, 'retention-backups');
  try {
    const { RecursiveEarthStore } = await import('../server/store.ts');
    const store = new RecursiveEarthStore({
      dataFile: path.join(f.rootPath, 'retention-store.json'),
      backupRoot: path.join(f.rootPath, 'retention-backups'),
    });
    storeHandles = store as unknown as typeof storeHandles;
    const state = (store as unknown as { state: unknown }).state;
    const backupDir = path.join(f.rootPath, 'source');

    const priorManifestNames: string[] = [];
    for (let i = 0; i < 51; i++) {
      const id = `retained_manual_${String(i).padStart(3, '0')}`;
      const name = `${id}.manifest.json`;
      priorManifestNames.push(name);
      publishNativeBackupFile(
        f.source,
        name,
        Buffer.from(JSON.stringify({
          id,
          trigger: 'manual_owner',
          archive_filename: `${id}.json.gz`,
          created_at: new Date(0 + i).toISOString(),
        })),
      );
    }

    createBackupBundle({
      state,
      trigger: 'manual_owner',
      actorEmail: 'owner@test.invalid',
      backupDir,
      reason: 'native retention deletion gate regression',
      nativeDirectory: f.source,
    });

    const remaining = new Set(f.source.list());
    for (const name of priorManifestNames) {
      assert.equal(remaining.has(name), true, `native retention must preserve ${name}`);
    }
    assert.equal(listBackupManifests(backupDir, f.source).length, 52);
  } finally {
    storeHandles?.nativeQuarantineDirectory?.close();
    storeHandles?.nativeBackupDirectory?.close();
    storeHandles?.nativeStoreDirectory?.close();
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousDataFile === undefined) delete process.env.RECURSIVE_EARTH_DATA_FILE;
    else process.env.RECURSIVE_EARTH_DATA_FILE = previousDataFile;
    if (previousBackupRoot === undefined) delete process.env.RECURSIVE_EARTH_BACKUP_ROOT;
    else process.env.RECURSIVE_EARTH_BACKUP_ROOT = previousBackupRoot;
    f.close();
  }
});


test('native backup creation and verification never fall back to pathname manifest publication', async () => {
  const f = openFixture();
  const previousNodeEnv = process.env.NODE_ENV;
  const previousDataFile = process.env.RECURSIVE_EARTH_DATA_FILE;
  const previousBackupRoot = process.env.RECURSIVE_EARTH_BACKUP_ROOT;
  const forbiddenPathRoot = path.join(f.rootPath, 'must-not-be-created-by-native-backup');
  const backupDir = path.join(forbiddenPathRoot, 'backups');
  const configuredNativeBackupRoot = path.join(f.rootPath, 'configured-native-backups');
  let storeHandles: {
    nativeStoreDirectory: NativeReceiptDirectoryCapability | null;
    nativeBackupDirectory: NativeReceiptDirectoryCapability | null;
    nativeQuarantineDirectory: NativeReceiptDirectoryCapability | null;
  } | undefined;
  process.env.NODE_ENV = 'production';
  process.env.RECURSIVE_EARTH_DATA_FILE = path.join(f.rootPath, 'singleton-native-manifest-state.json');
  process.env.RECURSIVE_EARTH_BACKUP_ROOT = configuredNativeBackupRoot;
  try {
    const { RecursiveEarthStore } = await import('../server/store.ts');
    const store = new RecursiveEarthStore({
      dataFile: path.join(f.rootPath, 'store-native-manifest-state.json'),
      backupRoot: configuredNativeBackupRoot,
    });
    storeHandles = store as unknown as typeof storeHandles;
    const state = (store as unknown as { state: unknown }).state;
    const manifest = createBackupBundle({
      state,
      trigger: 'manual_owner',
      actorEmail: 'owner@test.invalid',
      backupDir,
      reason: 'native manifest publication must remain descriptor-relative',
      nativeDirectory: f.source,
    });

    assert.equal(verifyBackupRestorability(manifest.id, backupDir, f.source).valid_and_recoverable, true);
    assert.equal(f.source.list().includes(`${manifest.id}.manifest.json`), true);
    assert.equal(f.source.list().includes(manifest.archive_filename), true);
    assert.equal(
      fs.existsSync(forbiddenPathRoot),
      false,
      'native create, verification metadata update, and post-publication verification must not create or write the pathname backup root',
    );

    const persistedManifest = JSON.parse(
      readNativeBackupFile(f.source, `${manifest.id}.manifest.json`, 1024 * 1024).toString('utf-8'),
    ) as { last_verified_at?: string | null; last_verification?: { valid_and_recoverable?: boolean } };
    assert.equal(typeof persistedManifest.last_verified_at, 'string');
    assert.equal(persistedManifest.last_verification?.valid_and_recoverable, true);
  } finally {
    storeHandles?.nativeQuarantineDirectory?.close();
    storeHandles?.nativeBackupDirectory?.close();
    storeHandles?.nativeStoreDirectory?.close();
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousDataFile === undefined) delete process.env.RECURSIVE_EARTH_DATA_FILE;
    else process.env.RECURSIVE_EARTH_DATA_FILE = previousDataFile;
    if (previousBackupRoot === undefined) delete process.env.RECURSIVE_EARTH_BACKUP_ROOT;
    else process.env.RECURSIVE_EARTH_BACKUP_ROOT = previousBackupRoot;
    f.close();
  }
});


test('native audit archive status and retrieval use only the retained descriptor and hash consumed bytes', () => {
  const f = openFixture();
  try {
    const missingPath = path.join(f.rootPath, 'nonexistent-audit-archive-path');
    const entry = {
      id: 'audit-native-descriptor-1',
      created_at: '2026-12-19T00:00:00.000Z',
      actor_id: null,
      actor_email: 'owner@test.invalid',
      event_type: 'NATIVE_AUDIT_DESCRIPTOR_TEST',
      severity: 'info',
      resource_type: 'test',
      outcome: 'recorded',
      resource_id: 'descriptor-only',
      details: 'descriptor-relative audit archive regression',
    } as never;
    const prepared = archiveOverflowAuditEntries(missingPath, [entry], {
      deferPublication: true,
      nativeDirectory: f.source,
    });
    assert.equal(prepared.ok, true, prepared.error);
    assert.ok(prepared.artifacts?.length);
    for (const artifact of prepared.artifacts || []) {
      publishNativeBackupFile(f.source, artifact.name, artifact.bytes);
    }

    const status = readAuditArchiveSummary(missingPath, 0, null, 500, f.source);
    assert.equal(status.archived_entries_total, 1);
    const result = readArchivedAuditEntries(missingPath, 200, f.source);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.entries.map(item => item.id), ['audit-native-descriptor-1']);

    const chunkName = prepared.artifacts!.find(item => item.name.endsWith('.json'))!.name;
    f.source.unlink(chunkName);
    publishNativeBackupFile(f.source, chunkName, Buffer.from(JSON.stringify({ entries: [{ id: 'substituted' }] })));
    const tampered = readArchivedAuditEntries(missingPath, 200, f.source);
    assert.equal(tampered.entries.length, 0);
    assert.match(tampered.errors.join(' '), /SHA-256 verification failed/);
  } finally {
    f.close();
  }
});
