import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const FLOCK = 'flock';
const LOCK_NAME = 'writer.lock';
async function tempRoot(prefix) { return fs.mkdtemp(path.join(os.tmpdir(), prefix)); }
function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
async function syncDir(dir) { const h = await fs.open(dir, 'r'); try { await h.sync(); } finally { await h.close(); } }
async function durableWrite(dir, name, bytes, beforeRename) {
  const tmp = path.join(dir, '.' + name + '.' + randomUUID() + '.tmp');
  const h = await fs.open(tmp, 'wx', 0o600);
  try { await h.writeFile(bytes); await h.sync(); } finally { await h.close(); }
  if (beforeRename) await beforeRename();
  await fs.rename(tmp, path.join(dir, name)); await syncDir(dir);
}
async function recover(root) {
  const dir = path.join(root, 'commits'); let names;
  try { names = (await fs.readdir(dir)).filter(n => /^\d{8}\.commit$/.test(n)).sort(); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  let tip = null;
  for (const name of names) {
    const marker = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'));
    const n = Number(name.slice(0, 8));
    if (marker.format_version !== 1 || marker.generation !== n) throw new Error('invalid commit marker');
    if (marker.parent_generation !== (tip?.generation ?? null)) throw new Error('broken or forked generation chain');
    const bytes = await fs.readFile(path.join(root, 'generations', name.slice(0, 8) + '.json'));
    if (digest(bytes) !== marker.state_sha256) throw new Error('generation digest mismatch');
    tip = { ...marker, state: JSON.parse(bytes.toString('utf8')) };
  }
  return tip;
}
async function commit(root, state, failpoint) {
  const gens = path.join(root, 'generations'), commits = path.join(root, 'commits');
  await fs.mkdir(gens, { recursive: true, mode: 0o700 }); await fs.mkdir(commits, { recursive: true, mode: 0o700 });
  const prior = await recover(root), generation = (prior?.generation ?? 0) + 1, id = String(generation).padStart(8, '0');
  const bytes = Buffer.from(JSON.stringify(state));
  await durableWrite(gens, id + '.json', bytes);
  if (failpoint === 'before-marker') process.exit(77);
  const marker = Buffer.from(JSON.stringify({ format_version: 1, generation, parent_generation: prior?.generation ?? null, state_sha256: digest(bytes) }));
  await durableWrite(commits, id + '.commit', marker, async () => { if (failpoint === 'marker-temp-before-rename') process.exit(77); });
  if (failpoint === 'after-marker') process.exit(77);
  await durableWrite(root, 'primary.json', bytes); await durableWrite(root, 'last-good.json', bytes);
  return generation;
}
async function init(root, state) {
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(root, 'generations'), { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(root, 'commits'), { recursive: true, mode: 0o700 });
  await commit(root, state);
}
function fingerprint(value) { return digest(Buffer.from(JSON.stringify(value))); }
async function acknowledge(root, txId, expectedReceiptDigest, expectedOutbox) {
  const tip = await recover(root); if (!tip) throw new Error('no authoritative generation');
  const state = structuredClone(tip.state);
  const receipt = state.offline_tx_receipts?.[txId], outbox = state.receipt_outbox?.[txId];
  const prior = state.receipt_acknowledgements?.[txId], outboxDigest = fingerprint(expectedOutbox);
  if (prior) return !outbox && receipt && fingerprint(receipt) === expectedReceiptDigest && prior.receipt_sha256 === expectedReceiptDigest && prior.outbox_sha256 === outboxDigest ? 'already_committed' : 'conflict';
  if (!receipt || fingerprint(receipt) !== expectedReceiptDigest) return 'conflict';
  if (!outbox || fingerprint(outbox) !== outboxDigest || outbox.receipt_sha256 !== expectedReceiptDigest) return 'conflict';
  state.receipt_acknowledgements ??= {};
  state.receipt_acknowledgements[txId] = { receipt_sha256: expectedReceiptDigest, outbox_sha256: fingerprint(outbox), archive_receipt_sha256: outbox.archive_receipt_sha256 };
  delete state.receipt_outbox[txId];
  await commit(root, state);
  return 'committed';
}
function fixture() {
  const receipt = { tx_id: 'tx-001', actor_id: 'owner-1', amount: 7, request_id: 'req-1', status: 'accepted' };
  const outbox = { tx_id: 'tx-001', receipt_sha256: fingerprint(receipt), archive_receipt_sha256: 'a'.repeat(64), attempt: 1 };
  return { receipt, outbox, state: { offline_tx_receipts: { 'tx-001': receipt }, receipt_outbox: { 'tx-001': outbox }, receipt_acknowledgements: {}, balance_fixture: { owner: 100 } } };
}
function spawnCli(args, command = process.execPath, prefix = []) {
  return new Promise((resolve, reject) => {
    const commandArgs = command === process.execPath ? [SELF, ...args] : [...prefix, process.execPath, SELF, ...args];
    const child = spawn(command, commandArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = ''; child.stdout.on('data', x => stdout += x); child.stderr.on('data', x => stderr += x);
    child.once('error', reject); child.once('exit', code => resolve({ code, stdout: stdout.trim(), stderr }));
  });
}
async function lockedAck(root, f) {
  const lock = path.join(root, LOCK_NAME);
  const r = await spawnCli(['--ack', root, 'tx-001', fingerprint(f.receipt), JSON.stringify(f.outbox)], FLOCK, ['-F', '-n', lock]);
  if (r.code === 1) return 'lock_busy';
  assert.equal(r.code, 0, r.stderr); return r.stdout;
}
async function crashRestore(root, state, point) {
  const r = await spawnCli(['--restore-crash', root, point, JSON.stringify(state)]);
  assert.equal(r.code, 77, r.stderr);
}
async function rm(root) { await fs.rm(root, { recursive: true, force: true }); }

if (process.argv[2] === '--ack') {
  const [, , , root, txId, receiptDigest, outboxJson] = process.argv;
  process.stdout.write(await acknowledge(root, txId, receiptDigest, JSON.parse(outboxJson)));
} else if (process.argv[2] === '--restore-crash') {
  const [, , , root, point, stateJson] = process.argv;
  await commit(root, JSON.parse(stateJson), point);
} else {
  test('receipt CAS rejects changed authoritative receipt without removing outbox', async t => {
    const root = await tempRoot('re-receipt-cas-'); t.after(() => rm(root)); const f = fixture(); await init(root, f.state);
    const changed = structuredClone(f.receipt); changed.actor_id = 'different-actor';
    await commit(root, { ...f.state, offline_tx_receipts: { 'tx-001': changed } });
    assert.equal(await acknowledge(root, 'tx-001', fingerprint(f.receipt), f.outbox), 'conflict');
    const s = (await recover(root)).state; assert.ok(s.receipt_outbox['tx-001']); assert.deepEqual(s.receipt_acknowledgements, {});
  });
  test('receipt CAS rejects changed outbox entry', async t => {
    const root = await tempRoot('re-outbox-cas-'); t.after(() => rm(root)); const f = fixture(); await init(root, f.state);
    const changed = { ...f.outbox, archive_receipt_sha256: 'b'.repeat(64) };
    await commit(root, { ...f.state, receipt_outbox: { 'tx-001': changed } });
    assert.equal(await acknowledge(root, 'tx-001', fingerprint(f.receipt), f.outbox), 'conflict');
    const s = (await recover(root)).state; assert.deepEqual(s.receipt_acknowledgements, {}); assert.deepEqual(s.receipt_outbox['tx-001'], changed);
  });
  test('exact duplicate acknowledgement is idempotent; altered evidence conflicts', async t => {
    const root = await tempRoot('re-duplicate-ack-'); t.after(() => rm(root)); const f = fixture(); await init(root, f.state);
    assert.equal(await acknowledge(root, 'tx-001', fingerprint(f.receipt), f.outbox), 'committed');
    const generation = (await recover(root)).generation;
    assert.equal(await acknowledge(root, 'tx-001', fingerprint(f.receipt), f.outbox), 'already_committed');
    assert.equal(await acknowledge(root, 'tx-001', fingerprint({ ...f.receipt, amount: 8 }), f.outbox), 'conflict');
    assert.equal((await recover(root)).generation, generation);
  });
  test('duplicate acknowledgement conflicts if authoritative receipt changed after original acknowledgement', async t => {
    const root = await tempRoot('re-mutated-duplicate-ack-'); t.after(() => rm(root)); const f = fixture(); await init(root, f.state);
    assert.equal(await acknowledge(root, 'tx-001', fingerprint(f.receipt), f.outbox), 'committed');
    const changed = { ...f.receipt, actor_id: 'substituted-actor' };
    const current = (await recover(root)).state;
    await commit(root, { ...current, offline_tx_receipts: { 'tx-001': changed } });
    assert.equal(await acknowledge(root, 'tx-001', fingerprint(f.receipt), f.outbox), 'conflict');
    assert.equal((await recover(root)).state.receipt_acknowledgements['tx-001'].receipt_sha256, fingerprint(f.receipt));
  });
  test('two independent competing acknowledgers yield one durable commit and one exact replay', async t => {
    const root = await tempRoot('re-competing-ack-'); t.after(() => rm(root)); const f = fixture(); await init(root, f.state);
    const outcomes = await Promise.all([lockedAck(root, f), lockedAck(root, f)]);
    assert.equal(outcomes.filter(x => x === 'committed').length, 1, JSON.stringify(outcomes));
    assert.equal(outcomes.filter(x => x === 'lock_busy').length, 1, JSON.stringify(outcomes));
    assert.equal(await lockedAck(root, f), 'already_committed');
    assert.equal((await recover(root)).generation, 2);
  });
  test('restore interrupted before marker keeps old state; after marker restores snapshot', async t => {
    const root = await tempRoot('re-restore-crash-'); t.after(() => rm(root)); const f = fixture(); await init(root, f.state);
    const backup = {
      offline_tx_receipts: { ...f.state.offline_tx_receipts, 'tx-002': { tx_id: 'tx-002', status: 'pending' } },
      receipt_outbox: { ...f.state.receipt_outbox, 'tx-002': { tx_id: 'tx-002', attempt: 0 } },
      receipt_acknowledgements: { 'tx-000': { receipt_sha256: 'c'.repeat(64), outbox_sha256: 'd'.repeat(64), archive_receipt_sha256: 'e'.repeat(64) } },
      balance_fixture: { owner: 100 },
    };
    await crashRestore(root, backup, 'before-marker'); let tip = await recover(root);
    assert.equal(tip.generation, 1); assert.deepEqual(tip.state, f.state);
    await crashRestore(root, backup, 'after-marker'); tip = await recover(root);
    assert.equal(tip.generation, 2); assert.deepEqual(tip.state, backup);
  });
  test('restore preserves pending receipts and acknowledged evidence as distinct states', async t => {
    const root = await tempRoot('re-restore-receipts-'); t.after(() => rm(root)); const f = fixture();
    const restored = structuredClone(f.state);
    restored.offline_tx_receipts['tx-002'] = { tx_id: 'tx-002', status: 'pending' };
    restored.receipt_outbox['tx-002'] = { tx_id: 'tx-002', attempt: 0 };
    restored.offline_tx_receipts['tx-000'] = { tx_id: 'tx-000', status: 'archived' };
    restored.receipt_acknowledgements['tx-000'] = { receipt_sha256: 'c'.repeat(64), outbox_sha256: 'd'.repeat(64), archive_receipt_sha256: 'e'.repeat(64) };
    await init(root, f.state); await commit(root, restored);
    const s = (await recover(root)).state;
    assert.ok(s.receipt_outbox['tx-002']); assert.ok(s.receipt_acknowledgements['tx-000']);
    assert.equal(s.receipt_outbox['tx-000'], undefined); assert.deepEqual(s.offline_tx_receipts, restored.offline_tx_receipts);
  });
  test('recovery fails closed for corrupt marker, missing committed generation, and digest mismatch', async t => {
    for (const mode of ['corrupt-marker', 'missing-generation', 'digest-mismatch']) {
      const root = await tempRoot('re-corrupt-evidence-');
      try {
        const f = fixture(); await init(root, f.state);
        const marker = path.join(root, 'commits', '00000001.commit'), generation = path.join(root, 'generations', '00000001.json');
        if (mode === 'corrupt-marker') await fs.writeFile(marker, '{not-json');
        if (mode === 'missing-generation') await fs.unlink(generation);
        if (mode === 'digest-mismatch') await fs.writeFile(generation, '{"tampered":true}');
        await assert.rejects(recover(root), undefined, mode + ' must fail closed');
      } finally { await rm(root); }
    }
  });
  test('orphan generation and incomplete temporary marker do not supersede committed tip', async t => {
    const root = await tempRoot('re-incomplete-evidence-'); t.after(() => rm(root)); const f = fixture(); await init(root, f.state);
    await fs.writeFile(path.join(root, 'generations', '00000002.json'), '{"uncommitted":true}');
    await fs.writeFile(path.join(root, 'commits', '.00000002.commit.partial'), '{"format_version":1');
    const tip = await recover(root); assert.equal(tip.generation, 1); assert.deepEqual(tip.state, f.state);
  });
}
