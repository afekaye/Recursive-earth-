import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const FLOCK = 'flock';

async function mkdirTemp(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}
async function fsyncDirectory(dir) {
  const handle = await fs.open(dir, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}
async function atomicDurableWrite(dir, finalName, bytes, beforeRename) {
  const tempName = '.' + finalName + '.' + process.pid + '.' + randomUUID() + '.tmp';
  const tempPath = path.join(dir, tempName);
  const finalPath = path.join(dir, finalName);
  const handle = await fs.open(tempPath, 'wx', 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  if (beforeRename) await beforeRename();
  await fs.rename(tempPath, finalPath);
  await fsyncDirectory(dir);
  return finalPath;
}
function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
async function readEpoch(root) {
  return JSON.parse(await fs.readFile(path.join(root, 'writer-epoch.json'), 'utf8')).epoch;
}
async function setEpoch(root, epoch) {
  await atomicDurableWrite(root, 'writer-epoch.json', JSON.stringify({ epoch }));
}
async function commitGeneration(root, state, options = {}) {
  const generations = path.join(root, 'generations');
  const commits = path.join(root, 'commits');
  await fs.mkdir(generations, { recursive: true, mode: 0o700 });
  await fs.mkdir(commits, { recursive: true, mode: 0o700 });
  const current = await recoverGeneration(root);
  const generation = (current ? current.generation : 0) + 1;
  const parentGeneration = current ? current.generation : null;
  const stateBytes = Buffer.from(JSON.stringify(state));
  const stateDigest = sha256(stateBytes);
  const id = String(generation).padStart(8, '0');
  await atomicDurableWrite(generations, id + '.json', stateBytes);
  if (options.failpoint === 'after-generation-before-marker') process.exit(77);

  const marker = {
    format_version: 1,
    generation,
    parent_generation: parentGeneration,
    state_sha256: stateDigest,
    committed_at: new Date().toISOString(),
  };
  const markerBytes = Buffer.from(JSON.stringify(marker));
  await atomicDurableWrite(commits, id + '.commit', markerBytes, async () => {
    if (options.failpoint === 'marker-temp-fsynced-before-rename') process.exit(77);
  });
  if (options.failpoint === 'after-marker-durable-before-mirror') process.exit(77);

  await atomicDurableWrite(root, 'primary.json', stateBytes);
  await atomicDurableWrite(root, 'last-good.json', stateBytes);
  return marker;
}
async function recoverGeneration(root) {
  const commitsDir = path.join(root, 'commits');
  let names;
  try {
    names = (await fs.readdir(commitsDir)).filter((n) => /^\d{8}\.commit$/.test(n)).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  let tip = null;
  for (const name of names) {
    const marker = JSON.parse(await fs.readFile(path.join(commitsDir, name), 'utf8'));
    const generation = Number(name.slice(0, 8));
    if (marker.format_version !== 1 || marker.generation !== generation) throw new Error('invalid commit marker: ' + name);
    if (marker.parent_generation !== (tip ? tip.generation : null)) throw new Error('broken or forked generation chain at ' + name);
    const stateBytes = await fs.readFile(path.join(root, 'generations', name.slice(0, 8) + '.json'));
    if (sha256(stateBytes) !== marker.state_sha256) throw new Error('generation digest mismatch: ' + name);
    tip = { ...marker, state: JSON.parse(stateBytes.toString('utf8')) };
  }
  return tip;
}
async function initializeRoot(root) {
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(root, 'generations'), { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(root, 'commits'), { recursive: true, mode: 0o700 });
  await setEpoch(root, 1);
  await commitGeneration(root, { value: 'base' });
}
async function commitWithEpoch(root, expectedEpoch, state) {
  if (await readEpoch(root) !== expectedEpoch) {
    const error = new Error('stale_writer_epoch');
    error.code = 'STALE_WRITER_EPOCH';
    throw error;
  }
  return commitGeneration(root, state);
}
function waitForText(child, expected) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(new Error('timed out waiting for ' + expected + '; output=' + output)), 5000);
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
      if (output.includes(expected)) { clearTimeout(timeout); resolve(output); }
    });
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
    child.once('exit', (code) => {
      if (!output.includes(expected)) {
        clearTimeout(timeout);
        reject(new Error('child exited ' + code + ' before ' + expected + '; output=' + output));
      }
    });
  });
}
function spawnLockHolder(lockPath) {
  // -F keeps flock in the exec'd process so killing the child also releases the lock.
  return spawn(FLOCK, ['-F', '-n', lockPath, process.execPath, SELF, '--hold-lock'], { stdio: ['ignore', 'pipe', 'pipe'] });
}
function waitForExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
    if (child.exitCode !== null || child.signalCode !== null) resolve();
  });
}
async function runCrashChild(root, failpoint, state) {
  const child = spawn(process.execPath, [SELF, '--crash-commit', root, failpoint, JSON.stringify(state)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  assert.equal(code, 77, 'expected injected crash exit 77; stderr=' + stderr);
}

if (process.argv[2] === '--hold-lock') {
  process.stdout.write('LOCK_HELD\n');
  setInterval(() => {}, 1000);
} else if (process.argv[2] === '--crash-commit') {
  const root = process.argv[3];
  const failpoint = process.argv[4];
  const serializedState = process.argv[5];
  await commitGeneration(root, JSON.parse(serializedState), { failpoint });
  process.exit(0);
} else {
  test('kernel lock excludes a second process and is released after owner death', async (t) => {
    if (process.platform !== 'linux' && process.platform !== 'darwin') {
      t.skip('flock harness currently qualifies Linux/macOS only');
      return;
    }
    const available = spawnSync(FLOCK, ['--version'], { encoding: 'utf8' });
    if (available.error) { t.skip('flock executable is unavailable in this environment'); return; }
    const root = await mkdirTemp('re-store-lock-');
    const lockPath = path.join(root, 'writer.lock');
    const owner = spawnLockHolder(lockPath);
    t.after(async () => {
      if (owner.exitCode === null) owner.kill('SIGKILL');
      await fs.rm(root, { recursive: true, force: true });
    });
    await waitForText(owner, 'LOCK_HELD');
    const contender = spawnSync(FLOCK, ['-n', lockPath, process.execPath, '-e', 'process.exit(0)'], { encoding: 'utf8' });
    assert.equal(contender.status, 1, 'second process unexpectedly acquired lock: ' + contender.stderr);
    owner.kill('SIGKILL');
    await waitForExit(owner);
    const successor = spawnSync(FLOCK, ['-n', lockPath, process.execPath, '-e', 'process.exit(0)'], { encoding: 'utf8' });
    assert.equal(successor.status, 0, 'lock was not released after owner death: ' + successor.stderr);
  });

  test('stale writer epoch is rejected before a generation can be committed', async (t) => {
    const root = await mkdirTemp('re-store-epoch-');
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await initializeRoot(root);
    const staleEpoch = await readEpoch(root);
    await setEpoch(root, staleEpoch + 1);
    await assert.rejects(commitWithEpoch(root, staleEpoch, { value: 'stale-write' }), (error) => error.code === 'STALE_WRITER_EPOCH');
    const recovered = await recoverGeneration(root);
    assert.equal(recovered.generation, 1);
    assert.deepEqual(recovered.state, { value: 'base' });
  });

  for (const failpoint of [
    'after-generation-before-marker',
    'marker-temp-fsynced-before-rename',
    'after-marker-durable-before-mirror',
  ]) {
    test('recovery honours commit-marker boundary: ' + failpoint, async (t) => {
      const root = await mkdirTemp('re-store-crash-');
      t.after(() => fs.rm(root, { recursive: true, force: true }));
      await initializeRoot(root);
      await runCrashChild(root, failpoint, { value: 'candidate', boundary: failpoint });
      const recovered = await recoverGeneration(root);
      if (failpoint === 'after-marker-durable-before-mirror') {
        assert.equal(recovered.generation, 2);
        assert.deepEqual(recovered.state, { value: 'candidate', boundary: failpoint });
      } else {
        assert.equal(recovered.generation, 1);
        assert.deepEqual(recovered.state, { value: 'base' });
      }
    });
  }
}
