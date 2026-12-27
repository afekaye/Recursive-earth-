import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadNativeReceiptDescriptorAddon } from '../server/receiptArchive/nativeAddonLoader.ts';
import { NativeStoreTransactionCoordinator } from '../server/nativeStoreTransactionCoordinator.ts';

const addon = loadNativeReceiptDescriptorAddon();

function waitForFile(file: string, timeoutMs = 10_000): void {
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + timeoutMs;
  while (!fs.existsSync(file) && Date.now() < deadline) Atomics.wait(signal, 0, 0, 5);
  assert.equal(fs.existsSync(file), true, `timed out waiting for ${file}`);
}

test('backup-domain writer waits behind the primary shared consistent-read fence', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-writer-root-'));
  const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-writer-backup-'));
  const markerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-writer-markers-'));
  const ready = path.join(markerRoot, 'child-ready');
  const done = path.join(markerRoot, 'child-done');
  const globalDirectory = addon.openTrusted(root);
  const coordinator = new NativeStoreTransactionCoordinator(globalDirectory);
  const childProgram = `
    import fs from 'node:fs';
    import { loadNativeReceiptDescriptorAddon } from './server/receiptArchive/nativeAddonLoader.ts';
    import { NativeStoreTransactionCoordinator } from './server/nativeStoreTransactionCoordinator.ts';
    const addon = loadNativeReceiptDescriptorAddon();
    const globalDirectory = addon.openTrusted(process.env.RE_TEST_GLOBAL);
    const backupDirectory = addon.openTrusted(process.env.RE_TEST_BACKUP);
    fs.writeFileSync(process.env.RE_TEST_READY, 'ready');
    new NativeStoreTransactionCoordinator(backupDirectory, undefined, globalDirectory).commit([
      { name: 'backup-payload.json', bytes: Buffer.from('committed') },
    ]);
    fs.writeFileSync(process.env.RE_TEST_DONE, 'done');
    backupDirectory.close();
    globalDirectory.close();
  `;
  let child: ReturnType<typeof spawn> | undefined;
  try {
    coordinator.runWithConsistentReadSnapshot(() => {
      child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childProgram], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          RE_TEST_GLOBAL: root,
          RE_TEST_MARKERS: markerRoot,
          RE_TEST_BACKUP: backupRoot,
          RE_TEST_READY: ready,
          RE_TEST_DONE: done,
        },
        stdio: 'ignore',
      });
      waitForFile(ready);
      const signal = new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(signal, 0, 0, 150);
      assert.equal(fs.existsSync(done), false, 'writer must not publish while the read snapshot owns the global fence');
    });
    assert.ok(child);
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child!.once('error', reject);
      child!.once('exit', (code, signal) => resolve({ code, signal }));
    });
    assert.equal(exit.code, 0, `child writer failed (signal=${exit.signal})`);
    assert.equal(fs.readFileSync(path.join(backupRoot, 'backup-payload.json'), 'utf8'), 'committed');
    assert.equal(fs.existsSync(done), true);
  } finally {
    if (child && child.exitCode === null) child.kill('SIGKILL');
    globalDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(backupRoot, { recursive: true, force: true });
    fs.rmSync(markerRoot, { recursive: true, force: true });
  }
});

test('uncertain backup-domain commit poisons and retains the global writer fence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-writer-poison-root-'));
  const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-writer-poison-backup-'));
  const globalDirectory = addon.openTrusted(root);
  const backupDirectory = addon.openTrusted(backupRoot);
  try {
    const coordinator = new NativeStoreTransactionCoordinator(
      backupDirectory,
      phase => { if (phase === 'after_intent_durable') throw new Error('simulated durable uncertainty'); },
      globalDirectory,
    );
    assert.throws(() => coordinator.commit([
      { name: 'backup-payload.json', bytes: Buffer.from('uncertain') },
    ]), /simulated durable uncertainty/);
    assert.throws(
      () => new NativeStoreTransactionCoordinator(globalDirectory).runWithConsistentReadSnapshot(() => 'must-not-read'),
      /poisoned pending fresh-process recovery/,
    );
  } finally {
    backupDirectory.close();
    globalDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(backupRoot, { recursive: true, force: true });
  }
});


