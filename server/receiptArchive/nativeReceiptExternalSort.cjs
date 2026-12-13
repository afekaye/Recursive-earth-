'use strict';
// Production dependency of nativeReceiptArchive.cjs; descriptor-capability only.
const { randomUUID } = require('node:crypto');
const RUN_RECORD_LIMIT = 4096;
const RUN_BYTE_LIMIT = 4 * 1024 * 1024;
const MAX_RUN_LINE = 512 * 1024;
const nameFactory = () => 'verify-run-' + randomUUID() + '.tmp';

async function writeAll(file, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const count = await file.writeAsync(bytes.subarray(offset));
    if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length - offset) throw new Error('archive_write_no_progress');
    offset += count;
  }
}
async function closeQuietly(file) { if (file) { try { await file.closeAsync(); } catch {} } }

async function* readRun(root, name) {
  const file = await root.openReadAsync(name);
  let pending = Buffer.alloc(0);
  try {
    while (true) {
      const chunk = await file.readAsync(64 * 1024);
      if (!chunk.length) break;
      const data = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let start = 0;
      while (true) {
        const newline = data.indexOf(0x0a, start);
        if (newline < 0) break;
        const line = data.subarray(start, newline);
        if (!line.length || line.length > MAX_RUN_LINE) throw new Error('verify_run_invalid');
        let pair;
        try { pair = JSON.parse(line.toString('utf8')); } catch { throw new Error('verify_run_invalid'); }
        if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') throw new Error('verify_run_invalid');
        yield pair;
        start = newline + 1;
      }
      pending = Buffer.from(data.subarray(start));
      if (pending.length > MAX_RUN_LINE) throw new Error('verify_run_line_too_large');
    }
    if (pending.length) throw new Error('verify_run_incomplete');
  } finally { await closeQuietly(file); }
}

async function createRun(root, rows, nameFactoryOverride = nameFactory, fault) {
  rows.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
  const name = nameFactoryOverride();
  let file, created = false;
  try {
    file = await root.createExclusiveAsync(name);
    created = true;
    const encoded = Buffer.from(rows.map(pair => JSON.stringify(pair)).join('\n') + '\n');
    await writeAll(file, encoded);
    await fault?.('after_sort_run_write');
    await file.syncAsync();
    await fault?.('after_sort_run_sync');
    await file.closeAsync(); file = undefined;
    await fault?.('after_sort_run_close');
    return name;
  } catch (error) {
    await closeQuietly(file);
    if (created) { try { await root.unlinkAsync(name); } catch {} }
    throw error;
  }
}

async function mergeRuns(root, leftName, rightName, nameFactoryOverride = nameFactory, fault) {
  const outputName = nameFactoryOverride();
  let output, leftIterator, rightIterator, created = false;
  try {
    output = await root.createExclusiveAsync(outputName);
    created = true;
    leftIterator = readRun(root, leftName)[Symbol.asyncIterator]();
    rightIterator = readRun(root, rightName)[Symbol.asyncIterator]();
    let left = await leftIterator.next(), right = await rightIterator.next();
    let batch = [], batchBytes = 0;
    const flush = async () => {
      if (!batch.length) return;
      await writeAll(output, Buffer.from(batch.join('')));
      await fault?.('after_sort_merge_write');
      batch = []; batchBytes = 0;
    };
    while (!left.done || !right.done) {
      let selected;
      if (right.done || (!left.done && (left.value[0] < right.value[0] ||
          (left.value[0] === right.value[0] && left.value[1] <= right.value[1])))) {
        selected = left.value; left = await leftIterator.next();
      } else { selected = right.value; right = await rightIterator.next(); }
      const line = JSON.stringify(selected) + '\n';
      batch.push(line); batchBytes += Buffer.byteLength(line);
      if (batchBytes >= 64 * 1024) await flush();
    }
    await flush();
    await output.syncAsync();
    await fault?.('after_sort_merge_sync');
    await output.closeAsync(); output = undefined;
    await fault?.('after_sort_merge_close');
    return outputName;
  } catch (error) {
    await closeQuietly(output);
    if (created) { try { await root.unlinkAsync(outputName); } catch {} }
    throw error;
  } finally {
    await leftIterator?.return?.();
    await rightIterator?.return?.();
  }
}

async function verifyUniqueTransactionIds(root, iterateReceipts, identityOf, fault) {
  const workspaceName = '.verify-work-' + randomUUID();
  let workspace;
  let workspaceCreated = false;
  let primaryError;
  const ownedRuns = new Set();
  try {
    await root.mkdirAsync(workspaceName, 0o700);
    workspaceCreated = true;
    workspace = await root.openChildAsync(workspaceName);
    await fault?.('after_sort_workspace_open');
    let rows = [], bytes = 0;
    const levels = [];
    async function addRun(initialName) {
      let name = initialName;
      ownedRuns.add(name);
      let level = 0;
      while (levels[level]) {
        const left = levels[level];
        levels[level] = undefined;
        const merged = await mergeRuns(workspace, left, name, nameFactory, fault);
        ownedRuns.add(merged);
        await workspace.unlinkAsync(left); ownedRuns.delete(left);
        await workspace.unlinkAsync(name); ownedRuns.delete(name);
        name = merged;
        level++;
      }
      levels[level] = name;
    }
    for await (const receipt of iterateReceipts()) {
      const pair = [receipt.txId, identityOf(receipt)];
      const size = Buffer.byteLength(JSON.stringify(pair)) + 1;
      if (rows.length && (rows.length >= RUN_RECORD_LIMIT || bytes + size > RUN_BYTE_LIMIT)) {
        await addRun(await createRun(workspace, rows, nameFactory, fault)); rows = []; bytes = 0;
      }
      rows.push(pair); bytes += size;
    }
    if (rows.length) await addRun(await createRun(workspace, rows, nameFactory, fault));

    // Binary-level merging bounds in-memory run metadata to O(log(number of runs)).
    let finalName;
    for (const name of levels) {
      if (!name) continue;
      if (!finalName) { finalName = name; continue; }
      const merged = await mergeRuns(workspace, finalName, name, nameFactory, fault);
      ownedRuns.add(merged);
      await workspace.unlinkAsync(finalName); ownedRuns.delete(finalName);
      await workspace.unlinkAsync(name); ownedRuns.delete(name);
      finalName = merged;
    }
    if (finalName) {
      let prior;
      for await (const pair of readRun(workspace, finalName)) {
        if (prior && prior[0] === pair[0]) {
          if (prior[1] !== pair[1]) throw new Error('duplicate_id_identity_conflict');
          throw new Error('duplicate_id');
        }
        prior = pair;
      }
    }
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    let cleanupError;
    if (workspace) {
      try { await fault?.('before_sort_workspace_cleanup'); } catch (error) { cleanupError ||= error; }
      for (const name of ownedRuns) {
        try { await workspace.unlinkAsync(name); }
        catch (error) { cleanupError ||= error; }
      }
      try { await workspace.closeAsync(); }
      catch (error) { cleanupError ||= error; }
    }
    if (workspaceCreated) {
      try { await root.rmdirAsync(workspaceName); }
      catch (error) { cleanupError ||= error; }
      if (!cleanupError) {
        try { await root.syncAsync(); }
        catch (error) { cleanupError ||= error; }
      }
    }
    if (cleanupError && !primaryError) throw new Error('verify_workspace_cleanup_failed', { cause: cleanupError });
  }
}
module.exports = { verifyUniqueTransactionIds, createRun, mergeRuns };
