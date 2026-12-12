'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { quarantineCandidate, replay, recover, sha256 } = require('../helpers/nativeArchiveQuarantineJournal.cjs');

const addonPath = process.env.NATIVE_DIRFD_ADDON;
if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled native capability addon');
const native = require(addonPath);
const ORIGINAL = Buffer.from('protected-archive-object-original-bytes');
const CRASH = 86;
const ERROR = 87;

async function openLayout(rootPath) {
  const archive = await native.openTrustedAsync(rootPath);
  const quarantine = await archive.openChildAsync('quarantine');
  const journal = await archive.openChildAsync('journal');
  await archive.assertPrivate();
  await quarantine.assertPrivate();
  await journal.assertPrivate();
  return { archive, quarantine, journal };
}
async function writeFile(directory, name, bytes) {
  const file = await directory.createExclusiveAsync(name, 0o600);
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const count = await file.writeAsync(bytes.subarray(offset));
      if (!count) throw new Error('fixture_write_no_progress');
      offset += count;
    }
    await file.syncAsync();
  } finally { await file.closeAsync(); }
  await directory.syncAsync();
}
async function readFile(directory, name) {
  const file = await directory.openReadAsync(name);
  try {
    const chunks = [];
    for (;;) {
      const chunk = await file.readAsync(4096);
      if (!chunk.length) break;
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } finally { await file.closeAsync(); }
}
async function closeLayout(layout) {
  for (const key of ['journal', 'quarantine', 'archive']) {
    try { await layout[key].closeAsync(); } catch {}
  }
}
async function child(rootPath, faultPoint, mode) {
  const layout = await openLayout(rootPath);
  const fault = async point => {
    if (point !== faultPoint) return;
    if (mode === 'crash') process.exit(CRASH);
    throw new Error('injected_syscall_boundary_failure:' + point);
  };
  try {
    await quarantineCandidate({
      ...layout,
      sourceName: 'candidate.dat',
      quarantineName: 'candidate.dat',
      manifestGeneration: 41,
      fault
    });
  } catch (error) {
    if (mode === 'error' && String(error.message).includes('injected_syscall_boundary_failure')) process.exit(ERROR);
    throw error;
  } finally {
    await closeLayout(layout);
  }
}
async function fixture() {
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 're-quarantine-journal-'));
  fs.chmodSync(rootPath, 0o700);
  const root = await native.openTrustedAsync(rootPath);
  await root.mkdirAsync('quarantine', 0o700);
  await root.mkdirAsync('journal', 0o700);
  await root.syncAsync();
  const layout = await openLayout(rootPath);
  await writeFile(layout.archive, 'candidate.dat', ORIGINAL);
  await closeLayout(layout);
  await root.closeAsync();
  return rootPath;
}
function runChild(rootPath, faultPoint, mode = 'crash') {
  const result = spawnSync(process.execPath, [__filename, '--child', rootPath, faultPoint, mode], {
    env: { ...process.env, NATIVE_DIRFD_ADDON: addonPath },
    encoding: 'utf8'
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}
async function inspect(rootPath) {
  const layout = await openLayout(rootPath);
  try {
    const state = await replay(layout);
    const archiveNames = await layout.archive.listAsync();
    const quarantineNames = await layout.quarantine.listAsync();
    const source = archiveNames.includes('candidate.dat') ? await readFile(layout.archive, 'candidate.dat') : null;
    const quarantined = quarantineNames.includes('candidate.dat') ? await readFile(layout.quarantine, 'candidate.dat') : null;
    return { state, source, quarantined, journalNames: await layout.journal.listAsync() };
  } finally { await closeLayout(layout); }
}
async function recoverAndInspect(rootPath) {
  const layout = await openLayout(rootPath);
  try {
    const state = await recover(layout);
    const archiveNames = await layout.archive.listAsync();
    const quarantineNames = await layout.quarantine.listAsync();
    const source = archiveNames.includes('candidate.dat') ? await readFile(layout.archive, 'candidate.dat') : null;
    const quarantined = quarantineNames.includes('candidate.dat') ? await readFile(layout.quarantine, 'candidate.dat') : null;
    return { state, source, quarantined, journalNames: await layout.journal.listAsync() };
  } finally { await closeLayout(layout); }
}
function assertOriginalPreserved(observation, expectMoved) {
  if (expectMoved) {
    assert.equal(observation.source, null, 'source name should have been moved, not deleted');
    assert.deepEqual(observation.quarantined, ORIGINAL, 'quarantine must retain exact original bytes');
  } else {
    assert.deepEqual(observation.source, ORIGINAL, 'source must retain exact original bytes');
    assert.equal(observation.quarantined, null, 'quarantine must not contain an uncommitted copy');
  }
}
async function runCrashMatrix() {
  const cases = [
    ['intent_stage_created', 'incomplete_staging', false, false],
    ['intent_record_written', 'incomplete_staging', false, false],
    ['intent_record_file_synced', 'incomplete_staging', false, false],
    ['intent_record_closed', 'incomplete_staging', false, false],
    ['intent_record_published', 'intent_source_present', false, false],
    ['intent_journal_directory_synced', 'intent_source_present', false, false],
    ['quarantine_renamed', 'moved_uncommitted', true, true],
    ['source_directory_synced', 'moved_uncommitted', true, true],
    ['quarantine_directory_synced', 'moved_uncommitted', true, true],
    ['moved_stage_created', 'incomplete_staging', true, false],
    ['moved_record_written', 'incomplete_staging', true, false],
    ['moved_record_file_synced', 'incomplete_staging', true, false],
    ['moved_record_closed', 'incomplete_staging', true, false],
    ['moved_record_published', 'moved', true, false],
    ['moved_journal_directory_synced', 'moved', true, false]
  ];
  for (const [point, expectedStatus, moved, canRecover] of cases) {
    const rootPath = await fixture();
    try {
      const result = runChild(rootPath, point, 'crash');
      assert.equal(result.status, CRASH, point + ' child must terminate at injected crash boundary: ' + result.stderr);
      const observation = await inspect(rootPath);
      assert.equal(observation.state.status, expectedStatus, point + ' replay state');
      assert.equal(observation.state.cleanupEnabled, false, point + ' must never enable cleanup');
      assertOriginalPreserved(observation, moved);
      if (canRecover) {
        const recovered = await recoverAndInspect(rootPath);
        assert.equal(recovered.state.status, 'moved', point + ' restart recovery must complete the durable move record');
        assertOriginalPreserved(recovered, true);
      } else if (expectedStatus === 'incomplete_staging') {
        assert.ok(observation.journalNames.some(name => name.startsWith('qj-stage-')),
          point + ' must retain the incomplete journal staging object');
      }
    } finally { fs.rmSync(rootPath, { recursive: true, force: true }); }
  }
  return cases.length;
}
async function runSyncErrorMatrix() {
  const cases = [
    ['before_intent_journal_directory_sync', 'intent_source_present', false],
    ['before_source_directory_sync', 'moved_uncommitted', true],
    ['before_quarantine_directory_sync', 'moved_uncommitted', true]
  ];
  for (const [point, expectedStatus, moved] of cases) {
    const rootPath = await fixture();
    try {
      const result = runChild(rootPath, point, 'error');
      assert.equal(result.status, ERROR, point + ' injected boundary error must terminate helper');
      const observation = await inspect(rootPath);
      assert.equal(observation.state.status, expectedStatus, point + ' restart replay state');
      assert.equal(observation.state.cleanupEnabled, false);
      assertOriginalPreserved(observation, moved);
      if (moved) {
        const recovered = await recoverAndInspect(rootPath);
        assert.equal(recovered.state.status, 'moved');
        assertOriginalPreserved(recovered, true);
      }
    } finally { fs.rmSync(rootPath, { recursive: true, force: true }); }
  }
  return cases.length;
}
async function runCollisionAndTamperChecks() {
  const rootPath = await fixture();
  try {
    const layout = await openLayout(rootPath);
    await quarantineCandidate({ ...layout, sourceName: 'candidate.dat', quarantineName: 'candidate.dat', manifestGeneration: 41 });
    await writeFile(layout.archive, 'candidate.dat', Buffer.from('replacement-must-not-be-overwritten'));
    const collision = await replay(layout);
    assert.equal(collision.status, 'restore_or_source_collision');
    assert.equal(collision.cleanupEnabled, false);
    assert.deepEqual(await readFile(layout.archive, 'candidate.dat'), Buffer.from('replacement-must-not-be-overwritten'));
    assert.deepEqual(await readFile(layout.quarantine, 'candidate.dat'), ORIGINAL);
    await closeLayout(layout);
  } finally { fs.rmSync(rootPath, { recursive: true, force: true }); }

  const tamperRoot = await fixture();
  try {
    const layout = await openLayout(tamperRoot);
    await quarantineCandidate({ ...layout, sourceName: 'candidate.dat', quarantineName: 'candidate.dat', manifestGeneration: 41 });
    const record = await layout.journal.openReadAsync('qj-000000000001.rec');
    const bytes = await record.readAsync(16 * 1024);
    await record.closeAsync();
    const alteredRecord = JSON.parse(bytes.toString('utf8'));
    alteredRecord.hash = (alteredRecord.hash[0] === '0' ? '1' : '0') + alteredRecord.hash.slice(1);
    const altered = Buffer.from(JSON.stringify(alteredRecord) + '\n');
    await layout.journal.unlinkAsync('qj-000000000001.rec');
    const replacement = await layout.journal.createExclusiveAsync('qj-000000000001.rec', 0o600);
    let alteredOffset = 0;
    while (alteredOffset < altered.length) {
      const count = await replacement.writeAsync(altered.subarray(alteredOffset));
      if (!count) throw new Error('tamper_fixture_write_no_progress');
      alteredOffset += count;
    }
    await replacement.syncAsync();
    await replacement.closeAsync();
    await layout.journal.syncAsync();
    const corrupt = await replay(layout);
    assert.equal(corrupt.status, 'invalid_record_chain');
    assert.equal(corrupt.cleanupEnabled, false);
    assert.deepEqual(await readFile(layout.quarantine, 'candidate.dat'), ORIGINAL);
    await closeLayout(layout);
  } finally { fs.rmSync(tamperRoot, { recursive: true, force: true }); }
}
async function main() {
  if (process.argv[2] === '--child') {
    await child(process.argv[3], process.argv[4], process.argv[5]);
    process.exit(0);
  }
  const crashes = await runCrashMatrix();
  const errors = await runSyncErrorMatrix();
  await runCollisionAndTamperChecks();
  process.stdout.write('PASS: hash-chained durable quarantine journal; ' + crashes +
    ' process-crash boundaries; ' + errors +
    ' injected directory-sync error boundaries; restart replay; no-replace move; collision and tamper retention. Cleanup remains disabled.\n');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
