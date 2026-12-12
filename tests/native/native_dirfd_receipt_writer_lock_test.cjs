'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const addonPath = process.env.NATIVE_DIRFD_ADDON;
if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled addon');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-writer-lock-'));

const childSource = String.raw`
const { randomUUID } = require('node:crypto');
const native = require(process.argv[1]);
const root = process.argv[2];
const id = process.argv[3];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  const archive = await native.openTrustedAsync(root);
  const lockName = '.receipt-writer.lock';
  const deadline = Date.now() + 5000;
  for (;;) {
    try { await archive.mkdirAsync(lockName); break; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw new Error('native_writer_lock_timeout');
      await pause(5);
    }
  }

  const lock = await archive.openChildAsync(lockName);
  const token = randomUUID();
  const owner = await lock.createExclusiveAsync('owner.json');
  const ownerBytesToWrite = Buffer.from(JSON.stringify({ token, pid: process.pid, id }));
  let writeOffset = 0;
  while (writeOffset < ownerBytesToWrite.length) {
    const written = await owner.writeAsync(ownerBytesToWrite.subarray(writeOffset));
    if (!written) throw new Error('native_writer_lock_owner_write_no_progress');
    writeOffset += written;
  }
  await owner.syncAsync();
  await owner.closeAsync();
  await lock.syncAsync();
  await archive.syncAsync();

  process.stdout.write('start:' + id + '\n');
  await pause(120);

  const ownerRead = await lock.openReadAsync('owner.json');
  const ownerChunks = [];
  for (;;) {
    const chunk = await ownerRead.readAsync(1024);
    if (!chunk.length) break;
    ownerChunks.push(chunk);
  }
  await ownerRead.closeAsync();
  const current = JSON.parse(Buffer.concat(ownerChunks).toString('utf8'));
  if (current.token !== token || current.pid !== process.pid || current.id !== id) {
    throw new Error('native_writer_lock_ownership_changed');
  }

  await lock.unlinkAsync('owner.json');
  await lock.syncAsync();
  await lock.closeAsync();
  await archive.rmdirAsync(lockName);
  await archive.syncAsync();
  await archive.closeAsync();
  process.stdout.write('end:' + id + '\n');
})().catch(error => { console.error(error); process.exitCode = 1; });
`;

function runChild(id, events) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', childSource, addonPath, root, id], {
      stdio: ['ignore', 'pipe', 'inherit']
    });
    let output = '';
    let pending = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) if (line) events.push(line);
    });
    child.on('error', reject);
    child.on('close', code => {
      if (pending) events.push(pending);
      if (code !== 0) reject(new Error('writer child ' + id + ' exited ' + code + ': ' + output));
      else resolve();
    });
  });
}
(async () => {
  try {
    const events = [];
    await Promise.all([runChild('A', events), runChild('B', events)]);
    let active = 0;
    let maximumActive = 0;
    for (const event of events) {
      if (event.startsWith('start:')) {
        active++;
        maximumActive = Math.max(maximumActive, active);
        assert.equal(active, 1, 'native writer lock allowed overlapping processes');
      } else if (event.startsWith('end:')) {
        active--;
        assert.equal(active, 0, 'writer lock release had no matching active owner');
      } else {
        assert.fail('unexpected child event: ' + event);
      }
    }
    assert.equal(events.length, 4);
    assert.equal(maximumActive, 1);
    assert.equal(active, 0);
    process.stdout.write('PASS: native descriptor writer lock serialized two independent OS processes; token ownership verified and lock directory removed\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
