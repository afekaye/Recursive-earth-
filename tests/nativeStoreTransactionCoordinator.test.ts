import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import test from 'node:test';
import { loadNativeReceiptDescriptorAddon } from '../server/receiptArchive/nativeAddonLoader.ts';
import { NativeStoreTransactionCoordinator } from '../server/nativeStoreTransactionCoordinator.ts';
import { archiveOverflowAuditEntries, archiveDisplacedCheckpointRecords, prepareDisplacedCheckpointArchiveOrphanBatch } from '../server/backupManager.ts';

const addon = loadNativeReceiptDescriptorAddon();

test('native store coordinator publishes primary and last-good as one recoverable generation', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-transaction-'));
  const directory = addon.openTrusted(root);
  try {
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    coordinator.recover();
    const bytes = Buffer.from('{"generation":2,"verified":true}');
    coordinator.commit([
      { name: 'recursive-earth-state.json', bytes },
      { name: 'recursive-earth-state.json.last-good', bytes },
    ]);
    assert.deepEqual(fs.readFileSync(path.join(root, 'recursive-earth-state.json')), bytes);
    assert.deepEqual(fs.readFileSync(path.join(root, 'recursive-earth-state.json.last-good')), bytes);
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), false);
    const afterFirstCommit = fs.readdirSync(root).sort();
    coordinator.commit([
      { name: 'recursive-earth-state.json', bytes },
      { name: 'recursive-earth-state.json.last-good', bytes },
    ]);
    assert.deepEqual(fs.readdirSync(root).sort(), afterFirstCommit,
      'idempotent commits must not leave unreferenced stage artifacts');
  } finally {
    directory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('AT-133 recovery reconciles an orphan audit chunk into the index in the same state transaction', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-audit-orphan-reconcile-'));
  const auditPath = path.join(root, 'audit');
  fs.mkdirSync(auditPath, { mode: 0o700 });
  const auditEntry = {
    id: 'audit-orphan-entry-1',
    created_at: '2026-12-17T00:00:00.000Z',
    actor_id: null,
    actor_email: 'owner@example.invalid',
    event_type: 'TEST_AUDIT',
    severity: 'info',
    resource_type: 'test',
    resource_id: null,
    outcome: 'recorded',
    details: 'Previously published chunk without an index entry.',
  };
  const orphanPayload = {
    chunk_id: 'audit_chunk_orphan_20261217',
    created_at: '2026-12-17T00:00:00.000Z',
    entry_count: 1,
    entries: [auditEntry],
  };
  const orphanBytes = Buffer.from(JSON.stringify(orphanPayload, null, 2));
  fs.writeFileSync(path.join(auditPath, 'audit_chunk_orphan_20261217.json'), orphanBytes);
  const rootDirectory = addon.openTrusted(root);
  const auditDirectory = rootDirectory.openChild('audit');
  try {
    const prepared = archiveOverflowAuditEntries(auditPath, [auditEntry as never], {
      deferPublication: true,
      nativeDirectory: auditDirectory,
    });
    assert.equal(prepared.ok, true);
    assert.equal(prepared.newArchivedCount, 0, 'retry must deduplicate the entry already present in the orphan chunk');
    assert.deepEqual(prepared.artifacts?.map(item => item.name), ['audit-index.json']);
    assert.equal(fs.existsSync(path.join(auditPath, 'audit-index.json')), false,
      'preparation must not publish the index ahead of the state transaction');

    const coordinator = new NativeStoreTransactionCoordinator(rootDirectory, undefined, { audit: auditDirectory });
    coordinator.commit([
      { name: 'recursive-earth-state.json', bytes: Buffer.from('{"generation":2,"audit_logs":[]}') },
      ...prepared.artifacts!.map(item => ({ ...item, directory: 'audit' })),
    ]);
    const index = JSON.parse(fs.readFileSync(path.join(auditPath, 'audit-index.json'), 'utf8'));
    assert.equal(index.chunks.length, 1, 'orphan reconciliation must not create a duplicate chunk');
    assert.equal(index.chunks[0].filename, 'audit_chunk_orphan_20261217.json');
    assert.equal(index.total_archived_entries, 1);
    assert.deepEqual(fs.readFileSync(path.join(root, 'recursive-earth-state.json')), Buffer.from('{"generation":2,"audit_logs":[]}'));
  } finally {
    auditDirectory.close();
    rootDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('displaced checkpoint archive, manifest and state publish as one cross-directory transaction', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-displaced-transaction-'));
  const displacedPath = path.join(root, 'displaced');
  fs.mkdirSync(displacedPath, { mode: 0o700 });
  const rootDirectory = addon.openTrusted(root);
  const displacedDirectory = rootDirectory.openChild('displaced');
  try {
    const prepared = archiveDisplacedCheckpointRecords(displacedPath, {
      checkpointId: 'checkpoint-verified-1',
      ecosystemFace: 'positive',
      actorEmail: 'owner@example.invalid',
      displacedDescendants: [],
      preservedUcreRecords: [],
      preservedCreationOverrides: {},
      preservedRecoinWallets: [],
      conflictReport: {} as never,
    }, { deferPublication: true });
    assert.equal(prepared.ok, true);
    assert.ok(prepared.meta);
    assert.deepEqual(
      prepared.artifacts?.map(item => item.name).sort(),
      [prepared.meta!.archive_filename, prepared.meta!.manifest_filename].sort(),
    );
    assert.equal(fs.readdirSync(displacedPath).length, 0,
      'deferred archive preparation must not publish displaced files before the state commit');

    const coordinator = new NativeStoreTransactionCoordinator(rootDirectory, undefined, {
      displaced: displacedDirectory,
    });
    coordinator.commit([
      { name: 'recursive-earth-state.json', bytes: Buffer.from('{"generation":3,"displaced_checkpoint_archives":1}') },
      ...prepared.artifacts!.map(item => ({ ...item, directory: 'displaced' })),
    ]);
    const manifest = JSON.parse(fs.readFileSync(path.join(displacedPath, prepared.meta!.manifest_filename), 'utf8'));
    assert.equal(manifest.id, prepared.meta!.id);
    assert.equal(manifest.archive_sha256, prepared.meta!.archive_sha256);
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), false);
  } finally {
    displacedDirectory.close();
    rootDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('historical displaced archive orphan reconstruction is bounded, read-only, and transaction-ready', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-displaced-orphan-reconcile-'));
  const displacedPath = path.join(root, 'displaced');
  fs.mkdirSync(displacedPath, { mode: 0o700 });
  const params = {
    checkpointId: 'checkpoint-legacy-orphan',
    ecosystemFace: 'positive' as const,
    actorEmail: 'owner@example.invalid',
    displacedDescendants: [],
    preservedUcreRecords: [],
    preservedCreationOverrides: {},
    preservedRecoinWallets: [],
    conflictReport: {} as never,
  };
  const created = archiveDisplacedCheckpointRecords(displacedPath, params);
  assert.equal(created.ok, true);
  assert.ok(created.meta);
  const archivePath = path.join(displacedPath, created.meta!.archive_filename);
  const manifestPath = path.join(displacedPath, created.meta!.manifest_filename);
  const originalArchiveBytes = fs.readFileSync(archivePath);
  fs.unlinkSync(manifestPath);

  const rootDirectory = addon.openTrusted(root);
  const displacedDirectory = rootDirectory.openChild('displaced');
  try {
    const prepared = prepareDisplacedCheckpointArchiveOrphanBatch(displacedDirectory, []);
    assert.equal(prepared.ok, true, prepared.error);
    assert.equal(prepared.artifacts.length, 1);
    assert.deepEqual(prepared.artifacts.map(item => item.name), [created.meta!.manifest_filename]);
    assert.equal(prepared.metas[0].id, created.meta!.id);
    assert.equal(prepared.metas[0].archive_sha256, created.meta!.archive_sha256);
    assert.equal(fs.existsSync(manifestPath), false,
      'inventory must not publish a manifest or mutate the archive directory');
    assert.deepEqual(fs.readFileSync(archivePath), originalArchiveBytes,
      'the historical compressed archive bytes remain unchanged');

    const stateBytes = Buffer.from(JSON.stringify({ displaced_checkpoint_archives: prepared.metas }));
    new NativeStoreTransactionCoordinator(rootDirectory, undefined, { displaced: displacedDirectory }).commit([
      { name: 'recursive-earth-state.json', bytes: stateBytes },
      { name: 'recursive-earth-state.json.last-good', bytes: stateBytes },
      ...prepared.artifacts.map(item => ({ ...item, directory: 'displaced' })),
    ]);
    assert.equal(fs.existsSync(manifestPath), true);
    assert.deepEqual(fs.readFileSync(archivePath), originalArchiveBytes);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(manifestPath, 'utf8')),
      created.meta,
    );
  } finally {
    displacedDirectory.close();
    rootDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Owner-authorized displaced archive orphan reconciliation commits manifest and state together', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-owner-displaced-reconcile-'));
  const dataFile = path.join(root, 'recursive-earth-state.json');
  const backupRoot = path.join(root, 'backups');
  const previousNodeEnv = process.env.NODE_ENV;
  const previousAddon = process.env.RE_NATIVE_DIRFD_ADDON;
  const previousDataFile = process.env.RECURSIVE_EARTH_DATA_FILE;
  const previousBackupRoot = process.env.RECURSIVE_EARTH_BACKUP_ROOT;
  process.env.NODE_ENV = 'production';
  process.env.RE_NATIVE_DIRFD_ADDON = previousAddon || path.join(process.cwd(), 'build/native/native_dirfd_capability.node');
  process.env.RECURSIVE_EARTH_DATA_FILE = dataFile;
  process.env.RECURSIVE_EARTH_BACKUP_ROOT = backupRoot;
  let store: import('../server/store.ts').RecursiveEarthStore | undefined;
  try {
    const loaded = await import('../server/store.ts');
    store = loaded.store;
    const owner = store.listUsersForOwner().find(user => user.role === 'owner');
    assert.ok(owner, 'fresh local state must expose its Owner account');
    const displacedPath = path.join(backupRoot, 'displaced-checkpoints');
    const created = archiveDisplacedCheckpointRecords(displacedPath, {
      checkpointId: 'checkpoint-owner-orphan-reconcile',
      ecosystemFace: 'positive',
      actorEmail: owner.email,
      displacedDescendants: [],
      preservedUcreRecords: [],
      preservedCreationOverrides: {},
      preservedRecoinWallets: [],
      conflictReport: {} as never,
    });
    assert.equal(created.ok, true);
    assert.ok(created.meta);
    const archivePath = path.join(displacedPath, created.meta!.archive_filename);
    const manifestPath = path.join(displacedPath, created.meta!.manifest_filename);
    const archiveBytes = fs.readFileSync(archivePath);
    fs.unlinkSync(manifestPath);

    const nonOwner = store.reconcileDisplacedCheckpointArchiveOrphans(
      { ...owner, role: 'restricted' },
      'RECONCILE DISPLACED CHECKPOINT ARCHIVES',
    );
    assert.equal(nonOwner.status_code, 403);
    const unconfirmed = store.reconcileDisplacedCheckpointArchiveOrphans(owner, 'not the confirmation phrase');
    assert.equal(unconfirmed.status_code, 400);
    assert.equal(fs.existsSync(manifestPath), false,
      'unauthorized or unconfirmed calls must not create recovery manifests');

    const result = store.reconcileDisplacedCheckpointArchiveOrphans(
      owner,
      'RECONCILE DISPLACED CHECKPOINT ARCHIVES',
    );
    assert.equal(result.ok, true, result.error);
    assert.equal(result.reconciled_count, 1);
    assert.equal(fs.existsSync(manifestPath), true);
    assert.deepEqual(fs.readFileSync(archivePath), archiveBytes);
    const persisted = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert.equal(
      persisted.displaced_checkpoint_archives.some((item: { id: string }) => item.id === created.meta!.id),
      true,
      'the state index and reconstructed manifest must be committed together',
    );
    assert.deepEqual(
      JSON.parse(fs.readFileSync(manifestPath, 'utf8')),
      created.meta,
    );
    const repeated = store.reconcileDisplacedCheckpointArchiveOrphans(
      owner,
      'RECONCILE DISPLACED CHECKPOINT ARCHIVES',
    );
    assert.equal(repeated.ok, true);
    assert.equal(repeated.reconciled_count, 0, 'a repeated pass must be idempotent');
  } finally {
    if (store) {
      const internal = store as unknown as Record<string, unknown>;
      for (const key of [
        'nativeDisplacedCheckpointDirectory',
        'nativeAuditArchiveDirectory',
        'nativeQuarantineDirectory',
        'nativeBackupDirectory',
        'nativeStoreDirectory',
      ]) {
        const directory = internal[key] as { close?: () => void } | null | undefined;
        if (directory && typeof directory.close === 'function') {
          try { directory.close(); } catch {}
        }
      }
    }
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousAddon === undefined) delete process.env.RE_NATIVE_DIRFD_ADDON;
    else process.env.RE_NATIVE_DIRFD_ADDON = previousAddon;
    if (previousDataFile === undefined) delete process.env.RECURSIVE_EARTH_DATA_FILE;
    else process.env.RECURSIVE_EARTH_DATA_FILE = previousDataFile;
    if (previousBackupRoot === undefined) delete process.env.RECURSIVE_EARTH_BACKUP_ROOT;
    else process.env.RECURSIVE_EARTH_BACKUP_ROOT = previousBackupRoot;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('malformed historical displaced archive orphan fails closed without writing a manifest', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-displaced-orphan-invalid-'));
  const displacedPath = path.join(root, 'displaced');
  fs.mkdirSync(displacedPath, { mode: 0o700 });
  const archiveName = 'dcp_legacy_123.json.gz';
  const archivePath = path.join(displacedPath, archiveName);
  const invalidBytes = zlib.gzipSync(Buffer.from(JSON.stringify({
    id: 'different-id',
    checkpoint_id: 'checkpoint-1',
  })));
  fs.writeFileSync(archivePath, invalidBytes, { mode: 0o600 });
  const rootDirectory = addon.openTrusted(root);
  const displacedDirectory = rootDirectory.openChild('displaced');
  try {
    const prepared = prepareDisplacedCheckpointArchiveOrphanBatch(displacedDirectory, []);
    assert.equal(prepared.ok, false);
    assert.equal(prepared.artifacts.length, 0);
    assert.equal(fs.existsSync(path.join(displacedPath, 'dcp_legacy_123.manifest.json')), false);
    assert.deepEqual(fs.readFileSync(archivePath), invalidBytes);
  } finally {
    displacedDirectory.close();
    rootDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('fresh-process recovery commits audit, displaced archive and state across pinned directories', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-cross-directory-transaction-'));
  const auditPath = path.join(root, 'audit');
  const displacedPath = path.join(root, 'displaced');
  fs.mkdirSync(auditPath, { mode: 0o700 });
  fs.mkdirSync(displacedPath, { mode: 0o700 });
  const child = spawnSync(
    'bun',
    ['run', path.join(process.cwd(), 'tests/fixtures/nativeCrossDirectoryTransactionCrashChild.ts')],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        RE_CROSS_DIRECTORY_TRANSACTION_ROOT: root,
        RE_CROSS_DIRECTORY_TRANSACTION_CRASH_PHASE: 'after_target_published',
      },
    },
  );
  assert.equal(child.status, 86, `child must terminate after publishing the first cross-directory artifact: ${child.stderr}`);

  const rootDirectory = addon.openTrusted(root);
  const auditDirectory = rootDirectory.openChild('audit');
  const displacedDirectory = rootDirectory.openChild('displaced');
  try {
    new NativeStoreTransactionCoordinator(rootDirectory, undefined, {
      audit: auditDirectory,
      displaced: displacedDirectory,
    }).recover();
    assert.equal(
      fs.readFileSync(path.join(auditPath, 'audit_chunk_recovered.json'), 'utf8'),
      '{"entries":[{"id":"audit-1"}]}',
    );
    assert.equal(
      fs.readFileSync(path.join(auditPath, 'audit-index.json'), 'utf8'),
      '{"chunks":["audit_chunk_recovered.json"]}',
    );
    assert.equal(
      fs.readFileSync(path.join(displacedPath, 'dcp_recovered.manifest.json'), 'utf8'),
      '{"id":"dcp_recovered"}',
    );
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(root, 'recursive-earth-state.json'), 'utf8')).generation,
      2,
    );
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), false);
  } finally {
    auditDirectory.close();
    displacedDirectory.close();
    rootDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('recovery refuses a replaced cross-directory target inode and preserves journal evidence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-cross-directory-inode-mismatch-'));
  const auditPath = path.join(root, 'audit');
  const displacedPath = path.join(root, 'displaced');
  fs.mkdirSync(auditPath, { mode: 0o700 });
  fs.mkdirSync(displacedPath, { mode: 0o700 });
  const child = spawnSync(
    'bun',
    ['run', path.join(process.cwd(), 'tests/fixtures/nativeCrossDirectoryTransactionCrashChild.ts')],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        RE_CROSS_DIRECTORY_TRANSACTION_ROOT: root,
        RE_CROSS_DIRECTORY_TRANSACTION_CRASH_PHASE: 'after_target_published',
      },
    },
  );
  assert.equal(child.status, 86, `child must terminate with durable recovery evidence: ${child.stderr}`);
  const journalPath = path.join(root, 're-store-transaction.json');
  const journalBefore = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
  assert.ok(journalBefore.directory_identities.audit);
  assert.ok(journalBefore.directory_identities.displaced);

  fs.renameSync(auditPath, path.join(root, 'audit-original'));
  fs.mkdirSync(auditPath, { mode: 0o700 });
  const rootDirectory = addon.openTrusted(root);
  const replacementAuditDirectory = rootDirectory.openChild('audit');
  const displacedDirectory = rootDirectory.openChild('displaced');
  try {
    assert.throws(
      () => new NativeStoreTransactionCoordinator(rootDirectory, undefined, {
        audit: replacementAuditDirectory,
        displaced: displacedDirectory,
      }).recover(),
      (error: unknown) => Boolean(error && typeof error === 'object' &&
        (error as NodeJS.ErrnoException).code === 'UNCERTAIN' &&
        String((error as Error).message).includes('inode identity changed')),
    );
    assert.equal(fs.existsSync(journalPath), true, 'mismatched target identity must preserve the transaction journal');
    assert.equal(fs.existsSync(path.join(auditPath, 'audit_chunk_recovered.json')), false,
      'recovery must not publish into the replacement directory');
    assert.equal(fs.readFileSync(path.join(root, 'audit-original', 'audit_chunk_recovered.json'), 'utf8'),
      '{"entries":[{"id":"audit-1"}]}', 'already-published evidence in the original inode must remain preserved');
  } finally {
    replacementAuditDirectory.close();
    displacedDirectory.close();
    rootDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('legacy format-1 transaction journal is preserved and never replayed without inode bindings', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-legacy-journal-'));
  const journalPath = path.join(root, 're-store-transaction.json');
  const legacyJournal = Buffer.from(JSON.stringify({ format_version: 1, transaction_id: 'legacy' }));
  fs.writeFileSync(journalPath, legacyJournal, { mode: 0o600 });
  const directory = addon.openTrusted(root);
  try {
    assert.throws(
      () => new NativeStoreTransactionCoordinator(directory).recover(),
      (error: unknown) => Boolean(error && typeof error === 'object' &&
        (error as NodeJS.ErrnoException).code === 'UNCERTAIN' &&
        String((error as Error).message).includes('Legacy transaction journal')),
    );
    assert.deepEqual(fs.readFileSync(journalPath), legacyJournal,
      'legacy journal bytes must remain untouched for owner-directed reconciliation');
  } finally {
    directory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

for (const crashPhase of ['after_target_renamed', 'after_target_directory_synced', 'after_source_directory_synced'] as const) {
  test(`cross-directory fresh-process recovery handles termination at ${crashPhase}`, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-cross-directory-boundary-crash-'));
    const auditPath = path.join(root, 'audit');
    const displacedPath = path.join(root, 'displaced');
    fs.mkdirSync(auditPath, { mode: 0o700 });
    fs.mkdirSync(displacedPath, { mode: 0o700 });
    const child = spawnSync(
      'bun',
      ['run', path.join(process.cwd(), 'tests/fixtures/nativeCrossDirectoryTransactionCrashChild.ts')],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          RE_CROSS_DIRECTORY_TRANSACTION_ROOT: root,
          RE_CROSS_DIRECTORY_TRANSACTION_CRASH_PHASE: crashPhase,
        },
      },
    );
    assert.equal(child.status, 86, `child must terminate at cross-directory boundary ${crashPhase}: ${child.stderr}`);
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), true,
      'durable intent must remain until all targets are verified');
    assert.equal(
      fs.readFileSync(path.join(auditPath, 'audit_chunk_recovered.json'), 'utf8'),
      '{"entries":[{"id":"audit-1"}]}',
      'the first target rename must remain visible in its original directory inode',
    );

    const rootDirectory = addon.openTrusted(root);
    const auditDirectory = rootDirectory.openChild('audit');
    const displacedDirectory = rootDirectory.openChild('displaced');
    try {
      new NativeStoreTransactionCoordinator(rootDirectory, undefined, {
        audit: auditDirectory,
        displaced: displacedDirectory,
      }).recover();
      assert.equal(fs.readFileSync(path.join(displacedPath, 'dcp_recovered.manifest.json'), 'utf8'),
        '{"id":"dcp_recovered"}');
      assert.equal(fs.readFileSync(path.join(auditPath, 'audit-index.json'), 'utf8'),
        '{"chunks":["audit_chunk_recovered.json"]}');
      assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'recursive-earth-state.json'), 'utf8')).generation, 2);
      assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), false);
    } finally {
      auditDirectory.close();
      displacedDirectory.close();
      rootDirectory.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

for (const crashIndex of [0, 2]) {
  for (const crashPhase of ['after_stage_created', 'after_stage_write', 'after_stage_file_sync', 'after_stage_closed'] as const) {
    test(`pre-intent crash at ${crashPhase} (stage ${crashIndex}) preserves state and orphan stage evidence`, () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-transaction-pre-intent-crash-'));
      const previous = Buffer.from('{"generation":1}');
      fs.writeFileSync(path.join(root, 'recursive-earth-state.json'), previous);
      fs.writeFileSync(path.join(root, 'recursive-earth-state.json.last-good'), previous);
      const child = spawnSync(
        'bun',
        ['run', path.join(process.cwd(), 'tests/fixtures/nativeStoreTransactionCrashChild.ts')],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            RE_STORE_TRANSACTION_CRASH_ROOT: root,
            RE_STORE_TRANSACTION_CRASH_PHASE: crashPhase,
            RE_STORE_TRANSACTION_CRASH_INDEX: String(crashIndex),
          },
        },
      );
      assert.equal(child.status, 86, `child must terminate at ${crashPhase} stage ${crashIndex}: ${child.stderr}`);
      assert.deepEqual(fs.readFileSync(path.join(root, 'recursive-earth-state.json')), previous);
      assert.deepEqual(fs.readFileSync(path.join(root, 'recursive-earth-state.json.last-good')), previous);
      assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), false,
        'pre-intent failures must not publish a transaction journal');
      assert.ok(fs.readdirSync(root).some(name => name.startsWith('.re-store-stage-')),
        'unreferenced stage evidence is preserved for later owner-directed inspection');
      const directory = addon.openTrusted(root);
      try {
        new NativeStoreTransactionCoordinator(directory).recover();
        assert.deepEqual(fs.readFileSync(path.join(root, 'recursive-earth-state.json')), previous);
      } finally {
        directory.close();
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }
}

