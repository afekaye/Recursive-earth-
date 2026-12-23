import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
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
