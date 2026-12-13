'use strict';

// Test-only v2 snapshot contract. It is deliberately not connected to IPC or
// production archive callers. A live snapshot pins the manifest and every
// referenced segment by native file capability while holding a reader lease.
const { createHash, randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { NativeReceiptArchive, withNativeReadLease, validateManifest, validateReceipt } =
  require('./nativeReceiptArchive.cjs');
const { verifyUniqueTransactionIds } = require('./nativeReceiptExternalSort.cjs');

const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_SEGMENT_BYTES = 8 * 1024 * 1024;
const MAX_RECORD_BYTES = 64 * 1024;
const READ_CHUNK = 64 * 1024;

function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function identity(row) { return JSON.stringify([row.actorId, row.fingerprint, row.endpoint, row.method, row.baseRevision]); }

function parseJsonStrict(source, code) {
  let value;
  try { value = JSON.parse(source); } catch { throw new Error(code); }
  let offset = 0;
  const whitespace = () => {
    while (offset < source.length) {
      const ch = source[offset];
      if (ch !== ' ' && ch !== '\n' && ch !== '\r' && ch !== '\t') break;
      offset++;
    }
  };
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
        keys.add(key); whitespace();
        if (source[offset++] !== ':') throw new Error(code);
        parseValue(depth + 1); whitespace();
        if (source[offset] === '}') { offset++; return; }
        if (source[offset++] !== ',') throw new Error(code);
      }
      throw new Error(code);
    }
    if (ch === '[') {
      offset++; whitespace();
      if (source[offset] === ']') { offset++; return; }
      while (offset < source.length) {
        parseValue(depth + 1); whitespace();
        if (source[offset] === ']') { offset++; return; }
        if (source[offset++] !== ',') throw new Error(code);
      }
      throw new Error(code);
    }
    if (ch === '"') { parseString(); return; }
    while (offset < source.length) {
      const next = source[offset];
      if (next === ' ' || next === '\n' || next === '\r' || next === '\t' ||
          next === ',' || next === ']' || next === '}') break;
      offset++;
    }
    if (offset === 0) throw new Error(code);
  };
  parseValue(0); whitespace();
  if (offset !== source.length) throw new Error(code);
  return value;
}

async function readAtBounded(file, limit, errorCode) {
  const chunks = [];
  let offset = 0;
  while (true) {
    const capacity = Math.min(READ_CHUNK, limit + 1 - offset);
    if (capacity <= 0) throw new Error(errorCode);
    const chunk = await file.readAtAsync(offset, capacity);
    if (!chunk.length) break;
    offset += chunk.length;
    if (offset > limit) throw new Error(errorCode);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, offset);
}

async function* iteratePinnedSegment(root, name, file, expectedDigest) {
  await root.assertEntryIdentity(name, file);
  const hash = createHash('sha256');
  let offset = 0, pending = Buffer.alloc(0), records = 0;
  try {
    while (true) {
      const chunk = await file.readAtAsync(offset, READ_CHUNK);
      if (!chunk.length) break;
      offset += chunk.length;
      if (offset > MAX_SEGMENT_BYTES) throw new Error('segment_size_exceeded');
      hash.update(chunk);
      const data = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let start = 0, newline = data.indexOf(0x0a);
      while (newline !== -1) {
        const line = data.subarray(start, newline);
        if (!line.length || line.length > MAX_RECORD_BYTES) throw new Error('segment_record_invalid');
        const row = validateReceipt(parseJsonStrict(line.toString('utf8'), 'segment_invalid_json'));
        if (++records > 10000) throw new Error('segment_record_count_exceeded');
        yield row;
        start = newline + 1;
        newline = data.indexOf(0x0a, start);
      }
      pending = Buffer.from(data.subarray(start));
      if (pending.length > MAX_RECORD_BYTES) throw new Error('segment_record_too_large');
    }
    if (pending.length) throw new Error('segment_incomplete_trailing_record');
    if (hash.digest('hex') !== expectedDigest) throw new Error('segment_digest_mismatch');
    await root.assertEntryIdentity(name, file);
  } catch (error) {
    if (error.code === 'ESTALE' || error.code === 'ENOENT' || error.code === 'ELOOP') {
      throw new Error('snapshot_entry_identity_changed', { cause: error });
    }
    throw error;
  }
}

