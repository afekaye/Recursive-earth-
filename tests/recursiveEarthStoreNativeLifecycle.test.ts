import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { registerGracefulShutdown } from '../server/gracefulShutdown.ts';
import { RecursiveEarthStore } from '../server/store.ts';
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
    payloadSha256: string; expiresAtMs: number; preview: object;
  };
  const internals = store as unknown as {
    stagedEncryptedImports: Map<string, StageRecord>;
    pruneExpiredStagedImports(): void;
  };
  try {
    const stagedDir = fs.mkdtempSync(path.join(stagingRoot, 're-import-stage-owned-'));
    const nestedDir = path.join(stagedDir, 'nested');
    fs.mkdirSync(nestedDir, { mode: 0o700 });
    const stagedFilePath = path.join(stagedDir, 'decrypted-state.json');
    fs.writeFileSync(stagedFilePath, '{"safe":true}', { mode: 0o600 });
    fs.writeFileSync(path.join(stagedDir, '.staging-meta.json'), '{"owned":true}', { mode: 0o600 });
    fs.writeFileSync(path.join(nestedDir, 'nested.txt'), 'nested', { mode: 0o600 });
    internals.stagedEncryptedImports.set('stg_expired_native', {
      stageId: 'stg_expired_native', backupId: 'backup-test', stagedDir, stagedFilePath,
      payloadSha256: 'a'.repeat(64), expiresAtMs: Date.now() - 1, preview: {},
    });
    internals.pruneExpiredStagedImports();
    assert.equal(fs.existsSync(stagedDir), false, 'post-order pinned cleanup removes the staged directory tree');
    assert.equal(internals.stagedEncryptedImports.has('stg_expired_native'), false);

    const unsafeDir = fs.mkdtempSync(path.join(stagingRoot, 're-import-stage-unsafe-'));
    fs.symlinkSync('/etc/passwd', path.join(unsafeDir, 'unexpected-link'));
    internals.stagedEncryptedImports.set('stg_unsafe_native', {
      stageId: 'stg_unsafe_native', backupId: 'backup-test', stagedDir: unsafeDir,
      stagedFilePath: path.join(unsafeDir, 'missing.json'), payloadSha256: 'b'.repeat(64),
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

test('store close retries only native capabilities whose close previously failed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-close-retry-'));
  let failBackupClose = true;
  const closeAttempts = { quarantine: 0, backup: 0, staging: 0, store: 0 };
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
    assert.deepEqual(closeAttempts, { quarantine: 1, backup: 1, staging: 0, store: 1 });
    store.close();
    assert.deepEqual(closeAttempts, { quarantine: 1, backup: 2, staging: 0, store: 1 },
      'only the capability whose close failed is retried');
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
