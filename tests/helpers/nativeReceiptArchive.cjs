'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');

const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_SEGMENT_BYTES = 8 * 1024 * 1024;
const MAX_RECORD_BYTES = 64 * 1024;
const { verifyUniqueTransactionIds } = require('./nativeReceiptExternalSort.cjs');
const { inspectOrphanArtifacts } = require('./nativeReceiptOrphanRecovery.cjs');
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
async function publishBytes(directory, targetName, bytes, noReplace, fault, kind = 'file') {
  assertName(targetName);
  const stagedName = '.stage-' + randomUUID() + '.tmp';
  let file;
  try {
    file = await directory.createExclusiveAsync(stagedName);
    await writeAll(file, bytes);
    await fault?.('after_' + kind + '_write');
    await file.syncAsync();
    await fault?.('after_' + kind + '_file_sync');
    await file.closeAsync();
    file = undefined;
    await fault?.('after_' + kind + '_close');
    await fault?.('before_' + kind + '_publish');
    await directory.publishAsync(stagedName, targetName, noReplace);
    await fault?.('after_' + kind + '_publish_before_directory_sync');
    await directory.syncAsync();
    await fault?.('after_' + kind + '_directory_sync');
  } catch (error) {
    await closeQuietly(file);
    // Never remove the final name after an ambiguous rename/fsync result.
    // The staging name is safe to remove; a successful rename has consumed it.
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

async function hashNamedFile(root, name) {
  const file = await root.openReadAsync(name);
  const hash = createHash('sha256');
  let total = 0;
  try {
    while (true) {
      const chunk = await file.readAsync(64 * 1024);
      if (!chunk.length) break;
      total += chunk.length;
      if (total > MAX_SEGMENT_BYTES) throw new Error('segment_size_exceeded');
      hash.update(chunk);
    }
    return hash.digest('hex');
  } finally { await closeQuietly(file); }
}
async function copyVerifiedSegment(sourceRoot, destinationRoot, ref, targetName, fault, kind) {
  let source, target;
  const stagedName = '.stage-' + randomUUID() + '.tmp';
  const hash = createHash('sha256');
  let total = 0;
  let published = false;
  try {
    source = await sourceRoot.openReadAsync(ref.file);
    await fault?.('after_' + kind + '_source_open');
    target = await destinationRoot.createExclusiveAsync(stagedName);
    while (true) {
      const chunk = await source.readAsync(64 * 1024);
      if (!chunk.length) break;
      total += chunk.length;
      if (total > MAX_SEGMENT_BYTES) throw new Error('segment_size_exceeded');
      hash.update(chunk);
      await writeAll(target, chunk);
      await fault?.('after_' + kind + '_write');
    }
    if (hash.digest('hex') !== ref.sha256) throw new Error('backup_segment_digest_mismatch');
    await target.syncAsync();
    await fault?.('after_' + kind + '_file_sync');
    await target.closeAsync(); target = undefined;
    await fault?.('after_' + kind + '_close');
    await fault?.('before_' + kind + '_publish');
    await destinationRoot.publishAsync(stagedName, targetName, true);
    published = true;
    await fault?.('after_' + kind + '_publish_before_directory_sync');
    await destinationRoot.syncAsync();
    await fault?.('after_' + kind + '_directory_sync');
  } catch (error) {
    await closeQuietly(target);
    if (!published) { try { await destinationRoot.unlinkAsync(stagedName); } catch {} }
    throw error;
  } finally { await closeQuietly(source); }
}

function currentProcessIdentity(pid) {
  const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  let stat;
  try { stat = readFileSync('/proc/' + pid + '/stat', 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error('reader_process_identity_unavailable', { cause: error });
  }
  const close = stat.lastIndexOf(')');
  if (close < 0) throw new Error('reader_process_identity_invalid');
  const fields = stat.slice(close + 2).trim().split(/\s+/);
  const state = fields[0], startTicks = fields[19];
  if (!/^\d+$/.test(startTicks || '')) throw new Error('reader_process_identity_invalid');
  return { bootId, state, startTicks };
}
async function ensureReaderDirectory(root) {
  try { await root.mkdirAsync('.receipt-readers'); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  return root.openChildAsync('.receipt-readers');
}
async function removeReaderLease(readers, leaseName) {
  const lease = await readers.openChildAsync(leaseName);
  try {
    await lease.unlinkAsync('owner.json');
    await lease.syncAsync();
  } finally { await lease.closeAsync(); }
  await readers.rmdirAsync(leaseName);
  await readers.syncAsync();
}
async function withNativeReadLease(root, work, options = {}) {
  const timeoutMs = options.timeoutMs ?? 5000, pollMs = options.pollMs ?? 20;
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const readers = await ensureReaderDirectory(root);
    const leaseName = 'reader-' + randomUUID();
    let leaseCreated = false, released = false;
    try {
      await readers.mkdirAsync(leaseName);
      leaseCreated = true;
      // Optional deterministic race hook used only by adversarial tests.
      await options.afterLeaseDirectoryCreate?.(leaseName);
      const lease = await readers.openChildAsync(leaseName);
      const identity = currentProcessIdentity(process.pid);
      // Publish owner.json atomically. A writer observing the lease directory
      // must see either ENOENT (initializing) or the complete durable owner
      // record, never a visible zero-length/partially-written JSON file.
      await publishBytes(lease, 'owner.json', Buffer.from(JSON.stringify({
        version: 1, token: randomUUID(), pid: process.pid,
        bootId: identity.bootId, startTicks: identity.startTicks
      })), true, async stage => {
        if (stage === 'after_reader_lease_owner_write') await options.afterLeaseOwnerStagedWrite?.(leaseName);
      }, 'reader_lease_owner');
      await lease.syncAsync();
      await lease.closeAsync();
      await readers.syncAsync();
      await root.syncAsync();

      let writerExists = false;
      try {
        const writer = await root.openChildAsync('.receipt-writer.lock');
        writerExists = true;
        await writer.closeAsync();
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (writerExists) {
        await removeReaderLease(readers, leaseName);
        await readers.closeAsync();
        released = true;
        if (Date.now() >= deadline) throw new Error('reader_lease_timeout_fail_closed');
        await new Promise(resolve => setTimeout(resolve, Math.min(pollMs, Math.max(1, deadline - Date.now()))));
        continue;
      }
      // The fully-written lease is visible before checking the writer marker.
      // A writer starting later must wait for this lease to drain.
      return await work();
    } finally {
      if (leaseCreated && !released) {
        try { await removeReaderLease(readers, leaseName); }
        finally { await readers.closeAsync(); }
        await root.syncAsync();
      } else if (!released) {
        await readers.closeAsync();
      }
    }
  }
}
async function waitForReadersEmpty(root, options = {}) {
  const timeoutMs = options.timeoutMs ?? 5000, pollMs = options.pollMs ?? 20;
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const readers = await ensureReaderDirectory(root);
    let names;
    try { names = await readers.listAsync(); }
    catch (error) { await readers.closeAsync(); throw error; }
    let active = false;
    const activeDetails = [];
    for (const name of names) {
      if (!/^reader-[a-f0-9-]{36}$/.test(name)) {
        await readers.closeAsync();
        throw new Error('reader_lease_entry_unrecognized_fail_closed');
      }
      let lease;
      try {
        try {
          lease = await readers.openChildAsync(name);
        } catch (error) {
          // The lease may have been removed after this directory snapshot.
          // Treat the stale listing as a transient observation and rescan.
          if (error.code !== 'ENOENT') throw error;
          active = true;
          activeDetails.push({ name, changing: true });
          continue;
        }
        let ownerFile;
        try {
          ownerFile = await lease.openReadAsync('owner.json');
        } catch (error) {
          // A reader publishes its lease directory before writing owner.json.
          // Until the owner record is durable, the directory is an active,
          // initializing lease—not an absent reader and not malformed evidence.
          if (error.code !== 'ENOENT') throw error;
          await lease.closeAsync();
          lease = undefined;
          active = true;
          activeDetails.push({ name, initializing: true });
          continue;
        }
        let owner;
        try { owner = JSON.parse((await readBounded(ownerFile, 4096, 'reader_lease_owner_invalid')).toString('utf8')); }
        finally { await ownerFile.closeAsync(); }
        if (!owner || owner.version !== 1 || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 ||
            typeof owner.token !== 'string' || !/^[a-f0-9-]{36}$/.test(owner.token) ||
            typeof owner.bootId !== 'string' || typeof owner.startTicks !== 'string' || !/^\d+$/.test(owner.startTicks)) {
          throw new Error('reader_lease_owner_invalid_fail_closed');
        }
        const observed = currentProcessIdentity(owner.pid);
        const stale = !observed || observed.bootId !== owner.bootId ||
          observed.startTicks !== owner.startTicks || observed.state === 'Z' || observed.state === 'X';
        await lease.closeAsync(); lease = undefined;
        if (stale && options.recoverStaleReaders === true) {
          await removeReaderLease(readers, name);
          await root.syncAsync();
        } else {
          active = true;
          activeDetails.push({ name, pid: owner.pid, state: observed?.state || 'missing',
            bootIdMatches: observed?.bootId === owner.bootId,
            startTicksMatch: observed?.startTicks === owner.startTicks, stale });
        }
      } catch (error) {
        if (lease) { try { await lease.closeAsync(); } catch {} }
        await readers.closeAsync();
        throw error;
      }
    }
    await readers.closeAsync();
    if (!active) return;
    if (Date.now() >= deadline) throw new Error('reader_lease_timeout_fail_closed:' + JSON.stringify(activeDetails));
    await new Promise(resolve => setTimeout(resolve, Math.min(pollMs, Math.max(1, deadline - Date.now()))));
  }
}

async function recoverStaleWriterLock(root) {
  // A separate atomic recovery marker serializes competing reapers. It is
  // deliberately never auto-reclaimed: if a reaper itself dies, fail closed
  // for manual review rather than risk removing a successor's writer lock.
  let recoveryLock;
  try { await root.mkdirAsync('.receipt-writer.recovery.lock'); }
  catch (error) { if (error.code === 'EEXIST') return false; throw error; }
  try {
    recoveryLock = await root.openChildAsync('.receipt-writer.recovery.lock');
    let lock;
    try { lock = await root.openChildAsync('.receipt-writer.lock'); }
    catch (error) { if (error.code === 'ENOENT') return true; throw error; }
    try {
      let ownerFile;
      try { ownerFile = await lock.openReadAsync('owner.json'); }
      catch (error) { if (error.code === 'ENOENT') return false; throw error; }
      let owner;
      try {
        const ownerBytes = await readBounded(ownerFile, 4096, 'writer_lock_owner_too_large');
        try { owner = JSON.parse(ownerBytes.toString('utf8')); }
        catch { return false; } // Owner file may still be in its atomic acquisition write.
      } finally { await ownerFile.closeAsync(); }
      if (!owner || owner.version !== 1 || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 ||
          typeof owner.token !== 'string' || !/^[a-f0-9-]{36}$/.test(owner.token) ||
          typeof owner.bootId !== 'string' || !/^[a-f0-9-]{36}$/.test(owner.bootId) ||
          typeof owner.startTicks !== 'string' || !/^\d+$/.test(owner.startTicks) ||
          typeof owner.acquiredAt !== 'string' || !Number.isFinite(Date.parse(owner.acquiredAt))) {
        throw new Error('writer_lock_owner_invalid_fail_closed');
      }
      const observed = currentProcessIdentity(owner.pid);
      const stale = !observed || observed.bootId !== owner.bootId ||
        observed.startTicks !== owner.startTicks || observed.state === 'Z' || observed.state === 'X';
      if (!stale) return false;

      // The recovery marker guarantees only one process can unlink/rmdir this
      // stale writer directory. The pinned lock handle and exact owner token
      // are re-read before mutation; no pathname-only cleanup is performed.
      const checkFile = await lock.openReadAsync('owner.json');
      let check;
      try { check = JSON.parse((await readBounded(checkFile, 4096, 'writer_lock_owner_too_large')).toString('utf8')); }
      finally { await checkFile.closeAsync(); }
      if (check.token !== owner.token || check.pid !== owner.pid ||
          check.bootId !== owner.bootId || check.startTicks !== owner.startTicks) {
        throw new Error('writer_lock_owner_changed_fail_closed');
      }
      await lock.unlinkAsync('owner.json');
      await lock.syncAsync();
      await lock.closeAsync(); lock = undefined;
      await root.rmdirAsync('.receipt-writer.lock');
      await root.syncAsync();
      return true;
    } finally { if (lock) await closeQuietly(lock); }
  } finally {
    if (recoveryLock) {
      await recoveryLock.closeAsync();
      await root.rmdirAsync('.receipt-writer.recovery.lock');
      await root.syncAsync();
    } else {
      try { await root.rmdirAsync('.receipt-writer.recovery.lock'); await root.syncAsync(); } catch {}
    }
  }
}
async function withNativeWriterLock(root, work, options = {}) {
  const token = randomUUID(), timeoutMs = options.timeoutMs ?? 5000, pollMs = options.pollMs ?? 20;
  const identity = currentProcessIdentity(process.pid);
  const deadline = Date.now() + timeoutMs;
  let acquired = false, lock;
  try {
    while (!acquired) {
      try {
        await root.mkdirAsync('.receipt-writer.lock');
        acquired = true;
        lock = await root.openChildAsync('.receipt-writer.lock');
        const owner = await lock.createExclusiveAsync('owner.json');
        const bytes = Buffer.from(JSON.stringify({ version: 1, token, pid: process.pid,
          bootId: identity.bootId, startTicks: identity.startTicks, acquiredAt: new Date().toISOString() }));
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
        if (options.recoverStaleWriter !== false) {
          try { if (await recoverStaleWriterLock(root)) continue; }
          catch (recoveryError) {
            if (recoveryError.code === 'ENOENT') continue;
            throw recoveryError;
          }
        }
        if (Date.now() >= deadline) throw new Error('writer_lock_timeout_fail_closed');
        await new Promise(resolve => setTimeout(resolve, Math.min(pollMs, Math.max(1, deadline - Date.now()))));
      }
    }
    await waitForReadersEmpty(root, options);
    return await work();
  } finally {
    if (acquired) {
      try {
        const ownerFile = await lock.openReadAsync('owner.json');
        let owner;
        try { owner = JSON.parse((await readBounded(ownerFile, 4096, 'writer_lock_owner_too_large')).toString('utf8')); }
        finally { await ownerFile.closeAsync(); }
        if (owner.version !== 1 || owner.token !== token || owner.pid !== process.pid ||
            owner.bootId !== identity.bootId || owner.startTicks !== identity.startTicks) {
          throw new Error('writer_lock_ownership_changed_fail_closed');
        }
        await lock.unlinkAsync('owner.json'); await lock.syncAsync(); await lock.closeAsync(); lock = undefined;
        await root.rmdirAsync('.receipt-writer.lock'); await root.syncAsync();
      } catch (error) { if (lock) await closeQuietly(lock); throw error; }
    }
  }
}

class NativeReceiptArchive {
  constructor(root, options = {}) {
    if (!root || typeof root.openReadAsync !== 'function' || typeof root.createExclusiveAsync !== 'function' ||
        typeof root.publishAsync !== 'function') throw new Error('native_archive_capability_required');
    this.root = root; this.tail = Promise.resolve(); this.fault = options.fault;
  }
  static async open(nativeAddon, absoluteTrustedRoot, options = {}) {
    if (!nativeAddon || typeof nativeAddon.openTrustedAsync !== 'function') throw new Error('native_archive_addon_required');
    const root = await nativeAddon.openTrustedAsync(absoluteTrustedRoot);
    try {
      if (typeof root.assertPrivate !== 'function') throw new Error('native_private_root_validation_required');
      root.assertPrivate();
    } catch (error) {
      try { await root.closeAsync(); } catch {}
      throw error;
    }
    return new NativeReceiptArchive(root, options);
  }
  async exportBackup(destinationRoot) {
    if (destinationRoot === this.root) throw new Error('backup_destination_must_be_distinct_capability');
    return withNativeReadLease(this.root, () => this.exportBackupUnderLease(destinationRoot));
  }
  async exportBackupUnderLease(destinationRoot) {
    if (!destinationRoot || typeof destinationRoot.openReadAsync !== 'function') throw new Error('backup_destination_capability_required');
    const manifest = await this.verifyUnlocked();
    let existing;
    try {
      existing = await destinationRoot.openReadAsync('manifest.json');
      await closeQuietly(existing);
      throw new Error('backup_destination_already_published');
    } catch (error) {
      if (error.message === 'backup_destination_already_published') throw error;
      if (error.code !== 'ENOENT') throw error;
    }
    const backupId = randomUUID();
    const refs = [];
    for (let i = 0; i < manifest.segments.length; i++) {
      const sourceRef = manifest.segments[i];
      const targetName = 'backup-' + backupId + '-' + String(i).padStart(8, '0') + '.ndjson';
      await copyVerifiedSegment(this.root, destinationRoot, sourceRef, targetName, this.fault, 'backup_segment');
      refs.push({ file: targetName, sha256: sourceRef.sha256 });
    }
    const backupManifest = manifest.version === 3
      ? { ...manifest, segments: refs }
      : { ...manifest, segments: refs };
    try {
      await publishBytes(destinationRoot, 'manifest.json', Buffer.from(JSON.stringify(backupManifest)), true, this.fault, 'backup_manifest');
    } catch (error) {
      // A rename may have published the backup manifest before directory sync/ack failed.
      // Reconcile only if the complete manifest and every referenced segment verify, then sync again.
      try {
        const observed = await new NativeReceiptArchive(destinationRoot).verifyUnlocked();
        if (JSON.stringify(observed) === JSON.stringify(backupManifest)) {
          await destinationRoot.syncAsync();
          const confirmed = await new NativeReceiptArchive(destinationRoot).verifyUnlocked();
          if (JSON.stringify(confirmed) === JSON.stringify(backupManifest)) return backupManifest;
        }
      } catch {}
      throw error;
    }
    const backup = new NativeReceiptArchive(destinationRoot);
    await backup.verifyUnlocked();
    return backupManifest;
  }
  async restoreBackup(sourceRoot) {
    if (sourceRoot === this.root) throw new Error('restore_source_must_be_distinct_capability');
    return withNativeReadLease(sourceRoot, () => this.restoreBackupUnderLease(sourceRoot));
  }
  async restoreBackupUnderLease(sourceRoot) {
    if (!sourceRoot || typeof sourceRoot.openReadAsync !== 'function') throw new Error('backup_source_capability_required');
    const sourceArchive = new NativeReceiptArchive(sourceRoot);
    const backupManifest = await sourceArchive.verifyUnlocked();
    return withNativeWriterLock(this.root, async () => {
      let current;
      try { current = await this.verifyUnlocked(); }
      catch (error) {
        if (error.message !== 'manifest_missing_or_unreadable') throw error;
        const names = await this.root.listAsync();
        for (const name of names) {
          if (name === '.receipt-writer.lock') continue;
          if (name === '.receipt-readers') {
            const readers = await this.root.openChildAsync(name);
            let activeReaders;
            try {
              readers.assertPrivate();
              activeReaders = await readers.listAsync();
            } finally { await readers.closeAsync(); }
            if (activeReaders.length !== 0) throw error;
            continue;
          }
          const expected = backupManifest.segments.find(ref => ref.file === name);
          if (!expected) throw error;
          if (await hashNamedFile(this.root, name) !== expected.sha256) throw new Error('restore_segment_name_collision');
        }
      }
      if (current && backupManifest.generation < current.generation) throw new Error('stale_backup_restore_rejected');
      if (current && backupManifest.generation === current.generation &&
          sha256(Buffer.from(JSON.stringify(backupManifest))) !== sha256(Buffer.from(JSON.stringify(current)))) {
        throw new Error('same_generation_backup_conflict');
      }
      for (const ref of backupManifest.segments) {
        let existingDigest;
        try { existingDigest = await hashNamedFile(this.root, ref.file); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (existingDigest !== undefined) {
          if (existingDigest !== ref.sha256) throw new Error('restore_segment_name_collision');
          continue;
        }
        await copyVerifiedSegment(sourceRoot, this.root, ref, ref.file, this.fault, 'restore_segment');
      }
      // Manifest remains the final commit authority.
      try {
        await publishBytes(this.root, 'manifest.json', Buffer.from(JSON.stringify(backupManifest)), false, this.fault, 'restore_manifest');
      } catch (error) {
        // If publication happened but acknowledgement/sync failed, verify the exact intended
        // manifest and all its segments before retrying directory sync and reporting success.
        try {
          const observed = await this.verifyUnlocked();
          if (JSON.stringify(observed) === JSON.stringify(backupManifest)) {
            await this.root.syncAsync();
            const confirmed = await this.verifyUnlocked();
            if (JSON.stringify(confirmed) === JSON.stringify(backupManifest)) return backupManifest;
          }
        } catch {}
        throw error;
      }
      await this.verifyUnlocked();
      return backupManifest;
    });
  }
  async compact() {
    return withNativeWriterLock(this.root, async () => {
      const manifest = await this.verifyUnlocked();
      const runId = randomUUID();
      const stagedRefs = [];
      let records = [];
      let bytes = 0;
      const flush = async () => {
        if (!records.length) return;
        const index = stagedRefs.length;
        const fileName = 'compact-' + String(manifest.generation + 1).padStart(8, '0') + '-' +
          runId + '-' + String(index).padStart(8, '0') + '.ndjson';
        const tempName = '.stage-' + randomUUID() + '.tmp';
        const output = await this.root.createExclusiveAsync(tempName);
        const hash = createHash('sha256');
        let published = false;
        try {
          for (const record of records) {
            hash.update(record);
            await writeAll(output, record);
            await this.fault?.('after_compact_segment_write');
          }
          await output.syncAsync();
          await this.fault?.('after_compact_segment_file_sync');
          await output.closeAsync();
          await this.fault?.('after_compact_segment_close');
          await this.fault?.('before_compact_segment_publish');
          await this.root.publishAsync(tempName, fileName, true);
          published = true;
          await this.fault?.('after_compact_segment_publish_before_directory_sync');
        } catch (error) {
          await closeQuietly(output);
          if (!published) { try { await this.root.unlinkAsync(tempName); } catch {} }
          throw error;
        }
        stagedRefs.push({ file: fileName, sha256: hash.digest('hex') });
        records = []; bytes = 0;
      };
      for (const ref of manifest.segments) {
        for await (const row of this.iterateSegment(ref)) {
          const record = Buffer.from(JSON.stringify(row) + '\n');
          if (record.length > MAX_SEGMENT_BYTES) throw new Error('compacted_record_exceeds_segment_limit');
          if (records.length && (records.length >= 10000 || bytes + record.length > MAX_SEGMENT_BYTES)) await flush();
          records.push(record); bytes += record.length;
        }
      }
      await flush();
      if (stagedRefs.length) {
        await this.root.syncAsync();
        await this.fault?.('after_compact_segments_directory_sync');
      }
      const next = { version: 3, generation: manifest.generation + 1,
        segments: stagedRefs, baseSegmentCount: stagedRefs.length };
      try {
        await publishBytes(this.root, 'manifest.json', Buffer.from(JSON.stringify(next)), false, this.fault, 'compact_manifest');
      } catch (error) {
        // Manifest publication is the commit point. Reconcile uncertain acknowledgement by
        // verifying the exact candidate and syncing the pinned directory again.
        try {
          const observed = await this.verifyUnlocked();
          if (JSON.stringify(observed) === JSON.stringify(next)) {
            await this.root.syncAsync();
            const confirmed = await this.verifyUnlocked();
            if (JSON.stringify(confirmed) === JSON.stringify(next)) return next;
          }
        } catch {}
        throw error;
      }
      await this.verifyUnlocked();
      // Old segments are intentionally retained. A separate reconciliation pass must prove
      // they are unreferenced before descriptor-relative unlink is allowed.
      return next;
    });
  }
  async inspectOrphans() {
    return withNativeWriterLock(this.root, async () => {
      await this.fault?.('before_orphan_inventory_verify');
      const manifest = await this.verifyUnlocked();
      await this.fault?.('after_orphan_inventory_verify');
      const report = await inspectOrphanArtifacts(this.root, manifest, this.fault);
      await this.fault?.('before_orphan_inventory_manifest_recheck');
      const confirmed = await this.loadManifest();
      await this.fault?.('after_orphan_inventory_manifest_recheck');
      if (JSON.stringify(confirmed) !== JSON.stringify(manifest)) {
        throw new Error('orphan_inventory_manifest_changed');
      }
      return report;
    });
  }
  async recoverAbandonedVerifyWorkspaces(options = {}) {
    this.root.assertPrivate();
    return withNativeWriterLock(this.root, async () => {
      this.root.assertPrivate();
      // Verify the authoritative manifest before treating any verifier workspace as disposable.
      await this.verifyUnlocked();
      const candidates = (await this.root.listAsync()).filter(name =>
        /^\.verify-work-[a-f0-9-]{36}$/.test(name)
      );
      const recovered = [];
      for (const name of candidates) {
        const workspace = await this.root.openChildAsync(name);
        workspace.assertPrivate();
        let removed = 0;
        try {
          const entries = await workspace.listAsync();
          for (const entry of entries) {
            if (!/^verify-run-[a-f0-9-]{36}\.tmp$/.test(entry)) {
              throw new Error('verify_workspace_unexpected_entry_fail_closed');
            }
            const file = await workspace.openReadAsync(entry);
            await file.closeAsync();
            await workspace.unlinkAsync(entry);
            removed++;
          }
          if (removed) await workspace.syncAsync();
        } finally { await workspace.closeAsync(); }
        await this.root.rmdirAsync(name);
        await this.root.syncAsync();
        recovered.push(name);
      }
      return recovered;
    }, { ...options, recoverStaleReaders: true });
  }
  async cleanupStagingOrphans(options = {}) {
    this.root.assertPrivate();
    return withNativeWriterLock(this.root, async () => {
      this.root.assertPrivate();
      await this.verifyUnlocked();
      const candidates = (await this.root.listAsync()).filter(name =>
        /^\.stage-[a-f0-9-]{36}\.tmp$/.test(name)
      );
      const removed = [];
      for (const name of candidates) {
        // Only unlink a regular file that can be opened through the pinned
        // capability. Private service-UID root plus the writer lock excludes
        // untrusted-UID replacement during this scoped cleanup operation.
        const file = await this.root.openReadAsync(name);
        await file.closeAsync();
        await this.root.unlinkAsync(name);
        removed.push(name);
      }
      if (removed.length) await this.root.syncAsync();
      return removed;
    }, options);
  }
  async close() { await this.root.closeAsync(); }
  async serial(work) { const run = this.tail.then(work, work); this.tail = run.then(() => undefined, () => undefined); return run; }
  async loadManifest() {
    let file;
    try {
      await this.fault?.('before_manifest_open');
      file = await this.root.openReadAsync('manifest.json');
      await this.fault?.('after_manifest_open');
      const manifestBytes = await readBounded(file, MAX_MANIFEST_BYTES, 'manifest_too_large');
      await this.fault?.('after_manifest_read');
      return validateManifest(parseJson(manifestBytes.toString('utf8'), 'manifest_invalid_json'));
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
        await this.fault?.('before_segment_read');
        const chunk = await file.readAsync(64 * 1024);
        await this.fault?.('after_segment_read');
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
    return withNativeReadLease(this.root, () => this.verifyUnlocked());
  }
  async verifyUnlocked() {
    const manifest = await this.loadManifest();
    await verifyUniqueTransactionIds(
      this.root,
      async function* () {
        for (const ref of manifest.segments) yield* this.iterateSegment(ref);
      }.bind(this),
      identity,
      this.fault
    );
    return manifest;
  }
  async lookup(txId) {
    return withNativeReadLease(this.root, () => this.lookupUnlocked(txId));
  }
  async lookupUnlocked(txId) {
    const manifest = await this.verifyUnlocked(); let found;
    for (const ref of manifest.segments) for await (const row of this.iterateSegment(ref)) if (row.txId === txId) found = row;
    return found;
  }
  async append(receipt) {
    validateReceipt(receipt);
    const record = Buffer.from(JSON.stringify(receipt) + '\n');
    if (record.length > MAX_RECORD_BYTES) throw new Error('receipt_record_too_large');
    return this.serial(() => withNativeWriterLock(this.root, async () => {
      const prior = await this.lookupUnlocked(receipt.txId);
      if (prior) { if (identity(prior) !== identity(receipt)) throw new Error('conflict_review'); return 'replayed'; }
      const manifest = await this.verifyUnlocked();
      const file = 'segment-' + String(manifest.generation + 1).padStart(8, '0') + '-' + randomUUID() + '.ndjson';
      await publishBytes(this.root, file, record, true, this.fault, 'segment');
      const next = { version: 3, generation: manifest.generation + 1,
        segments: [...manifest.segments, { file, sha256: sha256(record) }],
        baseSegmentCount: manifest.version === 3 ? manifest.baseSegmentCount : 0 };
      await publishBytes(this.root, 'manifest.json', Buffer.from(JSON.stringify(next)), false, this.fault, 'manifest');
      return 'committed';
    }));
  }
}

module.exports = { NativeReceiptArchive, withNativeWriterLock, withNativeReadLease, writeAll, readBounded, publishBytes, validateManifest, validateReceipt };
