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


test('store close retries only native capabilities whose close previously failed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-close-retry-'));
  let failBackupClose = true;
  let quarantineCloseCalls = 0;
  let backupCloseCalls = 0;
  let storeCloseCalls = 0;
  const store = new RecursiveEarthStore({
    dataFile: path.join(root, 'recursive-earth-state.json'),
    backupRoot: root,
    nativePersistenceFactory: (paths) => {
      const dependencies = createNativeStoreTestDependencies(paths);
      const wrap = (capability: typeof dependencies.storeDirectory, name: 'quarantine' | 'backup' | 'store') =>
        new Proxy(capability, {
          get(target, property) {
            if (property === 'close') return () => {
              if (name === 'quarantine') quarantineCloseCalls++;
              if (name === 'backup') {
                backupCloseCalls++;
                if (failBackupClose) {
                  failBackupClose = false;
                  throw new Error('injected backup capability close failure');
                }
              }
              if (name === 'store') storeCloseCalls++;
              return target.close();
            };
            const value = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      return {
        ...dependencies,
        quarantineDirectory: wrap(dependencies.quarantineDirectory, 'quarantine'),
        backupDirectory: wrap(dependencies.backupDirectory, 'backup'),
        storeDirectory: wrap(dependencies.storeDirectory, 'store'),
      };
    },
  });
  try {
    assert.throws(() => store.close(), /close is incomplete/);
    assert.equal(store.isClosed(), true, 'store rejects new work after the first close attempt');
    assert.equal(quarantineCloseCalls, 1);
    assert.equal(backupCloseCalls, 1);
    assert.equal(storeCloseCalls, 1, 'root close is attempted even when a child close fails');
    store.close();
    assert.equal(quarantineCloseCalls, 1, 'successfully closed quarantine is not closed twice');
    assert.equal(backupCloseCalls, 2, 'failed backup close is retried');
    assert.equal(storeCloseCalls, 1, 'successfully closed store root is not closed twice');
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('SIGTERM and SIGINT drain HTTP before closing persistence exactly once', () => {
  const events: string[] = [];
  const listeners: Partial<Record<'SIGTERM' | 'SIGINT', () => void>> = {};
  let closeCallback: ((error?: Error) => void) | undefined;
  let exitCode: number | undefined;
  const signals = {
    once(signal: 'SIGTERM' | 'SIGINT', listener: () => void) {
      listeners[signal] = listener;
    },
  };
  const server = {
    close(callback: (error?: Error) => void) {
      events.push('http-drain-start');
      closeCallback = callback;
    },
  };
  const persistence = {
    close() { events.push('store-close'); },
  };
  const logger = {
    log(message: string) { events.push(message.includes('drained') ? 'shutdown-complete' : 'shutdown-start'); },
    error() { events.push('shutdown-error'); },
  };
  registerGracefulShutdown(server, persistence, signals, logger, (code) => { exitCode = code; });
  listeners.SIGTERM?.();
  listeners.SIGINT?.();
  assert.deepEqual(events, ['shutdown-start', 'http-drain-start'], 'store remains open while HTTP requests drain');
  closeCallback?.();
  assert.deepEqual(events, ['shutdown-start', 'http-drain-start', 'store-close', 'shutdown-complete']);
  assert.equal(exitCode, undefined);
});


test('fresh RecursiveEarthStore process remains consistent after journal unlink before directory sync', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-store-unlink-fresh-process-'));
  const fixture = path.join(process.cwd(), 'tests/fixtures/recursiveEarthStoreRecoveryChild.ts');
  const run = (mode: 'crash-unlink' | 'recover') => spawnSync(
    'bun',
    ['run', fixture],
    { encoding: 'utf8', timeout: 10_000, env: { ...process.env, RE_STORE_RECOVERY_ROOT: root, RE_STORE_RECOVERY_MODE: mode } },
  );
  try {
    const crashed = run('crash-unlink');
    assert.equal(crashed.status, 87, `child must stop after journal unlink but before directory sync: ${crashed.stderr}`);
    assert.equal(fs.existsSync(path.join(root, 're-store-transaction.json')), false);
    const recovered = run('recover');
    assert.equal(recovered.status, 0, `fresh store must load the fully-published generation: ${recovered.stderr}`);
    assert.match(recovered.stdout, /fresh-store-recovery-ok/);
    const primary = fs.readFileSync(path.join(root, 'recursive-earth-state.json'));
    const lastGood = fs.readFileSync(path.join(root, 'recursive-earth-state.json.last-good'));
    assert.deepEqual(lastGood, primary);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
