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

function waitForExit(child: ReturnType<typeof spawn>): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
}

test('shared writer scope fails closed and retains the lock after an unlock error', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-unlock-root-'));
  const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-unlock-backup-'));
  const globalDirectory = addon.openTrusted(root);
  const backupDirectory = addon.openTrusted(backupRoot);
  const failingFence = new Proxy(globalDirectory, {
    get(target, property) {
      if (property === 'unlock') {
        return () => { throw new Error('injected shared-fence unlock failure'); };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as typeof globalDirectory;
  try {
    const coordinator = new NativeStoreTransactionCoordinator(backupDirectory, undefined, failingFence);
    assert.throws(
      () => coordinator.runWithSharedWriterScope(() => 'must-not-escape'),
      /injected shared-fence unlock failure/,
    );
    assert.throws(
      () => coordinator.runWithSharedWriterScope(() => 'must-not-enter'),
      /poisoned pending fresh-process recovery/,
    );
  } finally {
    backupDirectory.close();
    // Closing the real capability is the explicit process-lifetime escape hatch
    // after the proxy has made unlock permanently fail.
    globalDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(backupRoot, { recursive: true, force: true });
  }
});

test('a successful shared writer scope releases the fence for its successor', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-successor-root-'));
  const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-successor-backup-'));
  const globalDirectory = addon.openTrusted(root);
  const backupDirectory = addon.openTrusted(backupRoot);
  const successorDirectory = addon.openTrusted(root);
  try {
    const scoped = new NativeStoreTransactionCoordinator(backupDirectory, undefined, globalDirectory);
    scoped.runWithSharedWriterScope(() => {
      scoped.commit([{ name: 'scope-proof.json', bytes: Buffer.from('scoped') }]);
    });
    // A distinct capability and coordinator must acquire the same inode lock;
    // this detects a lock accidentally retained after a successful scope.
    new NativeStoreTransactionCoordinator(successorDirectory).commit([
      { name: 'successor.json', bytes: Buffer.from('successor-progress') },
    ]);
    assert.equal(fs.readFileSync(path.join(root, 'successor.json'), 'utf8'), 'successor-progress');
  } finally {
    successorDirectory.close();
    backupDirectory.close();
    globalDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(backupRoot, { recursive: true, force: true });
  }
});

test('a fresh process can reacquire the shared writer fence after holder SIGKILL', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-sigkill-root-'));
  const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-sigkill-backup-'));
  const markerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-sigkill-markers-'));
  const held = path.join(markerRoot, 'held');
  const recovered = path.join(markerRoot, 'recovered');
  const holderProgram = `
    import fs from 'node:fs';
    import { loadNativeReceiptDescriptorAddon } from './server/receiptArchive/nativeAddonLoader.ts';
    import { NativeStoreTransactionCoordinator } from './server/nativeStoreTransactionCoordinator.ts';
    const addon = loadNativeReceiptDescriptorAddon();
    const globalDirectory = addon.openTrusted(process.env.RE_TEST_GLOBAL);
    const backupDirectory = addon.openTrusted(process.env.RE_TEST_BACKUP);
    const coordinator = new NativeStoreTransactionCoordinator(backupDirectory, undefined, globalDirectory);
    coordinator.runWithSharedWriterScope(() => {
      fs.writeFileSync(process.env.RE_TEST_HELD, 'held');
      const pause = new Int32Array(new SharedArrayBuffer(4));
      for (;;) Atomics.wait(pause, 0, 0, 60_000);
    });
  `;
  const recoveryProgram = `
    import fs from 'node:fs';
    import { loadNativeReceiptDescriptorAddon } from './server/receiptArchive/nativeAddonLoader.ts';
    import { NativeStoreTransactionCoordinator } from './server/nativeStoreTransactionCoordinator.ts';
    const addon = loadNativeReceiptDescriptorAddon();
    const globalDirectory = addon.openTrusted(process.env.RE_TEST_GLOBAL);
    const backupDirectory = addon.openTrusted(process.env.RE_TEST_BACKUP);
    try {
      new NativeStoreTransactionCoordinator(backupDirectory, undefined, globalDirectory)
        .runWithSharedWriterScope(() => fs.writeFileSync(process.env.RE_TEST_RECOVERED, 'recovered'));
    } finally {
      backupDirectory.close();
      globalDirectory.close();
    }
  `;
  let holder: ReturnType<typeof spawn> | undefined;
  try {
    holder = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', holderProgram], {
      cwd: process.cwd(),
      env: { ...process.env, RE_TEST_GLOBAL: root, RE_TEST_BACKUP: backupRoot, RE_TEST_HELD: held },
      stdio: 'ignore',
    });
    waitForFile(held);
    holder.kill('SIGKILL');
    const killed = await waitForExit(holder);
    assert.equal(killed.signal, 'SIGKILL', 'the lock holder must be terminated by SIGKILL');

    const recovery = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', recoveryProgram], {
      cwd: process.cwd(),
      env: { ...process.env, RE_TEST_GLOBAL: root, RE_TEST_BACKUP: backupRoot, RE_TEST_RECOVERED: recovered },
      stdio: 'ignore',
    });
    const recoveredExit = await waitForExit(recovery);
    assert.equal(recoveredExit.code, 0, `fresh-process fence reacquisition failed (signal=${recoveredExit.signal})`);
    assert.equal(fs.readFileSync(recovered, 'utf8'), 'recovered');
  } finally {
    if (holder && holder.exitCode === null) holder.kill('SIGKILL');
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(backupRoot, { recursive: true, force: true });
    fs.rmSync(markerRoot, { recursive: true, force: true });
  }
});

