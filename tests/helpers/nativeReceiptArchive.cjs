'use strict';

const { createHash, randomUUID } = require('node:crypto');

const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_SEGMENT_BYTES = 8 * 1024 * 1024;
const MAX_RECORD_BYTES = 64 * 1024;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,179}$/;
const RECEIPT_KEYS = ['txId', 'actorId', 'fingerprint', 'endpoint', 'method', 'baseRevision', 'committedAt', 'outcome'];

function sha256(value) { return createHash('sha256').update(value).digest('hex'); }
function assertName(name) {
  if (typeof name !== 'string' || !SAFE_NAME.test(name) || name === '.' || name === '..') throw new Error('archive_invalid_child_name');
}
function parseJson(source, code) {
  let value;
  try { value = JSON.parse(source); } catch { throw new Error(code); }
  let offset = 0;
  const whitespace = () => { while (offset < source.length && /[\u0009\u000a\u000d\u0020]/.test(source[offset])) offset++; };
  const parseString = () => {
    const start = offset;
    if (source[offset] !== '"') throw new Error(code);
    offset++;
    while (offset < source.length) {
      const ch = source[offset++];
      if (ch === '"') return JSON.parse(source.slice(start, offset));
      if (ch === '\\') offset++;
    }
    throw new Error(code);
  };
  const parseValue = depth => {
    if (depth > 64) throw new Error('json_nesting_too_deep');
    whitespace();
    const ch = source[offset];
    if (ch === '{') {
      offset++; whitespace(); const keys = new Set();
      if (source[offset] === '}') { offset++; return; }
      while (offset < source.length) {
        whitespace(); const key = parseString();
        if (keys.has(key)) throw new Error('archive_duplicate_json_key');
        keys.add(key); whitespace(); offset++; parseValue(depth + 1); whitespace();
        if (source[offset] === '}') { offset++; return; }
        offset++;
      }
      throw new Error(code);
    }
    if (ch === '[') {
      offset++; whitespace();
      if (source[offset] === ']') { offset++; return; }
      while (offset < source.length) {
        parseValue(depth + 1); whitespace();
        if (source[offset] === ']') { offset++; return; }
        offset++;
      }
      throw new Error(code);
    }
    if (ch === '"') { parseString(); return; }
    while (offset < source.length && !/[\u0009\u000a\u000d\u0020,\]}]/.test(source[offset])) offset++;
  };
  parseValue(0); whitespace();
  return value;
}
async function writeAll(file, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const count = await file.writeAsync(bytes.subarray(offset));
    if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length - offset) throw new Error('archive_write_no_progress');
    offset += count;
  }
}
async function readBounded(file, limit, code) {
  const chunks = [];
  let total = 0;
  while (true) {
    const chunk = await file.readAsync(Math.min(64 * 1024, limit + 1 - total));
    if (!chunk.length) break;
    total += chunk.length;
    if (total > limit) throw new Error(code);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}
async function closeQuietly(file) { if (file) { try { await file.closeAsync(); } catch {} } }
async function publishBytes(directory, targetName, bytes, noReplace) {
  assertName(targetName);
  const stagedName = '.stage-' + randomUUID() + '.tmp';
  const file = await directory.createExclusiveAsync(stagedName);
  try {
    await writeAll(file, bytes);
    await file.syncAsync();
  } finally { await file.closeAsync(); }
  try {
    await directory.publishAsync(stagedName, targetName, noReplace);
    await directory.syncAsync();
  } catch (error) {
    // A successful rename followed by failed directory fsync has an ambiguous durability result.
    // Never blindly remove the target; reconcile against the authoritative manifest.
    try { await directory.unlinkAsync(stagedName); } catch {}
    throw error;
  }
}
function validateManifest(value) {
  const keys = value && Object.keys(value);
  const v2 = value && value.version === 2 && keys.length === 3 && ['version','generation','segments'].every(k => Object.hasOwn(value,k));
  const v3 = value && value.version === 3 && keys.length === 4 && ['version','generation','segments','baseSegmentCount'].every(k => Object.hasOwn(value,k));
  if (!v2 && !v3) throw new Error('manifest_invalid_shape');
  if (!Number.isSafeInteger(value.generation) || value.generation < 0 || !Array.isArray(value.segments) ||
      value.segments.length > 20000 || (v3 && (!Number.isSafeInteger(value.baseSegmentCount) ||
      value.baseSegmentCount < 0 || value.baseSegmentCount > value.segments.length))) throw new Error('manifest_invalid_shape');
  const names = new Set();
  for (const ref of value.segments) {
    if (!ref || Object.keys(ref).length !== 2 || typeof ref.file !== 'string' || !SAFE_NAME.test(ref.file) ||
        typeof ref.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(ref.sha256) || names.has(ref.file)) {
      throw new Error('manifest_invalid_segment_reference');
    }
    names.add(ref.file);
  }
  return value;
}
function validateReceipt(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== RECEIPT_KEYS.length ||
      RECEIPT_KEYS.some(k => !Object.hasOwn(value,k)) ||
      RECEIPT_KEYS.some(k => k !== 'baseRevision' && typeof value[k] !== 'string') ||
      !value.txId || !value.actorId || !value.fingerprint || !value.endpoint || !value.method ||
      !Number.isSafeInteger(value.baseRevision) || value.baseRevision < 0 ||
      !Number.isFinite(Date.parse(value.committedAt)) || new Date(value.committedAt).toISOString() !== value.committedAt ||
      !value.outcome) throw new Error('segment_invalid_record');
  return value;
}
function identity(receipt) { return JSON.stringify([receipt.actorId, receipt.fingerprint, receipt.endpoint, receipt.method, receipt.baseRevision]); }