function acquireHeldReadLease(root) {
  let enteredResolve, enteredReject, releaseResolve;
  const entered = new Promise((resolve, reject) => { enteredResolve = resolve; enteredReject = reject; });
  const released = new Promise(resolve => { releaseResolve = resolve; });
  const task = withNativeReadLease(root, async () => {
    enteredResolve();
    await released;
  });
  task.catch(error => { enteredReject(error); });
  return entered.then(() => ({
    release: async () => { releaseResolve(); await task; }
  }));
}

async function verifyPinnedSnapshot(handle) {
  const { root, manifestFile, manifestBytes, manifest, segmentFiles } = handle;
  try {
    await root.assertEntryIdentity('manifest.json', manifestFile);
    const currentBytes = await readAtBounded(manifestFile, MAX_MANIFEST_BYTES, 'manifest_too_large');
    const currentDigest = sha256(currentBytes);
    if (currentDigest !== handle.manifestSha256 || !currentBytes.equals(manifestBytes)) {
      throw new Error('snapshot_manifest_changed');
    }
    const currentManifest = validateManifest(parseJsonStrict(currentBytes.toString('utf8'), 'manifest_invalid_json'));
    if (currentManifest.generation !== manifest.generation ||
        JSON.stringify(currentManifest.segments) !== JSON.stringify(manifest.segments)) {
      throw new Error('snapshot_manifest_changed');
    }
    if (segmentFiles.length !== manifest.segments.length) throw new Error('snapshot_segment_set_changed');
    const iterate = async function* () {
      for (let i = 0; i < segmentFiles.length; i++) {
        const ref = manifest.segments[i], file = segmentFiles[i];
        yield* iteratePinnedSegment(root, ref.file, file, ref.sha256);
      }
    };
    await verifyUniqueTransactionIds(root, iterate, identity);
    await root.assertEntryIdentity('manifest.json', manifestFile);
    return {
      version: 2,
      operation: 'archive.verify',
      result: 'verified',
      archiveId: handle.archiveId,
      generation: manifest.generation,
      manifestSha256: handle.manifestSha256,
      snapshotIdentitySha256: handle.snapshotIdentitySha256
    };
  } catch (error) {
    if (['ESTALE', 'ENOENT', 'ELOOP'].includes(error.code)) {
      throw new Error('snapshot_entry_identity_changed', { cause: error });
    }
    throw error;
  }
}