const durableCrashPhases: Array<{ phase: string; index?: number }> = [
  { phase: 'after_journal_published' },
  { phase: 'after_intent_directory_synced' },
  { phase: 'after_intent_durable' },
  { phase: 'after_target_renamed', index: 0 },
  { phase: 'after_target_directory_synced', index: 0 },
  { phase: 'after_target_published', index: 0 },
  { phase: 'after_targets_root_synced' },
  { phase: 'after_targets_synced' },
  { phase: 'after_target_verified', index: 0 },
  { phase: 'after_journal_unlinked' },
  { phase: 'after_journal_directory_synced' },
  { phase: 'after_journal_removed' },
];

for (const { phase: crashPhase, index: crashIndex } of durableCrashPhases) {
  test(`fresh-process recovery handles process termination at ${crashPhase}`, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-transaction-crash-'));
    const previous = Buffer.from('{"generation":1}');
    fs.writeFileSync(path.join(root, 'recursive-earth-state.json'), previous);
    fs.writeFileSync(path.join(root, 'recursive-earth-state.json.last-good'), previous);
    const child = spawnSync(
      'bun',
      ['run', path.join(process.cwd(), 'tests/fixtures/nativeStoreTransactionCrashChild.ts')],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          RE_STORE_TRANSACTION_CRASH_ROOT: root,
          RE_STORE_TRANSACTION_CRASH_PHASE: crashPhase,
          ...(crashIndex === undefined ? {} : { RE_STORE_TRANSACTION_CRASH_INDEX: String(crashIndex) }),
        },
      },
    );
    assert.equal(child.status, 86, `child must terminate at ${crashPhase}: ${child.stderr}`);

    const directory = addon.openTrusted(root);
    try {
      new NativeStoreTransactionCoordinator(directory).recover();
      const primary = fs.readFileSync(path.join(root, 'recursive-earth-state.json'));
      const lastGood = fs.readFileSync(path.join(root, 'recursive-earth-state.json.last-good'));
      assert.deepEqual(primary, Buffer.from('{"generation":2,"verified":true}'));
      assert.deepEqual(lastGood, primary);
      assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), false);
    } finally {
      directory.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}