test('shared writer scope re-enters secondary commits and rejects writers from read snapshots', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-root-'));
  const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-backup-'));
  const globalDirectory = addon.openTrusted(root);
  const backupDirectory = addon.openTrusted(backupRoot);
  try {
    const coordinator = new NativeStoreTransactionCoordinator(backupDirectory, undefined, globalDirectory);
    const value = coordinator.runWithSharedWriterScope(() => {
      coordinator.runWithSharedWriterScope(() => {
        coordinator.commit([{ name: 'nested.json', bytes: Buffer.from('nested') }]);
      });
      return 'committed';
    });
    assert.equal(value, 'committed');
    assert.equal(fs.readFileSync(path.join(backupRoot, 'nested.json'), 'utf8'), 'nested');
    assert.equal(coordinator.runWithConsistentReadSnapshot(() => 'readable'), 'readable');
    assert.throws(
      () => coordinator.runWithConsistentReadSnapshot(() => coordinator.runWithSharedWriterScope(() => 'forbidden')),
      /cannot enter a consistent-read snapshot/,
    );
  } finally {
    backupDirectory.close();
    globalDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(backupRoot, { recursive: true, force: true });
  }
});

test('uncertain shared writer scope poisons and retains the global fence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-uncertain-root-'));
  const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-uncertain-backup-'));
  const globalDirectory = addon.openTrusted(root);
  const backupDirectory = addon.openTrusted(backupRoot);
  try {
    const coordinator = new NativeStoreTransactionCoordinator(backupDirectory, undefined, globalDirectory);
    assert.throws(() => coordinator.runWithSharedWriterScope(scope => {
      scope.markUncertain();
      throw new Error('ambiguous cross-directory publication');
    }), /ambiguous cross-directory publication/);
    assert.throws(
      () => coordinator.runWithConsistentReadSnapshot(() => 'must-not-read'),
      /poisoned pending fresh-process recovery/,
    );
  } finally {
    backupDirectory.close();
    globalDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(backupRoot, { recursive: true, force: true });
  }
});

test('secondary shared writer scope fences a primary-domain writer in the opposite lock ordering', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-order-root-'));
  const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-order-backup-'));
  const markerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-order-markers-'));
  const ready = path.join(markerRoot, 'child-ready');
  const done = path.join(markerRoot, 'child-done');
  const globalDirectory = addon.openTrusted(root);
  const backupDirectory = addon.openTrusted(backupRoot);
  const coordinator = new NativeStoreTransactionCoordinator(backupDirectory, undefined, globalDirectory);
  let child: ReturnType<typeof spawn> | undefined;
  try {
    coordinator.runWithSharedWriterScope(() => {
      child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
        import fs from 'node:fs';
        import { loadNativeReceiptDescriptorAddon } from './server/receiptArchive/nativeAddonLoader.ts';
        import { NativeStoreTransactionCoordinator } from './server/nativeStoreTransactionCoordinator.ts';
        const addon = loadNativeReceiptDescriptorAddon();
        const primary = addon.openTrusted(process.env.RE_TEST_GLOBAL);
        fs.writeFileSync(process.env.RE_TEST_READY, 'ready');
        new NativeStoreTransactionCoordinator(primary).commit([
          { name: 'primary-payload.json', bytes: Buffer.from('committed') },
        ]);
        fs.writeFileSync(process.env.RE_TEST_DONE, 'done');
        primary.close();
      `], {
        cwd: process.cwd(),
        env: { ...process.env, RE_TEST_GLOBAL: root, RE_TEST_READY: ready, RE_TEST_DONE: done },
        stdio: 'ignore',
      });
      waitForFile(ready);
      const signal = new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(signal, 0, 0, 150);
      assert.equal(fs.existsSync(done), false, 'primary writer must wait while a secondary writer scope owns the global fence');
    });
    assert.ok(child);
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child!.once('error', reject);
      child!.once('exit', (code, signal) => resolve({ code, signal }));
    });
    assert.equal(exit.code, 0, `child primary writer failed (signal=${exit.signal})`);
    assert.equal(fs.readFileSync(path.join(root, 'primary-payload.json'), 'utf8'), 'committed');
    assert.equal(fs.existsSync(done), true);
  } finally {
    if (child && child.exitCode === null) child.kill('SIGKILL');
    backupDirectory.close();
    globalDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(backupRoot, { recursive: true, force: true });
    fs.rmSync(markerRoot, { recursive: true, force: true });
  }
});
