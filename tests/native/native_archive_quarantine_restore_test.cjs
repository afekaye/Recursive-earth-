'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { quarantineCandidate, restoreQuarantined, replay, recover, sha256 } = require('../helpers/nativeArchiveQuarantineJournal.cjs');

const addonPath = process.env.NATIVE_DIRFD_ADDON;
if (!addonPath) throw new Error('NATIVE_DIRFD_ADDON must point to the compiled native capability addon');
const native = require(addonPath);
const ORIGINAL = Buffer.from('restore-object-identity-fixture');
const CRASH = 86;
const FAULTS = [
  'restore_intent_stage_created','restore_intent_record_written','restore_intent_record_file_synced',
  'restore_intent_record_closed','restore_intent_record_published','before_restore_intent_journal_directory_sync',
  'restore_intent_journal_directory_synced','before_restore_rename','restore_renamed',
  'before_restore_quarantine_directory_sync','restore_quarantine_directory_synced',
  'before_restore_source_directory_sync','restore_source_directory_synced',
  'restored_stage_created','restored_record_written','restored_record_file_synced',
  'restored_record_closed','restored_record_published','before_restored_journal_directory_sync',
  'restored_journal_directory_synced'
];

async function openLayout(rootPath) {
  const archive = await native.openTrustedAsync(rootPath);
  const quarantine = await archive.openChildAsync('quarantine');
  const journal = await archive.openChildAsync('journal');
  await archive.assertPrivate(); await quarantine.assertPrivate(); await journal.assertPrivate();
  return { archive, quarantine, journal };
}
async function closeLayout(x) {
  for (const k of ['journal','quarantine','archive']) try { await x[k].closeAsync(); } catch {}
}
async function writeFile(dir,name,bytes) {
  const f=await dir.createExclusiveAsync(name,0o600);
  try { let o=0; while(o<bytes.length){const n=await f.writeAsync(bytes.subarray(o));if(!n)throw Error('write_no_progress');o+=n;} await f.syncAsync(); }
  finally { await f.closeAsync(); }
  await dir.syncAsync();
}
async function readFile(dir,name) {
  const f=await dir.openReadAsync(name); const chunks=[];
  try { for(;;){const b=await f.readAsync(4096);if(!b.length)break;chunks.push(b);} }
  finally { await f.closeAsync(); }
  return Buffer.concat(chunks);
}
async function fixture() {
  const rootPath=fs.mkdtempSync(path.join(os.tmpdir(),'re-restore-journal-'));fs.chmodSync(rootPath,0o700);
  const root=await native.openTrustedAsync(rootPath);
  await root.mkdirAsync('quarantine',0o700);await root.mkdirAsync('journal',0o700);await root.syncAsync();await root.closeAsync();
  const x=await openLayout(rootPath);
  await writeFile(x.archive,'segment-restore-fixture.ndjson',ORIGINAL);
  await quarantineCandidate({...x,sourceName:'segment-restore-fixture.ndjson',quarantineName:'segment-restore-fixture',manifestGeneration:77});
  await closeLayout(x);
  return rootPath;
}
async function child(rootPath,point) {
  const x=await openLayout(rootPath);
  try {
    await restoreQuarantined({...x,fault:async p=>{if(p===point)process.exit(CRASH);}});
  } finally { await closeLayout(x); }
}
async function childRecover(rootPath,point) {
  const x=await openLayout(rootPath);
  try { await recover({...x,fault:async p=>{if(p===point)process.exit(CRASH);}}); }
  finally { await closeLayout(x); }
}
function spawnRecover(rootPath,point) {
  const r=spawnSync(process.execPath,[__filename,'--recover-child',rootPath,point],{env:{...process.env,NATIVE_DIRFD_ADDON:addonPath},encoding:'utf8'});
  if(r.error)throw r.error;return r;
}
async function seedRestoreState(rootPath,restorePoint) {
  const r=spawnRestore(rootPath,restorePoint);
  assert.equal(r.status,CRASH,'seed restore must stop at '+restorePoint+': '+r.stderr);
}
function spawnRestore(rootPath,point) {
  const r=spawnSync(process.execPath,[__filename,'--child',rootPath,point],{env:{...process.env,NATIVE_DIRFD_ADDON:addonPath},encoding:'utf8'});
  if(r.error)throw r.error;return r;
}
async function observe(rootPath) {
  const x=await openLayout(rootPath);
  try {
    const state=await replay(x), a=await x.archive.listAsync(),q=await x.quarantine.listAsync();
    const source=a.includes('segment-restore-fixture.ndjson')?await readFile(x.archive,'segment-restore-fixture.ndjson'):null;
    const quarantined=q.includes('segment-restore-fixture')?await readFile(x.quarantine,'segment-restore-fixture'):null;
    return {state,source,quarantined};
  } finally {await closeLayout(x);}
}
async function hostileReplacementTest() {
  const rootPath=await fixture(),x=await openLayout(rootPath);
  try {
    let replaced=false;
    await assert.rejects(restoreQuarantined({...x,fault:async point=>{
      if(point!=='before_restore_rename'||replaced)return;
      replaced=true;
      await x.quarantine.unlinkAsync('segment-restore-fixture');
      await writeFile(x.quarantine,'segment-restore-fixture',Buffer.from('hostile-replacement'));
    }}),/ESTALE|Stale file handle/);
    assert.equal(replaced,true);
    // The native identity check rejects the replacement before renameat2:
    // the hostile object stays in quarantine and is never installed at source.
    assert.deepEqual(await readFile(x.quarantine,'segment-restore-fixture'),Buffer.from('hostile-replacement'));
    assert.equal((await x.archive.listAsync()).includes('segment-restore-fixture.ndjson'),false);
    const state=await replay(x);
    assert.equal(state.status,'restore_identity_mismatch');
    assert.equal(state.cleanupEnabled,false);
    assert.deepEqual(await readFile(x.quarantine,'segment-restore-fixture'),Buffer.from('hostile-replacement'));
  } finally {await closeLayout(x);fs.rmSync(rootPath,{recursive:true,force:true});}
}
async function quarantineReplacementTest() {
  const rootPath=await fixture(),x=await openLayout(rootPath);
  try {
    await x.quarantine.unlinkAsync('segment-restore-fixture');
    await writeFile(x.quarantine,'segment-restore-fixture',Buffer.from('replacement-in-quarantine'));
    const state=await replay(x);
    assert.equal(state.status,'moved_record_filesystem_mismatch');
    assert.equal(state.cleanupEnabled,false);
    await assert.rejects(restoreQuarantined(x),/requires_verified_moved_state/);
    assert.deepEqual(await readFile(x.quarantine,'segment-restore-fixture'),Buffer.from('replacement-in-quarantine'));
  } finally {await closeLayout(x);fs.rmSync(rootPath,{recursive:true,force:true});}
}
async function collisionTest() {
  const rootPath=await fixture(),x=await openLayout(rootPath);
  try {
    await writeFile(x.archive,'segment-restore-fixture.ndjson',Buffer.from('untrusted-replacement'));
    await assert.rejects(restoreQuarantined(x),/requires_verified_moved_state|source_collision/);
    assert.deepEqual(await readFile(x.archive,'segment-restore-fixture.ndjson'),Buffer.from('untrusted-replacement'));
    assert.deepEqual(await readFile(x.quarantine,'segment-restore-fixture'),ORIGINAL);
    const state=await replay(x);assert.equal(state.status,'restore_or_source_collision');assert.equal(state.cleanupEnabled,false);
  } finally {await closeLayout(x);fs.rmSync(rootPath,{recursive:true,force:true});}
}
async function main() {
  if(process.argv[2]==='--child'){await child(process.argv[3],process.argv[4]);return;}
  if(process.argv[2]==='--recover-child'){await childRecover(process.argv[3],process.argv[4]);return;}
  for(const point of FAULTS) {
    const rootPath=await fixture();
    try {
      const r=spawnRestore(rootPath,point);
      assert.equal(r.status,CRASH,'must crash at '+point+': '+r.stderr);
      const before=await observe(rootPath);
      assert.equal(before.state.cleanupEnabled,false,point+' cleanup disabled');
      assert.ok(before.source===null||sha256(before.source)===sha256(ORIGINAL),point+' source identity');
      assert.ok(before.quarantined===null||sha256(before.quarantined)===sha256(ORIGINAL),point+' quarantine identity');
      assert.ok(before.source!==null||before.quarantined!==null,point+' at least one original remains');
      if(['restore_intent_quarantine_present','restore_move_uncommitted'].includes(before.state.status)) {
        const x=await openLayout(rootPath);
        try {
          const recovered=await recover(x);
          assert.equal(recovered.status,'restored',point+' replay recovery');
        } finally {await closeLayout(x);}
        const after=await observe(rootPath);
        assert.deepEqual(after.source,ORIGINAL);assert.equal(after.quarantined,null);
      }
    } finally {fs.rmSync(rootPath,{recursive:true,force:true});}
  }
  // Exercise every recovery-side boundary from both pre-rename and post-rename states.
  const recoveryCases = [
    ['restore_intent_quarantine_present','before_recovery_restore_rename'],
    ['restore_intent_quarantine_present','recovery_restore_renamed'],
    ['restore_intent_quarantine_present','before_recovery_restore_quarantine_directory_sync'],
    ['restore_intent_quarantine_present','recovery_restore_quarantine_directory_synced'],
    ['restore_intent_quarantine_present','before_recovery_restore_source_directory_sync'],
    ['restore_intent_quarantine_present','recovery_restore_source_directory_synced'],
    ['restore_move_uncommitted','before_recovery_restore_quarantine_directory_sync'],
    ['restore_move_uncommitted','recovery_restore_quarantine_directory_synced'],
    ['restore_move_uncommitted','before_recovery_restore_source_directory_sync'],
    ['restore_move_uncommitted','recovery_restore_source_directory_synced'],
    ['restore_move_uncommitted','restored_stage_created'],
    ['restore_move_uncommitted','restored_record_written'],
    ['restore_move_uncommitted','restored_record_file_synced'],
    ['restore_move_uncommitted','restored_record_closed'],
    ['restore_move_uncommitted','restored_record_published'],
    ['restore_move_uncommitted','before_restored_journal_directory_sync'],
    ['restore_move_uncommitted','restored_journal_directory_synced']
  ];
  for(const [seedStatus,point] of recoveryCases) {
    const rootPath=await fixture();
    try {
      await seedRestoreState(rootPath,seedStatus==='restore_intent_quarantine_present'?'before_restore_rename':'restore_renamed');
      const seeded=await observe(rootPath);
      assert.equal(seeded.state.status,seedStatus,'recovery seed '+seedStatus);
      const r=spawnRecover(rootPath,point);
      assert.equal(r.status,CRASH,'recovery crash boundary '+point+': '+r.stderr);
      const afterCrash=await observe(rootPath);
      assert.equal(afterCrash.state.cleanupEnabled,false,point+' recovery cleanup disabled');
      assert.ok(afterCrash.source===null||sha256(afterCrash.source)===sha256(ORIGINAL),point+' recovery source identity');
      assert.ok(afterCrash.quarantined===null||sha256(afterCrash.quarantined)===sha256(ORIGINAL),point+' recovery quarantine identity');
      assert.ok(afterCrash.source!==null||afterCrash.quarantined!==null,point+' recovery retains object');
      if(afterCrash.state.status!=='incomplete_staging') {
        const x=await openLayout(rootPath);
        try { const completed=await recover(x); assert.equal(completed.status,'restored',point+' second restart recovery'); }
        finally { await closeLayout(x); }
        const done=await observe(rootPath);
        assert.deepEqual(done.source,ORIGINAL);assert.equal(done.quarantined,null);
      } else {
        assert.ok(afterCrash.state.stagedNames?.length>0,'staged journal evidence retained');
      }
    } finally {fs.rmSync(rootPath,{recursive:true,force:true});}
  }
  await quarantineReplacementTest();
  await hostileReplacementTest();
  await collisionTest();
  process.stdout.write('PASS: '+FAULTS.length+' restore-operation boundaries and '+recoveryCases.length+' recovery boundaries; hostile replacement detection, identity retention and collision rejection; reclamation disabled.\n');
}
main().catch(e=>{process.stderr.write(String(e.stack||e)+'\n');process.exitCode=1;});
