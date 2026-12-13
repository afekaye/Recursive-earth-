'use strict';

// Test/development-only durable terminal-outcome ledger. Uses the same
// descriptor-relative directory adapter contract as the v2 nonce journal.
const crypto = require('node:crypto');
const { parseJsonStrict } = require('./nativeArchiveSnapshotV2.cjs');
const { withNativeWriterLock } = require('./nativeReceiptArchive.cjs');

const ZERO_HASH = '0'.repeat(64);
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const MAX_RECORD_BYTES = 16 * 1024;
const MAX_RECORDS = 8192;
const OUTCOME_KEYS = [
  'version','sequence','authorizationId','nonce','capabilitySha256',
  'ownerSubject','sessionBindingSha256','keyId','archiveId','snapshotId',
  'expectedGeneration','expectedManifestSha256','outcome','completedAt',
  'verificationReceiptSha256','failureCode','failureEvidenceSha256',
  'previousHash','hash'
];
const STATUS_KEYS = [
  'version','keyId','issuer','audience','authorizationId','capabilitySha256',
  'ownerSubject','sessionBindingSha256','nonce','issuedAt','expiresAt',
  'operation','archiveId'
];

function fail(code) { const e = new Error(code); e.code = code; throw e; }
function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function ordered(value, keys) { const out = {}; for (const k of keys) out[k] = value[k]; return out; }
function iso(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return NaN;
  const n = Date.parse(value);
  return Number.isFinite(n) && new Date(n).toISOString() === value ? n : NaN;
}
function recordBody(record) { return ordered(record, OUTCOME_KEYS.filter(k => k !== 'hash')); }
function outcomeName(sequence) { return 'outcome-' + String(sequence).padStart(12,'0') + '.rec'; }
function signStatusAuthorizationV2(payload, privateKey) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) fail('status_authorization_invalid');
  const canonical = ordered(payload, STATUS_KEYS);
  return { payload: canonical, signature: crypto.sign(null, Buffer.from(JSON.stringify(canonical)), privateKey).toString('base64') };
}
function verifyStatusAuthorizationV2(auth, publicKeys, expected, now = Date.now()) {
  if (!auth || typeof auth !== 'object' || Array.isArray(auth) ||
      Object.keys(auth).length !== 2 || !Object.hasOwn(auth,'payload') || !Object.hasOwn(auth,'signature')) fail('status_authorization_invalid_shape');
  const p = auth.payload;
  if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).length !== STATUS_KEYS.length ||
      STATUS_KEYS.some(k => !Object.hasOwn(p,k)) || JSON.stringify(ordered(p,STATUS_KEYS)) !== JSON.stringify(p)) fail('status_authorization_invalid_payload');
  if (p.version !== 2 || p.operation !== 'archive.status' ||
      p.issuer !== expected.issuer || p.audience !== expected.audience ||
      p.ownerSubject !== expected.ownerSubject || p.archiveId !== expected.archiveId ||
      !UUID.test(p.authorizationId || '') || !HASH.test(p.capabilitySha256 || '') ||
      !HASH.test(p.sessionBindingSha256 || '') || !UUID.test(p.nonce || '') ||
      typeof p.keyId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(p.keyId)) fail('status_authorization_scope_invalid');
  const issued = iso(p.issuedAt), expires = iso(p.expiresAt);
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || issued > now + 2000 || expires <= now || expires <= issued || expires-issued > 30000) fail('status_authorization_expired_or_invalid_time');
  if (!publicKeys || !Object.hasOwn(publicKeys,p.keyId)) fail('status_authorization_unknown_key');
  let key;
  try { key = crypto.createPublicKey(publicKeys[p.keyId]); } catch { fail('status_authorization_invalid_key'); }
  if (key.asymmetricKeyType !== 'ed25519' || typeof auth.signature !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(auth.signature)) fail('status_authorization_invalid_signature');
  const sig = Buffer.from(auth.signature,'base64');
  if (sig.toString('base64') !== auth.signature || !crypto.verify(null,Buffer.from(JSON.stringify(p)),key,sig)) fail('status_authorization_invalid_signature');
  return p;
}
async function writeAll(file, bytes) {
  let offset=0;
  while(offset<bytes.length) {
    const n=await file.writeAsync(bytes.subarray(offset));
    if(!Number.isSafeInteger(n)||n<=0||n>bytes.length-offset) fail('outcome_journal_write_no_progress');
    offset+=n;
  }
}
async function readNamed(directory,name) {
  const file=await directory.openReadAsync(name);
  try {
    const chunks=[]; let total=0;
    for (;;) {
      const b=await file.readAsync(Math.min(4096,MAX_RECORD_BYTES+1-total));
      if(!b.length) break;
      total+=b.length; if(total>MAX_RECORD_BYTES) fail('outcome_record_too_large');
      chunks.push(b);
    }
    return Buffer.concat(chunks,total);
  } finally { await file.closeAsync(); }
}
async function readOutcomeLedgerV2(directory) {
  await directory.syncAsync();
  const names=(await directory.listAsync()).sort();
  if(names.some(n=>n.startsWith('outcome-stage-'))) return {status:'incomplete_staging',records:[]};
  const files=names.filter(n=>/^outcome-[0-9]{12}\.rec$/.test(n));
  if(files.length!==names.length) return {status:'unexpected_entry',records:[]};
  if(files.length>MAX_RECORDS) return {status:'capacity_exceeded',records:[]};
  const records=[], ids=new Set(), nonces=new Set(); let previous=ZERO_HASH;
  for(let i=0;i<files.length;i++) {
    if(files[i]!==outcomeName(i+1)) return {status:'sequence_gap',records};
    const bytes=await readNamed(directory,files[i]);
    if(!bytes.length||bytes.at(-1)!==10) return {status:'torn_record',records};
    let r;
    try { r=parseJsonStrict(bytes.toString('utf8').slice(0,-1),'outcome_invalid_json'); }
    catch { return {status:'outcome_invalid_json',records}; }
    if(bytes.toString('utf8')!==JSON.stringify(r)+'\n' || !r || typeof r!=='object' || Array.isArray(r) ||
      Object.keys(r).length!==OUTCOME_KEYS.length || JSON.stringify(ordered(r,OUTCOME_KEYS))!==JSON.stringify(r) ||
      OUTCOME_KEYS.some(k=>!Object.hasOwn(r,k)) || r.version!==2 || r.sequence!==i+1 ||
      !UUID.test(r.authorizationId||'') || ids.has(r.authorizationId) ||
      !UUID.test(r.nonce||'') || nonces.has(r.nonce) ||
      !HASH.test(r.capabilitySha256||'') || typeof r.ownerSubject!=='string' || !r.ownerSubject ||
      !HASH.test(r.sessionBindingSha256||'') || typeof r.keyId!=='string' || !r.keyId ||
      typeof r.archiveId!=='string' || !r.archiveId || !UUID.test(r.snapshotId||'') ||
      !Number.isSafeInteger(r.expectedGeneration) || r.expectedGeneration<0 ||
      !HASH.test(r.expectedManifestSha256||'') ||
      !['verified','failed'].includes(r.outcome) || !Number.isFinite(iso(r.completedAt)) ||
      (r.outcome==='verified' && (!HASH.test(r.verificationReceiptSha256||'') || r.failureCode!==null || r.failureEvidenceSha256!==null)) ||
      (r.outcome==='failed' && (typeof r.failureCode!=='string' || !/^[a-z0-9_]{1,96}$/.test(r.failureCode) ||
        !HASH.test(r.failureEvidenceSha256||'') || r.verificationReceiptSha256!==null)) ||
      r.previousHash!==previous || !HASH.test(r.hash||'') ||
      sha256(Buffer.from(JSON.stringify(recordBody(r))))!==r.hash) return {status:'invalid_record_chain',records};
    records.push(r); ids.add(r.authorizationId); nonces.add(r.nonce); previous=r.hash;
  }
  return {status:'clean',records,byAuthorizationId:new Map(records.map(r=>[r.authorizationId,r]))};
}
function bindConsumedRecord(consumed) {
  return consumed && {
    authorizationId:consumed.authorizationId, nonce:consumed.nonce,
    capabilitySha256:consumed.capabilitySha256, ownerSubject:consumed.ownerSubject,
    sessionBindingSha256:consumed.sessionBindingSha256, keyId:consumed.keyId,
    archiveId:consumed.archiveId, snapshotId:consumed.snapshotId,
    expectedGeneration:consumed.expectedGeneration,
    expectedManifestSha256:consumed.expectedManifestSha256
  };
}
async function appendOutcomeUnlocked({directory,nonceLedger,consumed,outcome,verificationReceiptSha256=null,failureCode=null,failureEvidenceSha256=null,fault}) {
  const prior=await readOutcomeLedgerV2(directory);
  if(prior.status!=='clean') fail('outcome_journal_'+prior.status);
  if (!nonceLedger || typeof nonceLedger.readLedger !== 'function') fail('outcome_nonce_ledger_required');
  const nonceState=await nonceLedger.readLedger();
  if (nonceState.status!=='clean') fail('outcome_nonce_ledger_'+nonceState.status);
  const bindingKeys=['nonce','capabilitySha256','ownerSubject','sessionBindingSha256','keyId','archiveId','snapshotId','expectedGeneration','expectedManifestSha256'];
  // Never extend a hash-valid outcome chain whose earlier entries no longer
  // reconcile to exactly one authoritative consumed nonce record.
  for (const priorRecord of prior.records) {
    const sources=nonceState.records.filter(r=>r.authorizationId===priorRecord.authorizationId);
    if (sources.length!==1 || bindingKeys.some(k=>sources[0][k]!==priorRecord[k])) {
      fail('outcome_cross_ledger_binding_mismatch');
    }
  }
  const consumedMatches=nonceState.records.filter(r=>r.authorizationId===consumed?.authorizationId);
  if (consumedMatches.length!==1) fail('outcome_authorization_not_consumed');
  const authoritative=consumedMatches[0];
  if (bindingKeys.some(k=>authoritative[k]!==consumed[k])) fail('outcome_consumed_binding_mismatch');
  const b=bindConsumedRecord(consumed);
  if(!b || !UUID.test(b.authorizationId||'') || !UUID.test(b.nonce||'') ||
    !HASH.test(b.capabilitySha256||'') || !HASH.test(b.sessionBindingSha256||'') ||
    !HASH.test(b.expectedManifestSha256||'') || !UUID.test(b.snapshotId||'') ||
    typeof b.ownerSubject!=='string' || typeof b.archiveId!=='string' ||
    !Number.isSafeInteger(b.expectedGeneration) || b.expectedGeneration<0) fail('outcome_consumed_record_invalid');
  if(prior.byAuthorizationId.has(b.authorizationId)) fail('outcome_already_terminal');
  if(prior.records.some(r=>r.nonce===b.nonce || r.capabilitySha256===b.capabilitySha256 && r.authorizationId!==b.authorizationId)) fail('outcome_duplicate_binding');
  if(outcome==='verified') {
    if(!HASH.test(verificationReceiptSha256||'') || failureCode!==null || failureEvidenceSha256!==null) fail('outcome_verified_fields_invalid');
  } else if(outcome==='failed') {
    if(typeof failureCode!=='string'||!/^[a-z0-9_]{1,96}$/.test(failureCode)||!HASH.test(failureEvidenceSha256||'')||verificationReceiptSha256!==null) fail('outcome_failed_fields_invalid');
  } else fail('outcome_terminal_state_invalid');
  if(prior.records.length>=MAX_RECORDS) fail('outcome_journal_capacity_exceeded');
  const seq=prior.records.length+1;
  const record={version:2,sequence:seq,...b,outcome,completedAt:new Date().toISOString(),
    verificationReceiptSha256,failureCode,failureEvidenceSha256,
    previousHash:prior.records.length?prior.records.at(-1).hash:ZERO_HASH};
  record.hash=sha256(Buffer.from(JSON.stringify(recordBody(record))));
  const stage='outcome-stage-'+b.authorizationId+'-'+String(seq).padStart(12,'0');
  const target=outcomeName(seq), file=await directory.createExclusiveAsync(stage,0o600);
  let open=true;
  try {
    await fault?.('outcome_stage_created');
    await writeAll(file,Buffer.from(JSON.stringify(record)+'\n'));
    await fault?.('outcome_record_written');
    await file.syncAsync();
    await fault?.('outcome_file_synced');
    await file.closeAsync(); open=false;
    await directory.publishAsync(stage,target,true);
    await fault?.('outcome_published');
    await directory.syncAsync();
    await fault?.('outcome_directory_synced');
  } finally { if(open) try { await file.closeAsync(); } catch {} }
  return {version:2,sequence:seq,authorizationId:b.authorizationId,outcome,receiptHash:record.hash};
}
const directoryTails = new WeakMap();
async function appendOutcomeV2(args) {
  const directory=args.directory;
  let release;
  const previous=directoryTails.get(directory)||Promise.resolve();
  const current=new Promise(resolve=>{release=resolve;});
  directoryTails.set(directory,current);
  await previous;
  try {
    if (args.lockRoot) {
      // The native archive writer marker is an atomic mkdir-based inter-process
      // lock. It also drains active readers before the ledger's sequence/hash
      // head is read, so independent broker processes cannot allocate one seq.
      return await withNativeWriterLock(args.lockRoot, () => appendOutcomeUnlocked(args),
        { timeoutMs: args.lockTimeoutMs ?? 10000, pollMs: 10 });
    }
    // Memory-only contract tests may inject a no-op lock. The native broker
    // must always pass lockRoot; absence is rejected on the service path.
    if (typeof args.withLock === 'function') return await args.withLock(() => appendOutcomeUnlocked(args));
    fail('outcome_interprocess_lock_root_required');
  } finally {
    release();
    if(directoryTails.get(directory)===current) directoryTails.delete(directory);
  }
}
async function resolveStatusV2({authorization,publicKeys,expected,nonceLedger,outcomeDirectory,now}) {
  const p=verifyStatusAuthorizationV2(authorization,publicKeys,expected,now);
  const nonce=await nonceLedger.readLedger();
  const outcomes=await readOutcomeLedgerV2(outcomeDirectory);
  if(nonce.status!=='clean'||outcomes.status!=='clean') return {status:'unresolved',reason:'ledger_integrity_unresolved'};
  const consumed=nonce.records.find(r=>r.authorizationId===p.authorizationId);
  if(!consumed) return {status:'unresolved',reason:'authorization_not_found'};
  if(consumed.capabilitySha256!==p.capabilitySha256 || consumed.ownerSubject!==p.ownerSubject ||
    consumed.sessionBindingSha256!==p.sessionBindingSha256 || consumed.archiveId!==p.archiveId) return {status:'unresolved',reason:'authorization_binding_mismatch'};
  for (const record of outcomes.records) {
    const source=nonce.records.find(r=>r.authorizationId===record.authorizationId);
    if (!source || ['nonce','capabilitySha256','ownerSubject','sessionBindingSha256','keyId','archiveId','snapshotId','expectedGeneration','expectedManifestSha256'].some(k=>source[k]!==record[k])) return {status:'unresolved',reason:'cross_ledger_binding_mismatch'};
  }
  const terminal=outcomes.byAuthorizationId.get(p.authorizationId);
  if(!terminal) return {status:'pending',authorizationId:p.authorizationId,capabilitySha256:p.capabilitySha256};
  const keys=['nonce','capabilitySha256','ownerSubject','sessionBindingSha256','keyId','archiveId','snapshotId','expectedGeneration','expectedManifestSha256'];
  if(keys.some(k=>terminal[k]!==consumed[k])) return {status:'unresolved',reason:'cross_ledger_binding_mismatch'};
  return {status:terminal.outcome,authorizationId:terminal.authorizationId,capabilitySha256:terminal.capabilitySha256,receiptHash:terminal.hash,
    verificationReceiptSha256:terminal.verificationReceiptSha256,failureCode:terminal.failureCode,failureEvidenceSha256:terminal.failureEvidenceSha256};
}
module.exports={signStatusAuthorizationV2,verifyStatusAuthorizationV2,readOutcomeLedgerV2,appendOutcomeV2,resolveStatusV2};
