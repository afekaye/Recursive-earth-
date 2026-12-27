import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { registerGracefulShutdown } from '../server/gracefulShutdown.ts';
import { RecursiveEarthStore } from '../server/store.ts';
import { createEncryptedBackupBundle, decryptAndVerifyEncryptedBackupInIsolation } from '../server/backupManager.ts';
import { createNativeStoreTestDependencies } from './helpers/nativeStoreTestDependencies.ts';

test('RecursiveEarthStore native dependency factory is injectable and close is idempotent', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-lifecycle-'));
  const store = new RecursiveEarthStore({
    dataFile: path.join(root, 'recursive-earth-state.json'),
    backupRoot: root,
    nativePersistenceFactory: (paths) => createNativeStoreTestDependencies(paths),
  });
  try {
    assert.equal(store.isClosed(), false);
    store.close();
    assert.equal(store.isClosed(), true);
    assert.doesNotThrow(() => store.close());
    const result = store.authenticateUser('missing-closed-store@example.invalid', 'not-a-password');
    assert.equal(result.persistenceFailed, true);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('independent audit archive reads enter the shared consistent snapshot gate', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-audit-read-snapshot-'));
  const store = new RecursiveEarthStore({
    dataFile: path.join(root, 'recursive-earth-state.json'),
    backupRoot: root,
    nativePersistenceFactory: (paths) => createNativeStoreTestDependencies(paths),
  });
  let snapshotCalls = 0;
  const internals = store as unknown as {
    runWithConsistentReadSnapshot<T>(read: () => T): T;
  };
  const original = internals.runWithConsistentReadSnapshot.bind(store);
  internals.runWithConsistentReadSnapshot = <T>(read: () => T): T => {
    snapshotCalls += 1;
    return original(read);
  };
  try {
    store.getAuditArchiveStatus();
    assert.equal(snapshotCalls, 1, 'standalone audit status is fenced');
    snapshotCalls = 0;
    const listed = store.listArchivedAuditLogs({ role: 'owner' } as never);
    assert.equal(listed.ok, true);
    assert.equal(snapshotCalls, 2,
      'archive entries and their status are read under the outer shared snapshot (status re-enters the same fence)');
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('store close releases a retained uncertain-transaction lock for fresh-process recovery', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-close-lock-'));
  let injectUncertainCommit = false;
  const store = new RecursiveEarthStore({
    dataFile: path.join(root, 'recursive-earth-state.json'),
    backupRoot: root,
    nativePersistenceFactory: (paths) => createNativeStoreTestDependencies(paths, (phase) => {
      if (injectUncertainCommit && phase === 'after_intent_durable') {
        throw new Error('injected uncertain transaction outcome');
      }
    }),
  });
  const fixture = path.join(process.cwd(), 'tests/fixtures/recursiveEarthStoreRecoveryChild.ts');
  try {
    // Let the constructor commit its initial state before arming the fault.
    injectUncertainCommit = true;
    const failed = store.authenticateUser('missing-lock-fixture@example.invalid', 'not-a-password');
    assert.equal(failed.persistenceFailed, true);
    store.close();
    const recovered = spawnSync(
      'bun',
      ['run', fixture],
      { encoding: 'utf8', timeout: 10_000, env: { ...process.env, RE_STORE_RECOVERY_ROOT: root, RE_STORE_RECOVERY_MODE: 'recover' } },
    );
    assert.equal(recovered.error, undefined, `fresh process must not remain blocked on the old store lock: ${recovered.error}`);
    assert.equal(recovered.status, 0, `fresh store must recover after close: ${recovered.stderr}`);
    assert.match(recovered.stdout, /fresh-store-recovery-ok/);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('fresh RecursiveEarthStore process replays a transaction interrupted after first target publication', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-fresh-process-'));
  const fixture = path.join(process.cwd(), 'tests/fixtures/recursiveEarthStoreRecoveryChild.ts');
  const run = (mode: 'crash' | 'recover') => spawnSync(
    'bun',
    ['run', fixture],
    { encoding: 'utf8', timeout: 10_000, env: { ...process.env, RE_STORE_RECOVERY_ROOT: root, RE_STORE_RECOVERY_MODE: mode } },
  );
  try {
    const crashed = run('crash');
    assert.equal(crashed.status, 86, `child must stop after first destination publication: ${crashed.stderr}`);
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), true);
    const recovered = run('recover');
    assert.equal(recovered.status, 0, `fresh store startup must recover before loading state: ${recovered.stderr}`);
    assert.match(recovered.stdout, /fresh-store-recovery-ok/);
    const primary = fs.readFileSync(path.join(root, 'recursive-earth-state.json'));
    const lastGood = fs.readFileSync(path.join(root, 'recursive-earth-state.json.last-good'));
    assert.deepEqual(lastGood, primary);
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});



test('fresh RecursiveEarthStore process recovers after journal unlink before directory sync', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-journal-unlink-'));
  const fixture = path.join(process.cwd(), 'tests/fixtures/recursiveEarthStoreRecoveryChild.ts');
  const run = (mode: 'crash-unlink' | 'recover') => spawnSync(
    'bun',
    ['run', fixture],
    { encoding: 'utf8', timeout: 10_000, env: { ...process.env, RE_STORE_RECOVERY_ROOT: root, RE_STORE_RECOVERY_MODE: mode } },
  );
  try {
    const interrupted = run('crash-unlink');
    assert.equal(interrupted.status, 87,
      `child must stop after journal unlink and before parent-directory sync: ${interrupted.stderr}`);
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), false,
      'the journal unlink must be visible before the injected process exit');
    const recovered = run('recover');
    assert.equal(recovered.status, 0,
      `fresh store startup must reconcile the post-unlink state: ${recovered.stderr}`);
    assert.match(recovered.stdout, /fresh-store-recovery-ok/);
    const primary = fs.readFileSync(path.join(root, 'recursive-earth-state.json'));
    const lastGood = fs.readFileSync(path.join(root, 'recursive-earth-state.json.last-good'));
    assert.deepEqual(lastGood, primary,
      'fresh-process recovery must leave primary and .last-good at the same committed generation');
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('store startup and process-local expiry pruning preserve staging directories not owned by this process', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-startup-stage-preservation-'));
  const backupRoot = path.join(root, 'backups');
  const stagingRoot = path.join(backupRoot, 'staging');
  const startupStage = path.join(stagingRoot, 're-import-stage-startup-owner');
  const startupMarker = path.join(startupStage, 'payload.marker');
  fs.mkdirSync(startupStage, { recursive: true, mode: 0o700 });
  fs.writeFileSync(startupMarker, 'preserve-startup-stage');
  const store = new RecursiveEarthStore({
    dataFile: path.join(root, '.recursive-earth-state.json'),
    backupRoot,
  });
  try {
    assert.equal(fs.readFileSync(startupMarker, 'utf8'), 'preserve-startup-stage');
    const expiryStage = path.join(stagingRoot, 're-import-stage-expiry-owner');
    const expiryMarker = path.join(expiryStage, 'payload.marker');
    fs.mkdirSync(expiryStage, { recursive: true, mode: 0o700 });
    fs.writeFileSync(expiryMarker, 'preserve-expiry-scan-stage');
    const old = new Date(Date.now() - 30 * 60 * 1000);
    fs.utimesSync(expiryStage, old, old);
    (store as unknown as { pruneExpiredStagedImports(): void }).pruneExpiredStagedImports();
    assert.equal(fs.readFileSync(expiryMarker, 'utf8'), 'preserve-expiry-scan-stage');
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('expired native staged imports are removed post-order through pinned descriptors and unknown entries are preserved', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-staged-import-pinned-cleanup-'));
  const stagingRoot = path.join(root, 'staging');
  const store = new RecursiveEarthStore({
    dataFile: path.join(root, 'recursive-earth-state.json'),
    backupRoot: root,
    nativePersistenceFactory: (paths) => createNativeStoreTestDependencies(paths),
  });
  type StageRecord = {
    stageId: string; backupId: string; stagedDir: string; stagedFilePath: string;
    stageName: string; stageEntry: any;
    payloadSha256: string; expiresAtMs: number; preview: object;
  };
  const stagingCapability = (store as unknown as { nativeImportStagingDirectory: { listEntries(): any[] } }).nativeImportStagingDirectory;
  const internals = store as unknown as {
    stagedEncryptedImports: Map<string, StageRecord>;
    pruneExpiredStagedImports(): void;
  };
  try {
    fs.mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
    const stagedDir = fs.mkdtempSync(path.join(stagingRoot, 're-import-stage-owned-'));
    const nestedDir = path.join(stagedDir, 'nested');
    fs.mkdirSync(nestedDir, { mode: 0o700 });
    const stagedFilePath = path.join(stagedDir, 'decrypted-state.json');
    fs.writeFileSync(stagedFilePath, '{"safe":true}', { mode: 0o600 });
    fs.writeFileSync(path.join(stagedDir, '.staging-meta.json'), '{"owned":true}', { mode: 0o600 });
    fs.writeFileSync(path.join(nestedDir, 'nested.txt'), 'nested', { mode: 0o600 });
    const stagedName = path.basename(stagedDir);
    const stagedEntry = stagingCapability.listEntries().find(entry => entry.name === stagedName)!;
    internals.stagedEncryptedImports.set('stg_expired_native', {
      stageId: 'stg_expired_native', backupId: 'backup-test', stagedDir, stagedFilePath,
      stageName: stagedName, stageEntry: stagedEntry,
      payloadSha256: 'a'.repeat(64), expiresAtMs: Date.now() - 1, preview: {},
    });
    internals.pruneExpiredStagedImports();
    assert.equal(fs.existsSync(stagedDir), false, 'post-order pinned cleanup removes the staged directory tree');
    assert.equal(internals.stagedEncryptedImports.has('stg_expired_native'), false);

    const unsafeDir = fs.mkdtempSync(path.join(stagingRoot, 're-import-stage-unsafe-'));
    fs.symlinkSync('/etc/passwd', path.join(unsafeDir, 'unexpected-link'));
    const unsafeName = path.basename(unsafeDir);
    const unsafeEntry = stagingCapability.listEntries().find(entry => entry.name === unsafeName)!;
    internals.stagedEncryptedImports.set('stg_unsafe_native', {
      stageId: 'stg_unsafe_native', backupId: 'backup-test', stagedDir: unsafeDir,
      stagedFilePath: path.join(unsafeDir, 'missing.json'), stageName: unsafeName, stageEntry: unsafeEntry, payloadSha256: 'b'.repeat(64),
      expiresAtMs: Date.now() - 1, preview: {},
    });
    internals.pruneExpiredStagedImports();
    assert.equal(fs.existsSync(path.join(unsafeDir, 'unexpected-link')), true,
      'unknown symlink entries are not followed or deleted');
    assert.equal(internals.stagedEncryptedImports.has('stg_unsafe_native'), true,
      'cleanup uncertainty retains the in-memory stage record for reconciliation');
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('real SIGTERM drains an in-flight HTTP request before store close and ignores a signal storm', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-graceful-process-'));
  const readyPath = path.join(root, 'ready.json');
  const activePath = path.join(root, 'request-active');
  const closedPath = path.join(root, 'store-closed');
  const fixture = path.join(process.cwd(), 'tests/fixtures/gracefulShutdownChild.ts');
  const child = spawn('bun', ['run', fixture], {
    stdio: 'ignore',
    env: {
      ...process.env,
      RE_GRACEFUL_ROOT: root,
      RE_GRACEFUL_READY: readyPath,
      RE_GRACEFUL_ACTIVE: activePath,
      RE_GRACEFUL_CLOSED: closedPath,
    },
  });
  const childExit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', reject);
  });
  const waitForFile = async (filePath: string): Promise<void> => {
    const deadline = Date.now() + 10_000;
    while (!fs.existsSync(filePath)) {
      if (child.exitCode !== null) throw new Error(`graceful fixture exited early with ${child.exitCode}`);
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${filePath}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  try {
    await waitForFile(readyPath);
    const { port } = JSON.parse(fs.readFileSync(readyPath, 'utf8')) as { port: number };
    const responsePromise = fetch(`http://127.0.0.1:${port}/in-flight`);
    await waitForFile(activePath);
    child.kill('SIGTERM');
    setTimeout(() => { if (child.exitCode === null) child.kill('SIGINT'); }, 10);
    const response = await responsePromise;
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'request-drained');
    const exit = await Promise.race([
      childExit,
      new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('graceful child did not exit after draining')), 10_000)),
    ]);
    assert.equal(exit.code, 0, `graceful child exited unexpectedly: ${JSON.stringify(exit)}`);
    assert.equal(fs.readFileSync(closedPath, 'utf8'), 'store-closed',
      'store close must run only after the active request has completed');
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('HTTP drain callback error does not close persistence beneath uncertain in-flight work', () => {
  let signalListener: (() => void) | undefined;
  let closeCallback: ((error?: Error) => void) | undefined;
  let storeClosed = false;
  let exitCode = 0;
  const errors: unknown[] = [];
  registerGracefulShutdown(
    { close: (callback) => { closeCallback = callback; } },
    { close: () => { storeClosed = true; } },
    { once: (_signal, listener) => { signalListener = listener; } },
    { log: () => undefined, error: (_message, error) => { errors.push(error); } },
    (code) => { exitCode = code; },
  );
  signalListener?.();
  closeCallback?.(new Error('in-flight drain uncertain'));
  assert.equal(storeClosed, false);
  assert.equal(exitCode, 1);
  assert.equal(errors.length, 1);
});

test('store close retries only native capabilities whose close previously failed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-close-retry-'));
  let failBackupClose = true;
  const closeAttempts = { quarantine: 0, backup: 0, displaced: 0, staging: 0, store: 0 };
  const store = new RecursiveEarthStore({
    dataFile: path.join(root, 'recursive-earth-state.json'),
    backupRoot: root,
    nativePersistenceFactory: (paths) => ({
      ...createNativeStoreTestDependencies(paths),
      beforeCapabilityClose(name) {
        closeAttempts[name]++;
        if (name === 'backup' && failBackupClose) {
          failBackupClose = false;
          throw new Error('injected backup capability close failure');
        }
      },
    }),
  });
  try {
    assert.throws(() => store.close(), /close is incomplete/);
    assert.equal(store.isClosed(), true, 'store rejects new work after the first close attempt');
    assert.deepEqual(closeAttempts, { quarantine: 1, backup: 1, displaced: 1, staging: 1, store: 1 });
    store.close();
    assert.deepEqual(closeAttempts, { quarantine: 1, backup: 2, displaced: 1, staging: 1, store: 1 },
      'only the capability whose close failed is retried');
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('native startup promotion of a missing .last-good generation uses the shared store transaction journal', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-startup-last-good-journal-'));
  const dataFile = path.join(root, 'recursive-earth-state.json');
  const lastGoodFile = `${dataFile}.last-good`;
  const options = {
    dataFile,
    backupRoot: root,
    nativePersistenceFactory: (paths: Parameters<typeof createNativeStoreTestDependencies>[0]) =>
      createNativeStoreTestDependencies(paths),
  };
  const first = new RecursiveEarthStore(options);
  let second: RecursiveEarthStore | null = null;
  try {
    first.close();
    assert.equal(fs.existsSync(lastGoodFile), true);
    fs.unlinkSync(lastGoodFile);

    second = new RecursiveEarthStore(options);
    const primaryAfterRestart = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    const lastGoodAfterRestart = JSON.parse(fs.readFileSync(lastGoodFile, 'utf8'));
    assert.deepEqual(lastGoodAfterRestart, primaryAfterRestart,
      'startup must restore the missing shadow from the validated, migration-normalized primary generation');
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), false,
      'the coordinator journal must be durably removed after startup promotion');
    assert.equal(fs.readdirSync(root).some(name => name.startsWith('.re-store-stage-')), false,
      'successful startup promotion must not leave transaction stages behind');
  } finally {
    second?.close();
    first.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('native backup status snapshot reads primary and last-good through the shared snapshot gate', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-backup-status-snapshot-'));
  const store = new RecursiveEarthStore({
    dataFile: path.join(root, 'recursive-earth-state.json'),
    backupRoot: root,
    nativePersistenceFactory: (paths) => createNativeStoreTestDependencies(paths),
  });
  try {
    const snapshot = store.getBackupStatusSnapshot();
    assert.equal(snapshot.data_file_exists, true);
    assert.equal(snapshot.last_good_exists, true);
    assert.ok(snapshot.data_file_bytes > 0);
    assert.ok(snapshot.last_good_bytes > 0);
    assert.ok(Array.isArray(snapshot.backups));
    assert.ok(Array.isArray(snapshot.quarantined_files));
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('native store startup reconstructs authenticated encrypted import sessions after process restart', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-import-stage-startup-recovery-'));
  const secretName = 'RECURSIVE_EARTH_IMPORT_STAGING_SECRET';
  const previousSecret = process.env[secretName];
  process.env[secretName] = 'test-only-import-stage-authentication-secret-2026';
  const options = {
    dataFile: path.join(root, 'recursive-earth-state.json'),
    backupRoot: root,
    nativePersistenceFactory: (paths: Parameters<typeof createNativeStoreTestDependencies>[0]) =>
      createNativeStoreTestDependencies(paths),
  };
  let store: RecursiveEarthStore | undefined;
  let recoveredStore: RecursiveEarthStore | undefined;
  try {
    store = new RecursiveEarthStore(options);
    const internals = store as unknown as {
      state: unknown;
      nativeImportStagingDirectory: NonNullable<unknown>;
    };
    const stagingCapability = internals.nativeImportStagingDirectory as {
      assertPrivate(): void;
    };
    const bundle = createEncryptedBackupBundle({
      state: internals.state,
      passphrase: 'test encrypted backup recovery phrase',
    });
    const staged = decryptAndVerifyEncryptedBackupInIsolation({
      bundleInput: bundle,
      passphrase: 'test encrypted backup recovery phrase',
      stagingRootDir: path.join(root, 'staging'),
      stagingDirectoryCapability: stagingCapability as never,
      stageExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      validateState: (value: unknown): value is Record<string, unknown> =>
        Boolean(value && typeof value === 'object' && !Array.isArray(value)),
    });
    assert.equal(staged.ok, true, staged.error);
    assert.ok(staged.stageId);
    store.close();
    store = undefined;

    recoveredStore = new RecursiveEarthStore(options);
    const recovered = (recoveredStore as unknown as {
      stagedEncryptedImports: Map<string, {
        stageId: string;
        backupId: string;
        payloadSha256: string;
        preserveForRecovery?: boolean;
        preview: { verification: { valid_and_recoverable: boolean } };
      }>;
    }).stagedEncryptedImports.get(staged.stageId!);
    assert.ok(recovered, 'authenticated stage is reconstructed into the fresh store process');
    assert.equal(recovered.stageId, staged.stageId);
    assert.equal(recovered.backupId, bundle.backup_id);
    assert.equal(recovered.payloadSha256, staged.payloadSha256);
    assert.equal(recovered.preserveForRecovery, true);
    assert.equal(recovered.preview.verification.valid_and_recoverable, true);
  } finally {
    try { store?.close(); } catch { /* preserve test assertion */ }
    try { recoveredStore?.close(); } catch { /* preserve test assertion */ }
    if (previousSecret === undefined) delete process.env[secretName];
    else process.env[secretName] = previousSecret;
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('backup verification and status readers enter the shared consistent snapshot fences', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-backup-audit-snapshot-fence-'));
  const store = new RecursiveEarthStore({
    dataFile: path.join(root, 'recursive-earth-state.json'),
    backupRoot: root,
    nativePersistenceFactory: paths => createNativeStoreTestDependencies(paths),
  });
  try {
    const owner = (store as unknown as { state: { users: Array<{ role: string }> } }).state.users
      .find(user => user.role === 'owner') as never;
    const created = store.createManualBackup(owner);
    assert.equal(created.ok, true, created.error);

    const backupTransactions = (store as unknown as { nativeBackupTransactions: {
      runWithConsistentReadSnapshot<T>(read: () => T): T;
    } }).nativeBackupTransactions;
    let backupSnapshotCalls = 0;
    const originalBackupSnapshot = backupTransactions.runWithConsistentReadSnapshot.bind(backupTransactions);
    (backupTransactions as any).runWithConsistentReadSnapshot = <T>(read: () => T): T => {
      backupSnapshotCalls += 1;
      return originalBackupSnapshot(read);
    };
    const verified = store.verifyBackupById(created.backup!.id, owner);
    assert.equal(verified.ok, true, verified.error);
    assert.equal(backupSnapshotCalls, 2,
      'manifest/archive verification and the verification-metadata CAS read each use the shared backup snapshot fence');

    let storeSnapshotCalls = 0;
    const originalStoreSnapshot = store.runWithConsistentReadSnapshot.bind(store);
    (store as any).runWithConsistentReadSnapshot = <T>(read: () => T): T => {
      storeSnapshotCalls += 1;
      return originalStoreSnapshot(read);
    };
    const status = store.getBackupStatusSnapshot();
    assert.ok(status.backups.some(item => item.id === created.backup!.id));
    assert.equal(storeSnapshotCalls, 2,
      'backup manifests and quarantine metadata share the outer snapshot; the audit summary safely re-enters the same fence');
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