function createArchiveSnapshotV2({ native, rootPath, archiveId, ttlMs = 30000, clock = () => performance.now() }) {
  if (!native || typeof native.openTrustedAsync !== 'function') throw new Error('native_archive_addon_required');
  if (typeof archiveId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(archiveId)) throw new Error('archive_id_invalid');
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > 30000) throw new Error('snapshot_ttl_invalid');
  const handles = new Map();
  let stopped = false;

  async function closeHandle(handle) {
    if (handle.timer) clearTimeout(handle.timer);
    handles.delete(handle.snapshotId);
    for (const file of [...handle.segmentFiles, handle.manifestFile]) {
      try { await file.closeAsync(); } catch {}
    }
    try { await handle.lease.release(); } catch {}
    try { await handle.archive.close(); } catch {}
  }

  return {
    async describe() {
      if (stopped) throw new Error('snapshot_service_stopped');
      const archive = await NativeReceiptArchive.open(native, rootPath);
      let lease, manifestFile, segmentFiles = [];
      try {
        lease = await acquireHeldReadLease(archive.root);
        manifestFile = await archive.root.openReadAsync('manifest.json');
        await archive.root.assertEntryIdentity('manifest.json', manifestFile);
        const manifestBytes = await readAtBounded(manifestFile, MAX_MANIFEST_BYTES, 'manifest_too_large');
        const manifest = validateManifest(parseJsonStrict(manifestBytes.toString('utf8'), 'manifest_invalid_json'));
        for (const ref of manifest.segments) {
          const file = await archive.root.openReadAsync(ref.file);
          segmentFiles.push(file);
          await archive.root.assertEntryIdentity(ref.file, file);
        }
        const manifestSha256 = sha256(manifestBytes);
        const snapshotIdentitySha256 = sha256(Buffer.from(JSON.stringify({
          archiveId, generation: manifest.generation, manifestSha256,
          segments: manifest.segments.map(ref => [ref.file, ref.sha256])
        })));
        const handle = {
          snapshotId: randomUUID(), archiveId, archive, root: archive.root, lease,
          manifestFile, manifestBytes, manifest, segmentFiles, manifestSha256,
          snapshotIdentitySha256, deadline: clock() + ttlMs, timer: undefined
        };
        await verifyPinnedSnapshot(handle);
        handles.set(handle.snapshotId, handle);
        handle.timer = setTimeout(() => { closeHandle(handle).catch(() => {}); }, ttlMs);
        handle.timer.unref?.();
        return {
          version: 2, operation: 'archive.describe', snapshotId: handle.snapshotId,
          archiveId, generation: manifest.generation, manifestSha256,
          expiresAt: new Date(Date.now() + ttlMs).toISOString()
        };
      } catch (error) {
        for (const file of segmentFiles) { try { await file.closeAsync(); } catch {} }
        try { await manifestFile?.closeAsync(); } catch {}
        try { await lease?.release(); } catch {}
        try { await archive.close(); } catch {}
        throw error;
      }
    },

    async verify(request) {
      if (stopped) throw new Error('snapshot_service_stopped');
      const requestKeys = request && Object.keys(request).sort();
      if (!request || requestKeys.length !== 5 ||
          requestKeys.some((key, index) => key !== ['expectedGeneration', 'expectedManifestSha256', 'operation', 'snapshotId', 'version'][index]) ||
          request.version !== 2 || request.operation !== 'archive.verify' ||
          typeof request.snapshotId !== 'string' ||
          !Number.isSafeInteger(request.expectedGeneration) || request.expectedGeneration < 0 ||
          typeof request.expectedManifestSha256 !== 'string' ||
          !/^[a-f0-9]{64}$/.test(request.expectedManifestSha256)) {
        throw new Error('archive_verify_v2_request_invalid');
      }
      const handle = handles.get(request.snapshotId);
      if (!handle || clock() >= handle.deadline) {
        if (handle) await closeHandle(handle);
        throw new Error('snapshot_handle_expired_or_unknown');
      }
      if (request.expectedGeneration !== handle.manifest.generation ||
          request.expectedManifestSha256 !== handle.manifestSha256) {
        throw new Error('archive_verify_scope_mismatch');
      }
      let result;
      try { result = await verifyPinnedSnapshot(handle); }
      catch (error) { await closeHandle(handle); throw error; }
      // A v2 snapshot is single-use: the capability nonce is consumed for
      // this verification. Release pinned descriptors and its read lease now,
      // before the broker appends the terminal outcome under the writer fence.
      await closeHandle(handle);
      return {
        version: 2, operation: 'archive.verify', result: 'verified',
        archiveId: result.archiveId, generation: result.generation,
        manifestSha256: result.manifestSha256,
        snapshotIdentitySha256: result.snapshotIdentitySha256
      };
    },

    async stop() {
      stopped = true;
      for (const handle of [...handles.values()]) await closeHandle(handle);
    },
    get activeSnapshots() { return handles.size; }
  };
}

module.exports = { createArchiveSnapshotV2, parseJsonStrict, readAtBounded, verifyPinnedSnapshot };
