import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';

const DOMAINS = ['backups', 'audit', 'quarantine'] as const;
type Domain = typeof DOMAINS[number];

const childProgram = `
  import fs from 'node:fs';
  import { loadNativeReceiptDescriptorAddon } from './server/receiptArchive/nativeAddonLoader.ts';
  import { NativeStoreTransactionCoordinator } from './server/nativeStoreTransactionCoordinator.ts';
  const args = JSON.parse(process.argv[1]);
  const root = loadNativeReceiptDescriptorAddon().openTrusted(args.root);
  const participant = root.openChild(args.domain);
  const coordinator = new NativeStoreTransactionCoordinator(participant, undefined, root);
  try {
    if (args.mode === 'reader') {
      coordinator.runWithConsistentReadSnapshot(() => {
        fs.writeFileSync(args.ready, 'ready');
        const release = Buffer.alloc(1);
        fs.readSync(0, release, 0, 1, null);
      });
    } else {
      coordinator.commit([{
        name: 'writer-marker.json',
        bytes: Buffer.from(args.domain),
        expectedCurrentSha256: null,
      }]);
      fs.writeFileSync(args.done, 'done');
    }
  } finally {
    participant.close();
    root.close();
  }
`;

function startChild(args: Record<string, string>, stdio: ('pipe' | 'ignore')[]) {
  return spawn(process.execPath, [
    '--import', 'tsx', '--input-type=module', '-e', childProgram, JSON.stringify(args),
  ], { cwd: process.cwd(), stdio });
}

async function waitForFile(file: string, child: ReturnType<typeof spawn>): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!fs.existsSync(file)) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`child exited before ${file} appeared: code=${child.exitCode}, signal=${child.signalCode}`);
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${file}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function childExit(child: ReturnType<typeof spawn>): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', reject);
  });
}

function createFixture(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-backup-audit-quarantine-matrix-'));
  for (const domain of DOMAINS) fs.mkdirSync(path.join(root, domain), { mode: 0o700 });
  return root;
}

test('cross-process snapshot readers serialize every backup/audit/quarantine writer domain', async () => {
  for (const readerDomain of DOMAINS) {
    for (const writerDomain of DOMAINS) {
      const root = createFixture();
      const ready = path.join(root, 'reader-ready');
      const done = path.join(root, 'writer-done');
      const reader = startChild(
        { mode: 'reader', root, domain: readerDomain, ready, done },
        ['pipe', 'ignore', 'pipe'],
      );
      const readerExit = childExit(reader);
      let writer: ReturnType<typeof spawn> | undefined;
      try {
        await waitForFile(ready, reader);
        writer = startChild(
          { mode: 'writer', root, domain: writerDomain, ready, done },
          ['ignore', 'ignore', 'pipe'],
        );
        const writerExit = childExit(writer);
        await new Promise(resolve => setTimeout(resolve, 200));
        assert.equal(fs.existsSync(done), false,
          `writer in ${writerDomain} must wait while reader in ${readerDomain} owns the shared snapshot fence`);
        assert.ok(reader.stdin, 'reader child must expose its release pipe');
        reader.stdin.write(Buffer.from('x'));
        await waitForFile(done, writer);
        const [readerResult, writerResult] = await Promise.all([readerExit, writerExit]);
        assert.deepEqual(readerResult, { code: 0, signal: null });
        assert.deepEqual(writerResult, { code: 0, signal: null });
        assert.equal(fs.readFileSync(path.join(root, writerDomain, 'writer-marker.json'), 'utf8'), writerDomain);
      } finally {
        if (reader.exitCode === null && reader.signalCode === null) reader.kill('SIGKILL');
        if (writer && writer.exitCode === null && writer.signalCode === null) writer.kill('SIGKILL');
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test('a process crash releases a shared snapshot fence for a fresh cross-domain writer', async () => {
  const root = createFixture();
  const ready = path.join(root, 'crashed-reader-ready');
  const done = path.join(root, 'post-crash-writer-done');
  const reader = startChild(
    { mode: 'reader', root, domain: 'quarantine', ready, done },
    ['pipe', 'ignore', 'pipe'],
  );
  try {
    await waitForFile(ready, reader);
    const crashedExit = childExit(reader);
    reader.kill('SIGKILL');
    const crashed = await crashedExit;
    assert.equal(crashed.signal, 'SIGKILL');
    const writer = startChild(
      { mode: 'writer', root, domain: 'audit', ready, done },
      ['ignore', 'ignore', 'pipe'],
    );
    try {
      const writerResult = await childExit(writer);
      assert.deepEqual(writerResult, { code: 0, signal: null });
      assert.equal(fs.readFileSync(path.join(root, 'audit', 'writer-marker.json'), 'utf8'), 'audit');
    } finally {
      if (writer.exitCode === null && writer.signalCode === null) writer.kill('SIGKILL');
    }
  } finally {
    if (reader.exitCode === null && reader.signalCode === null) reader.kill('SIGKILL');
    fs.rmSync(root, { recursive: true, force: true });
  }
});
