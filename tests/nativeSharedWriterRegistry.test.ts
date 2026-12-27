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