test('cross-domain read snapshots observe one generation while a shared writer publishes two domains', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-generation-root-'));
  const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-generation-backup-'));
  const quarantineRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-generation-quarantine-'));
  const markerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-shared-scope-generation-markers-'));
  const ready = path.join(markerRoot, 'ready');
  fs.writeFileSync(path.join(backupRoot, 'generation.json'), 'old');
  fs.writeFileSync(path.join(quarantineRoot, 'generation.json'), 'old');
  const globalDirectory = addon.openTrusted(root);
  const backupDirectory = addon.openTrusted(backupRoot);
  const quarantineDirectory = addon.openTrusted(quarantineRoot);
  const snapshotCoordinator = new NativeStoreTransactionCoordinator(globalDirectory);
  const writerProgram = `
    import fs from 'node:fs';
    import { loadNativeReceiptDescriptorAddon } from './server/receiptArchive/nativeAddonLoader.ts';
    import { NativeStoreTransactionCoordinator } from './server/nativeStoreTransactionCoordinator.ts';
    const addon = loadNativeReceiptDescriptorAddon();
    const globalDirectory = addon.openTrusted(process.env.RE_TEST_GLOBAL);
    const backupDirectory = addon.openTrusted(process.env.RE_TEST_BACKUP);
    const quarantineDirectory = addon.openTrusted(process.env.RE_TEST_QUARANTINE);
    try {
      const backup = new NativeStoreTransactionCoordinator(backupDirectory, undefined, globalDirectory);
      const quarantine = new NativeStoreTransactionCoordinator(quarantineDirectory, undefined, globalDirectory);
      fs.writeFileSync(process.env.RE_TEST_READY, 'ready');
      backup.runWithSharedWriterScope(() => {
        backup.commit([{ name: 'generation.json', bytes: Buffer.from('new') }]);
        quarantine.commit([{ name: 'generation.json', bytes: Buffer.from('new') }]);
      });
    } finally {
      quarantineDirectory.close();
      backupDirectory.close();
      globalDirectory.close();
    }
  `;
  let writer: ReturnType<typeof spawn> | undefined;
  try {
    snapshotCoordinator.runWithConsistentReadSnapshot(() => {
      writer = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', writerProgram], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          RE_TEST_GLOBAL: root,
          RE_TEST_BACKUP: backupRoot,
          RE_TEST_QUARANTINE: quarantineRoot,
          RE_TEST_READY: ready,
        },
        stdio: 'ignore',
      });
      waitForFile(ready);
      const pause = new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(pause, 0, 0, 150);
      assert.deepEqual([
        fs.readFileSync(path.join(backupRoot, 'generation.json'), 'utf8'),
        fs.readFileSync(path.join(quarantineRoot, 'generation.json'), 'utf8'),
      ], ['old', 'old']);
    });
    assert.ok(writer);
    const exit = await waitForExit(writer);
    assert.equal(exit.code, 0, `cross-domain writer failed (signal=${exit.signal})`);
    snapshotCoordinator.runWithConsistentReadSnapshot(() => {
      assert.deepEqual([
        fs.readFileSync(path.join(backupRoot, 'generation.json'), 'utf8'),
        fs.readFileSync(path.join(quarantineRoot, 'generation.json'), 'utf8'),
      ], ['new', 'new']);
    });
  } finally {
    if (writer && writer.exitCode === null) writer.kill('SIGKILL');
    quarantineDirectory.close();
    backupDirectory.close();
    globalDirectory.close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(backupRoot, { recursive: true, force: true });
    fs.rmSync(quarantineRoot, { recursive: true, force: true });
    fs.rmSync(markerRoot, { recursive: true, force: true });
  }
});
