import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadNativeReceiptDescriptorAddon } from '../server/receiptArchive/nativeAddonLoader.ts';
import { NativeStoreTransactionCoordinator } from '../server/nativeStoreTransactionCoordinator.ts';
import { archiveOverflowAuditEntries, archiveDisplacedCheckpointRecords } from '../server/backupManager.ts';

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

test('cross-device coordinator targets fail before staging or durable intent publication', (t) => {
  if (!fs.existsSync('/dev/shm')) {
    t.skip('/dev/shm is unavailable on this runner');
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-cross-device-root-'));
  const targetRoot = fs.mkdtempSync(path.join('/dev/shm', 're-store-cross-device-target-'));
  const sourceDevice = fs.statSync(root, { bigint: true }).dev.toString();
  const targetDevice = fs.statSync(targetRoot, { bigint: true }).dev.toString();
  if (sourceDevice === targetDevice) {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(targetRoot, { recursive: true, force: true });
    t.skip('runner exposes no distinct filesystem for EXDEV integration test');
    return;
  }
  const rootDirectory = addon.openTrusted(root);
  const targetDirectory = addon.openTrusted(targetRoot);
  try {
    const coordinator = new NativeStoreTransactionCoordinator(rootDirectory, undefined, {
      remote: targetDirectory,
    });
    assert.throws(
      () => coordinator.commit([
        { name: 'remote-state.json', bytes: Buffer.from('must-not-publish'), directory: 'remote' },
      ]),
      (error: unknown) => Boolean(error && typeof error === 'object' &&
        (error as NodeJS.ErrnoException).code === 'EXDEV'),
    );
    assert.deepEqual(fs.readdirSync(root), [],
      'device preflight must happen before any stage or journal artifact is created');
    assert.deepEqual(fs.readdirSync(targetRoot), [],
      'cross-device target must remain unchanged');
  } finally {
    targetDirectory.close();
    rootDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(targetRoot, { recursive: true, force: true });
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
        String((error as Error).message).includes('identity changed across restart')),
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


test('same-device separate-mount transaction targets fail before staging or durable intent', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-same-device-root-'));
  const targetRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-same-device-mount-'));
  let mounted = false;
  let rootDirectory: ReturnType<typeof addon.openTrusted> | undefined;
  let targetDirectory: ReturnType<typeof addon.openTrusted> | undefined;
  try {
    const mount = spawnSync('mount', ['--bind', root, targetRoot], { encoding: 'utf8' });
    if (mount.status !== 0) {
      t.skip('same-device/different-mount integration test requires bind-mount capability');
      return;
    }
    mounted = true;
    rootDirectory = addon.openTrusted(root);
    targetDirectory = addon.openTrusted(targetRoot);
    const sourceIdentity = rootDirectory.identity();
    const targetIdentity = targetDirectory.identity();
    assert.equal(sourceIdentity.dev, targetIdentity.dev, 'bind mount must retain the same device');
    assert.notEqual(sourceIdentity.mountId, targetIdentity.mountId, 'bind mount must have a distinct mount ID');
    const coordinator = new NativeStoreTransactionCoordinator(rootDirectory, undefined, {
      remote: targetDirectory,
    });
    assert.throws(
      () => coordinator.commit([
        { name: 'remote-state.json', bytes: Buffer.from('must-not-publish'), directory: 'remote' },
      ]),
      (error: unknown) => Boolean(error && typeof error === 'object' &&
        (error as NodeJS.ErrnoException).code === 'EXDEV'),
    );
    assert.deepEqual(fs.readdirSync(root), [], 'mount preflight must precede stage and journal creation');
    assert.deepEqual(fs.readdirSync(targetRoot), [], 'same-device separate mount must remain unchanged');
  } finally {
    targetDirectory?.close();
    rootDirectory?.close();
    if (mounted) {
      const unmount = spawnSync('umount', [targetRoot], { encoding: 'utf8' });
      if (unmount.status !== 0) process.stderr.write(`WARNING: test bind mount cleanup failed: ${unmount.stderr}`);
    }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(targetRoot, { recursive: true, force: true });
  }
});


test('v4 recovery marks a prior-boot journal UNCERTAIN and preserves all evidence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-cross-boot-'));
  const journalPath = path.join(root, 're-store-transaction.json');
  const directory = addon.openTrusted(root);
  try {
    const coordinator = new NativeStoreTransactionCoordinator(directory, (phase) => {
      if (phase === 'after_intent_durable') throw new Error('simulated_crash_after_durable_intent');
    });
    assert.throws(() => coordinator.commit([
      { name: 'cross-boot-target.json', bytes: Buffer.from('{"must_not_replay":true}') },
    ]), /simulated_crash_after_durable_intent/);
    const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as Record<string, unknown>;
    assert.equal(journal.format_version, 4);
    assert.match(String(journal.boot_id), /^[a-f0-9-]{36}$/);
    journal.boot_id = '00000000-0000-4000-8000-000000000000';
    const { journal_sha256: _discarded, ...body } = journal;
    journal.journal_sha256 = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
    fs.writeFileSync(journalPath, JSON.stringify(journal), { mode: 0o600 });
    directory.close();

    const recoveryDirectory = addon.openTrusted(root);
    try {
      assert.throws(
        () => new NativeStoreTransactionCoordinator(recoveryDirectory).recover(),
        (error: unknown) => Boolean(error && typeof error === 'object' &&
          (error as NodeJS.ErrnoException).code === 'UNCERTAIN' &&
          String((error as Error).message).includes('different kernel boot')),
      );
      assert.equal(fs.existsSync(journalPath), true, 'cross-boot journal must remain preserved');
      assert.equal(fs.existsSync(path.join(root, 'cross-boot-target.json')), false,
        'cross-boot recovery must not publish the staged target');
      assert.ok(fs.readdirSync(root).some(name => name.startsWith('.re-store-stage-')),
        'staged evidence must remain available for Owner-directed reconciliation');
    } finally {
      recoveryDirectory.close();
    }
  } finally {
    try { directory.close(); } catch { /* already closed before fresh-process recovery */ }
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('legacy format-2 transaction journal is preserved and never replayed automatically', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-legacy-v2-journal-'));
  const journalPath = path.join(root, 're-store-transaction.json');
  const legacyJournal = Buffer.from(JSON.stringify({ format_version: 2, transaction_id: 'legacy-v2' }));
  fs.writeFileSync(journalPath, legacyJournal, { mode: 0o600 });
  const directory = addon.openTrusted(root);
  try {
    assert.throws(
      () => new NativeStoreTransactionCoordinator(directory).recover(),
      (error: unknown) => Boolean(error && typeof error === 'object' &&
        (error as NodeJS.ErrnoException).code === 'UNCERTAIN' &&
        String((error as Error).message).includes('Legacy transaction journal')),
    );
    assert.deepEqual(fs.readFileSync(journalPath), legacyJournal);
  } finally {
    directory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('legacy format-3 transaction journal is preserved and never replayed automatically', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-legacy-v3-journal-'));
  const journalPath = path.join(root, 're-store-transaction.json');
  const legacyJournal = Buffer.from(JSON.stringify({ format_version: 3, transaction_id: 'legacy-v3' }));
  fs.writeFileSync(journalPath, legacyJournal, { mode: 0o600 });
  const directory = addon.openTrusted(root);
  try {
    assert.throws(
      () => new NativeStoreTransactionCoordinator(directory).recover(),
      (error: unknown) => Boolean(error && typeof error === 'object' &&
        (error as NodeJS.ErrnoException).code === 'UNCERTAIN' &&
        String((error as Error).message).includes('Legacy transaction journal')),
    );
    assert.deepEqual(fs.readFileSync(journalPath), legacyJournal);
  } finally {
    directory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


function unavailableBootIdentityReader(): () => string {
  return () => {
    const error = new Error('simulated_boot_identity_unavailable') as NodeJS.ErrnoException;
    error.code = 'ENOENT';
    throw error;
  };
}

function malformedBootIdentityReader(): () => string {
  return () => 'not-a-kernel-boot-uuid';
}

for (const scenario of [
  { label: 'unavailable', reader: unavailableBootIdentityReader },
  { label: 'malformed', reader: malformedBootIdentityReader },
]) {
  test(`commit fails closed when kernel boot identity is ${scenario.label} before staging or durable intent`, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-boot-identity-commit-'));
    const directory = addon.openTrusted(root);
    try {
      const coordinator = new NativeStoreTransactionCoordinator(
        directory,
        undefined,
        {},
        scenario.reader(),
      );
      assert.throws(
        () => coordinator.commit([
          { name: 'boot-identity-target.json', bytes: Buffer.from('must-not-publish') },
        ]),
        (error: unknown) => Boolean(error && typeof error === 'object' &&
          (error as NodeJS.ErrnoException).code === 'UNCERTAIN' &&
          String((error as Error).message).includes('Kernel boot identity')),
      );
      assert.deepEqual(fs.readdirSync(root), [],
        'boot identity failure must occur before stage or journal creation');
      assert.equal(fs.existsSync(path.join(root, 'boot-identity-target.json')), false,
        'boot identity failure must not publish a destination');
    } finally {
      directory.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test(`recovery fails closed when kernel boot identity is ${scenario.label} and preserves all evidence`, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-boot-identity-recovery-'));
    const journalPath = path.join(root, 're-store-transaction.json');
    const directory = addon.openTrusted(root);
    try {
      const interrupted = new NativeStoreTransactionCoordinator(directory, (phase) => {
        if (phase === 'after_intent_durable') throw new Error('simulated_crash_after_durable_intent');
      });
      assert.throws(() => interrupted.commit([
        { name: 'boot-identity-recovery-target.json', bytes: Buffer.from('must-not-publish') },
      ]), /simulated_crash_after_durable_intent/);
      const journalBefore = fs.readFileSync(journalPath);
      const stagesBefore = fs.readdirSync(root)
        .filter(name => name.startsWith('.re-store-stage-'))
        .sort()
        .map(name => [name, fs.readFileSync(path.join(root, name)).toString('base64')]);
      assert.ok(stagesBefore.length > 0, 'fixture must contain staged transaction evidence');
      directory.close();

      const recoveryDirectory = addon.openTrusted(root);
      try {
        assert.throws(
          () => new NativeStoreTransactionCoordinator(
            recoveryDirectory,
            undefined,
            {},
            scenario.reader(),
          ).recover(),
          (error: unknown) => Boolean(error && typeof error === 'object' &&
            (error as NodeJS.ErrnoException).code === 'UNCERTAIN' &&
            String((error as Error).message).includes('Kernel boot identity')),
        );
        assert.deepEqual(fs.readFileSync(journalPath), journalBefore,
          'uncertain recovery must preserve the exact durable journal bytes');
        const stagesAfter = fs.readdirSync(root)
          .filter(name => name.startsWith('.re-store-stage-'))
          .sort()
          .map(name => [name, fs.readFileSync(path.join(root, name)).toString('base64')]);
        assert.deepEqual(stagesAfter, stagesBefore,
          'uncertain recovery must preserve every staged evidence file byte-for-byte');
        assert.equal(fs.existsSync(path.join(root, 'boot-identity-recovery-target.json')), false,
          'uncertain recovery must not publish any destination');
      } finally {
        recoveryDirectory.close();
      }
    } finally {
      try { directory.close(); } catch { /* closed before recovery */ }
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}