async function withNativeWriterLock(root, work, options = {}) {
  const token = randomUUID(), timeoutMs = options.timeoutMs ?? 5000, pollMs = options.pollMs ?? 20;
  const deadline = Date.now() + timeoutMs;
  let acquired = false, lock;
  try {
    while (!acquired) {
      try {
        await root.mkdirAsync('.receipt-writer.lock');
        acquired = true;
        lock = await root.openChildAsync('.receipt-writer.lock');
        const owner = await lock.createExclusiveAsync('owner.json');
        const bytes = Buffer.from(JSON.stringify({ token, pid: process.pid, acquiredAt: new Date().toISOString() }));
        try { await writeAll(owner, bytes); await owner.syncAsync(); } finally { await owner.closeAsync(); }
        await lock.syncAsync(); await root.syncAsync();
      } catch (error) {
        if (acquired) {
          if (lock) { try { await lock.unlinkAsync('owner.json'); } catch {} try { await lock.closeAsync(); } catch {} }
          try { await root.rmdirAsync('.receipt-writer.lock'); await root.syncAsync(); } catch {}
          acquired = false;
          throw error;
        }
        if (error.code !== 'EEXIST') throw error;
        if (Date.now() >= deadline) throw new Error('writer_lock_timeout_fail_closed');
        await new Promise(resolve => setTimeout(resolve, Math.min(pollMs, Math.max(1, deadline - Date.now()))));
      }
    }
    return await work();
  } finally {
    if (acquired) {
      try {
        const ownerFile = await lock.openReadAsync('owner.json');
        let owner;
        try { owner = JSON.parse((await readBounded(ownerFile, 4096, 'writer_lock_owner_too_large')).toString('utf8')); }
        finally { await ownerFile.closeAsync(); }
        if (owner.token !== token) throw new Error('writer_lock_ownership_changed_fail_closed');
        await lock.unlinkAsync('owner.json'); await lock.syncAsync(); await lock.closeAsync(); lock = undefined;
        await root.rmdirAsync('.receipt-writer.lock'); await root.syncAsync();
      } catch (error) { if (lock) await closeQuietly(lock); throw error; }
    }
  }
}

