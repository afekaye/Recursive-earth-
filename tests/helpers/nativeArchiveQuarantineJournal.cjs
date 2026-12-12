'use strict';

const { createHash } = require('node:crypto');

const MAX_JOURNAL_RECORD_BYTES = 16 * 1024;
const RECORD_KEYS = ['version', 'sequence', 'type', 'transactionId', 'manifestGeneration', 'sourceName', 'quarantineName', 'objectSha256', 'previousHash', 'hash'];
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,179}$/;
const ZERO_HASH = '0'.repeat(64);

function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function assertName(value) {
  if (typeof value !== 'string' || !SAFE_NAME.test(value) || value === '.' || value === '..') {
    throw new Error('quarantine_journal_invalid_name');
  }
}
function recordFilename(sequence) { return 'qj-' + String(sequence).padStart(12, '0') + '.rec'; }
function payloadOf(record) {
  return {
    version: record.version,
    sequence: record.sequence,
    type: record.type,
    transactionId: record.transactionId,
    manifestGeneration: record.manifestGeneration,
    sourceName: record.sourceName,
    quarantineName: record.quarantineName,
    objectSha256: record.objectSha256,
    previousHash: record.previousHash
  };
}
function makeRecord(fields, sequence, previousHash) {
  const record = {
    version: 1,
    sequence,
    type: fields.type,
    transactionId: fields.transactionId,
    manifestGeneration: fields.manifestGeneration,
    sourceName: fields.sourceName,
    quarantineName: fields.quarantineName,
    objectSha256: fields.objectSha256,
    previousHash
  };
  record.hash = sha256(Buffer.from(JSON.stringify(payloadOf(record))));
  return record;
}
function validateRecord(record, expectedSequence, previousHash) {
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      Object.keys(record).length !== RECORD_KEYS.length || RECORD_KEYS.some(key => !Object.hasOwn(record, key)) ||
      record.version !== 1 || record.sequence !== expectedSequence ||
      !['INTENT', 'MOVED', 'RESTORE_INTENT', 'RESTORED'].includes(record.type) ||
      typeof record.transactionId !== 'string' || !/^[a-f0-9-]{36}$/.test(record.transactionId) ||
      !Number.isSafeInteger(record.manifestGeneration) || record.manifestGeneration < 0 ||
      typeof record.sourceName !== 'string' || !SAFE_NAME.test(record.sourceName) ||
      typeof record.quarantineName !== 'string' || !SAFE_NAME.test(record.quarantineName) ||
      typeof record.objectSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.objectSha256) ||
      record.previousHash !== previousHash ||
      typeof record.hash !== 'string' || !/^[a-f0-9]{64}$/.test(record.hash) ||
      sha256(Buffer.from(JSON.stringify(payloadOf(record)))) !== record.hash) {
    throw new Error('quarantine_journal_corrupt_or_noncanonical');
  }
  return record;
}
async function writeAll(file, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const count = await file.writeAsync(bytes.subarray(offset));
    if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length - offset) {
      throw new Error('quarantine_journal_write_no_progress');
    }
    offset += count;
  }
}
async function readAll(file) {
  const chunks = [];
  let total = 0;
  for (;;) {
    const chunk = await file.readAsync(Math.min(4096, MAX_JOURNAL_RECORD_BYTES + 1 - total));
    if (!chunk.length) break;
    total += chunk.length;
    if (total > MAX_JOURNAL_RECORD_BYTES) throw new Error('quarantine_journal_record_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}
async function readNamed(directory, name) {
  const file = await directory.openReadAsync(name);
  try { return await readAll(file); }
  finally { await file.closeAsync(); }
}
async function digestNamed(directory, name) {
  const names = await directory.listAsync();
  if (!names.includes(name)) return null;
  return sha256(await readNamed(directory, name));
}
async function publishPinnedIdentityBetween(source, sourceName, target, targetName, expectedSha256, fault, faultPoint) {
  const pinned = await source.openReadAsync(sourceName);
  try {
    const hash = createHash('sha256');
    for (;;) {
      const chunk = await pinned.readAsync(64 * 1024);
      if (!chunk.length) break;
      hash.update(chunk);
    }
    if (hash.digest('hex') !== expectedSha256) throw new Error('quarantine_pinned_source_identity_mismatch');
    await faultAt(fault, faultPoint);
    // The native call compares this still-open inode with sourceName immediately
    // before renameat2 and verifies the destination inode afterwards. Its
    // security boundary assumes the private directories are writable only by
    // the dedicated archive-service UID; it is not a same-UID adversary barrier.
    source.publishFileBetween(sourceName, pinned, target, targetName, true);
  } finally {
    await pinned.closeAsync();
  }
}
async function faultAt(fault, point) {
  if (!fault) return;
  await fault(point);
}
async function appendRecord(journal, fields, prior, fault) {
  const sequence = prior.length + 1;
  const previousHash = prior.length ? prior[prior.length - 1].hash : ZERO_HASH;
  const record = makeRecord(fields, sequence, previousHash);
  const bytes = Buffer.from(JSON.stringify(record) + '\n');
  const stageName = 'qj-stage-' + fields.transactionId + '-' + String(sequence).padStart(12, '0');
  const finalName = recordFilename(sequence);
  assertName(stageName);
  assertName(finalName);

  const staged = await journal.createExclusiveAsync(stageName, 0o600);
  let stagedOpen = true;
  try {
    await faultAt(fault, fields.type.toLowerCase() + '_stage_created');
    await writeAll(staged, bytes);
    await faultAt(fault, fields.type.toLowerCase() + '_record_written');
    await staged.syncAsync();
    await faultAt(fault, fields.type.toLowerCase() + '_record_file_synced');
    await staged.closeAsync();
    stagedOpen = false;
    await faultAt(fault, fields.type.toLowerCase() + '_record_closed');
    await journal.publishAsync(stageName, finalName, true);
    await faultAt(fault, fields.type.toLowerCase() + '_record_published');
    await faultAt(fault, 'before_' + fields.type.toLowerCase() + '_journal_directory_sync');
    await journal.syncAsync();
    await faultAt(fault, fields.type.toLowerCase() + '_journal_directory_synced');
    return [...prior, record];
  } finally {
    /* Close a live handle on ordinary errors, but never unlink ambiguous staged data. */
    if (stagedOpen) { try { await staged.closeAsync(); } catch {} }
  }
}
async function readJournal(journal) {
  /* Re-sync the journal directory on every start before trusting its names. */
  await journal.syncAsync();
  const names = (await journal.listAsync()).sort();
  const staged = names.filter(name => name.startsWith('qj-stage-'));
  if (staged.length) return { status: 'incomplete_staging', records: [], stagedNames: staged };

  const recordNames = names.filter(name => name.startsWith('qj-') && name.endsWith('.rec'));
  if (recordNames.length !== names.length) return { status: 'unexpected_journal_entry', records: [] };
  const records = [];
  let previousHash = ZERO_HASH;
  for (let i = 0; i < recordNames.length; i++) {
    const expectedName = recordFilename(i + 1);
    if (recordNames[i] !== expectedName) return { status: 'sequence_gap_or_unexpected_name', records };
    const bytes = await readNamed(journal, recordNames[i]);
    if (!bytes.length || bytes[bytes.length - 1] !== 0x0a) return { status: 'torn_record', records };
    let parsed;
    try { parsed = JSON.parse(bytes.toString('utf8')); }
    catch { return { status: 'invalid_record_json', records }; }
    try { validateRecord(parsed, i + 1, previousHash); }
    catch { return { status: 'invalid_record_chain', records }; }
    records.push(parsed);
    previousHash = parsed.hash;
  }
  return { status: 'clean', records, stagedNames: [] };
}
async function replay({ archive, quarantine, journal }) {
  const read = await readJournal(journal);
  if (read.status !== 'clean') return { ...read, cleanupEnabled: false };
  const records = read.records;
  if (!records.length) return { status: 'empty', records, cleanupEnabled: false };
  const intent = records[0];
  if (intent.type !== 'INTENT' || records.some((r, i) =>
      r.transactionId !== intent.transactionId || r.manifestGeneration !== intent.manifestGeneration ||
      r.sourceName !== intent.sourceName || r.quarantineName !== intent.quarantineName ||
      r.objectSha256 !== intent.objectSha256 ||
      !(['INTENT','MOVED','RESTORE_INTENT','RESTORED'][i] === r.type))) {
    return { status: 'invalid_state_transition', records, cleanupEnabled: false };
  }
  if (records.length > 4 || (records.length >= 2 && records[1].type !== 'MOVED') ||
      (records.length >= 3 && records[2].type !== 'RESTORE_INTENT') ||
      (records.length >= 4 && records[3].type !== 'RESTORED')) {
    return { status: 'invalid_state_transition', records, cleanupEnabled: false };
  }
  const sourceHash = await digestNamed(archive, intent.sourceName);
  const quarantineHash = await digestNamed(quarantine, intent.quarantineName);
  const collision = sourceHash !== null && quarantineHash !== null;
  if (collision) return { status: 'restore_or_source_collision', records, cleanupEnabled: false };
  if (records.length === 1) {
    if (sourceHash === intent.objectSha256 && quarantineHash === null)
      return { status: 'intent_source_present', records, cleanupEnabled: false };
    if (sourceHash === null && quarantineHash === intent.objectSha256)
      return { status: 'moved_uncommitted', records, cleanupEnabled: false };
    return { status: 'missing_or_identity_mismatch', records, cleanupEnabled: false };
  }
  if (records.length === 2) {
    if (sourceHash === null && quarantineHash === intent.objectSha256)
      return { status: 'moved', records, cleanupEnabled: false };
    return { status: 'moved_record_filesystem_mismatch', records, cleanupEnabled: false };
  }
  if (records.length === 3) {
    if (sourceHash === null && quarantineHash === intent.objectSha256)
      return { status: 'restore_intent_quarantine_present', records, cleanupEnabled: false };
    if (sourceHash === intent.objectSha256 && quarantineHash === null)
      return { status: 'restore_move_uncommitted', records, cleanupEnabled: false };
    return { status: 'restore_identity_mismatch', records, cleanupEnabled: false };
  }
  if (sourceHash === intent.objectSha256 && quarantineHash === null)
    return { status: 'restored', records, cleanupEnabled: false };
  return { status: 'restored_record_filesystem_mismatch', records, cleanupEnabled: false };
}
async function recover({ archive, quarantine, journal, fault }) {
  let state = await replay({ archive, quarantine, journal });
  if (state.status === 'moved_uncommitted') {
    await faultAt(fault, 'before_recovery_source_directory_sync');
    await archive.syncAsync();
    await faultAt(fault, 'recovery_source_directory_synced');
    await faultAt(fault, 'before_recovery_quarantine_directory_sync');
    await quarantine.syncAsync();
    await faultAt(fault, 'recovery_quarantine_directory_synced');
    const intent = state.records[0];
    await appendRecord(journal, { ...intent, type: 'MOVED' }, state.records, fault);
    return replay({ archive, quarantine, journal });
  }
  if (state.status === 'restore_move_uncommitted') {
    await faultAt(fault, 'before_recovery_restore_quarantine_directory_sync');
    await quarantine.syncAsync();
    await faultAt(fault, 'recovery_restore_quarantine_directory_synced');
    await faultAt(fault, 'before_recovery_restore_source_directory_sync');
    await archive.syncAsync();
    await faultAt(fault, 'recovery_restore_source_directory_synced');
    const intent = state.records[0];
    await appendRecord(journal, { ...intent, type: 'RESTORED' }, state.records, fault);
    return replay({ archive, quarantine, journal });
  }
  if (state.status === 'restore_intent_quarantine_present') {
    const intent = state.records[0];
    if (await digestNamed(archive, intent.sourceName) !== null ||
        await digestNamed(quarantine, intent.quarantineName) !== intent.objectSha256) {
      return { status: 'restore_identity_mismatch', records: state.records, cleanupEnabled: false };
    }
    await publishPinnedIdentityBetween(quarantine, intent.quarantineName, archive, intent.sourceName,
      intent.objectSha256, fault, 'before_recovery_restore_rename');
    await faultAt(fault, 'recovery_restore_renamed');
    if (await digestNamed(archive, intent.sourceName) !== intent.objectSha256 ||
        await digestNamed(quarantine, intent.quarantineName) !== null) {
      return { status: 'restore_identity_mismatch', records: state.records, cleanupEnabled: false };
    }
    await faultAt(fault, 'before_recovery_restore_quarantine_directory_sync');
    await quarantine.syncAsync();
    await faultAt(fault, 'recovery_restore_quarantine_directory_synced');
    await faultAt(fault, 'before_recovery_restore_source_directory_sync');
    await archive.syncAsync();
    await faultAt(fault, 'recovery_restore_source_directory_synced');
    await appendRecord(journal, { ...intent, type: 'RESTORED' }, state.records, fault);
    return replay({ archive, quarantine, journal });
  }
  return state;
}
async function restoreQuarantined({ archive, quarantine, journal, fault }) {
  const state = await replay({ archive, quarantine, journal });
  if (state.status !== 'moved') throw new Error('quarantine_restore_requires_verified_moved_state');
  const intent = state.records[0];
  const sourceHash = await digestNamed(archive, intent.sourceName);
  const quarantineHash = await digestNamed(quarantine, intent.quarantineName);
  if (sourceHash !== null) throw new Error('quarantine_restore_source_collision');
  if (quarantineHash !== intent.objectSha256) throw new Error('quarantine_restore_identity_mismatch');
  const afterIntent = await appendRecord(journal, { ...intent, type: 'RESTORE_INTENT' }, state.records, fault);
  await publishPinnedIdentityBetween(quarantine, intent.quarantineName, archive, intent.sourceName,
    intent.objectSha256, fault, 'before_restore_rename');
  await faultAt(fault, 'restore_renamed');
  const restoredHash = await digestNamed(archive, intent.sourceName);
  const quarantineAfter = await digestNamed(quarantine, intent.quarantineName);
  if (restoredHash !== intent.objectSha256 || quarantineAfter !== null)
    throw new Error('quarantine_restore_post_move_identity_mismatch');
  await faultAt(fault, 'before_restore_quarantine_directory_sync');
  await quarantine.syncAsync();
  await faultAt(fault, 'restore_quarantine_directory_synced');
  await faultAt(fault, 'before_restore_source_directory_sync');
  await archive.syncAsync();
  await faultAt(fault, 'restore_source_directory_synced');
  await appendRecord(journal, { ...intent, type: 'RESTORED' }, afterIntent, fault);
  return replay({ archive, quarantine, journal });
}
async function quarantineCandidate({ archive, quarantine, journal, sourceName, quarantineName, manifestGeneration, fault }) {
  assertName(sourceName);
  assertName(quarantineName);
  if (!Number.isSafeInteger(manifestGeneration) || manifestGeneration < 0) throw new Error('quarantine_invalid_manifest_generation');
  const prior = await readJournal(journal);
  if (prior.status !== 'clean' || prior.records.length) throw new Error('quarantine_journal_not_ready');
  const objectSha256 = await digestNamed(archive, sourceName);
  if (!objectSha256) throw new Error('quarantine_source_missing');
  const fields = {
    type: 'INTENT',
    transactionId: require('node:crypto').randomUUID(),
    manifestGeneration,
    sourceName,
    quarantineName,
    objectSha256
  };
  const afterIntent = await appendRecord(journal, fields, [], fault);
  await publishPinnedIdentityBetween(archive, sourceName, quarantine, quarantineName,
    objectSha256, fault, 'before_quarantine_rename');
  await faultAt(fault, 'quarantine_renamed');
  await faultAt(fault, 'before_source_directory_sync');
  await archive.syncAsync();
  await faultAt(fault, 'source_directory_synced');
  await faultAt(fault, 'before_quarantine_directory_sync');
  await quarantine.syncAsync();
  await faultAt(fault, 'quarantine_directory_synced');
  await appendRecord(journal, { ...fields, type: 'MOVED' }, afterIntent, fault);
  return replay({ archive, quarantine, journal });
}

module.exports = { quarantineCandidate, restoreQuarantined, replay, recover, readJournal, sha256 };