class NativeReceiptArchive {
  constructor(root) {
    if (!root || typeof root.openReadAsync !== 'function' || typeof root.createExclusiveAsync !== 'function' ||
        typeof root.publishAsync !== 'function') throw new Error('native_archive_capability_required');
    this.root = root; this.tail = Promise.resolve();
  }
  static async open(nativeAddon, absoluteTrustedRoot) {
    if (!nativeAddon || typeof nativeAddon.openTrustedAsync !== 'function') throw new Error('native_archive_addon_required');
    return new NativeReceiptArchive(await nativeAddon.openTrustedAsync(absoluteTrustedRoot));
  }
  async close() { await this.root.closeAsync(); }
  async serial(work) { const run = this.tail.then(work, work); this.tail = run.then(() => undefined, () => undefined); return run; }
  async loadManifest() {
    let file;
    try {
      file = await this.root.openReadAsync('manifest.json');
      return validateManifest(parseJson((await readBounded(file, MAX_MANIFEST_BYTES, 'manifest_too_large')).toString('utf8'), 'manifest_invalid_json'));
    } catch (error) {
      if (['manifest_too_large','manifest_invalid_json','manifest_invalid_shape','manifest_invalid_segment_reference','archive_duplicate_json_key'].includes(error.message)) throw error;
      throw new Error('manifest_missing_or_unreadable');
    } finally { await closeQuietly(file); }
  }
  async *iterateSegment(ref) {
    assertName(ref.file);
    let file; const hash = createHash('sha256'); let total = 0, pending = Buffer.alloc(0), records = 0;
    try {
      file = await this.root.openReadAsync(ref.file);
      while (true) {
        const chunk = await file.readAsync(64 * 1024);
        if (!chunk.length) break;
        total += chunk.length;
        if (total > MAX_SEGMENT_BYTES) throw new Error('segment_size_exceeded');
        hash.update(chunk);
        const data = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        let start = 0, newline = data.indexOf(0x0a);
        while (newline !== -1) {
          const rowBytes = data.subarray(start, newline);
          if (!rowBytes.length || rowBytes.length > MAX_RECORD_BYTES) throw new Error('segment_record_invalid');
          const row = validateReceipt(parseJson(rowBytes.toString('utf8'), 'segment_invalid_json'));
          if (++records > 10000) throw new Error('segment_record_count_exceeded');
          yield row; start = newline + 1; newline = data.indexOf(0x0a, start);
        }
        pending = Buffer.from(data.subarray(start));
        if (pending.length > MAX_RECORD_BYTES) throw new Error('segment_record_too_large');
      }
      if (pending.length) throw new Error('segment_incomplete_trailing_record');
    } catch (error) {
      if (error.message.startsWith('segment_') || error.message === 'archive_duplicate_json_key') throw error;
      throw new Error('referenced_segment_missing_or_unreadable');
    } finally { await closeQuietly(file); }
    if (hash.digest('hex') !== ref.sha256) throw new Error('segment_digest_mismatch');
  }
  async verify() {
    const manifest = await this.loadManifest(), ids = new Map();
    for (const ref of manifest.segments) for await (const row of this.iterateSegment(ref)) {
      const prior = ids.get(row.txId);
      if (prior !== undefined) {
        if (prior !== identity(row)) throw new Error('duplicate_id_identity_conflict');
        throw new Error('duplicate_id');
      }
      ids.set(row.txId, identity(row));
    }
    return manifest;
  }
  async lookup(txId) {
    const manifest = await this.verify(); let found;
    for (const ref of manifest.segments) for await (const row of this.iterateSegment(ref)) if (row.txId === txId) found = row;
    return found;
  }
  async append(receipt) {
    validateReceipt(receipt);
    const record = Buffer.from(JSON.stringify(receipt) + '\n');
    if (record.length > MAX_RECORD_BYTES) throw new Error('receipt_record_too_large');
    return this.serial(() => withNativeWriterLock(this.root, async () => {
      const prior = await this.lookup(receipt.txId);
      if (prior) { if (identity(prior) !== identity(receipt)) throw new Error('conflict_review'); return 'replayed'; }
      const manifest = await this.verify();
      const file = 'segment-' + String(manifest.generation + 1).padStart(8, '0') + '-' + randomUUID() + '.ndjson';
      await publishBytes(this.root, file, record, true);
      const next = { version: 3, generation: manifest.generation + 1,
        segments: [...manifest.segments, { file, sha256: sha256(record) }],
        baseSegmentCount: manifest.version === 3 ? manifest.baseSegmentCount : 0 };
      await publishBytes(this.root, 'manifest.json', Buffer.from(JSON.stringify(next)), false);
      return 'committed';
    }));
  }
}

module.exports = { NativeReceiptArchive, withNativeWriterLock, writeAll, readBounded, publishBytes, validateManifest, validateReceipt };
