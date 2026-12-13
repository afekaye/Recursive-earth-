'use strict';
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {signStatusAuthorizationV2,verifyStatusAuthorizationV2,readOutcomeLedgerV2,appendOutcomeV2,resolveStatusV2}=require('../helpers/nativeArchiveOutcomeV2.cjs');

class MemoryDirectory {
  constructor(){this.files=new Map();}
  async syncAsync(){}
  async listAsync(){return [...this.files.keys()];}
  async createExclusiveAsync(name){
    if(this.files.has(name)){const e=new Error('exists');e.code='EEXIST';throw e;}
    let bytes=Buffer.alloc(0),closed=false;
    const file={
      writeAsync:async chunk=>{if(closed)throw new Error('closed');bytes=Buffer.concat([bytes,Buffer.from(chunk)]);return chunk.length;},
      syncAsync:async()=>{},
      closeAsync:async()=>{closed=true;this.files.set(name,Buffer.from(bytes));}
    };
    return file;
  }
  async openReadAsync(name){
    const bytes=this.files.get(name);if(!bytes){const e=new Error('missing');e.code='ENOENT';throw e;}
    let offset=0;
    return {readAsync:async n=>{const b=bytes.subarray(offset,offset+n);offset+=b.length;return Buffer.from(b);},closeAsync:async()=>{}};
  }
  async publishAsync(from,to,noReplace){
    if(!this.files.has(from))throw new Error('stage_missing');
    if(noReplace&&this.files.has(to))throw new Error('target_exists');
    this.files.set(to,this.files.get(from));this.files.delete(from);
  }
}
const uuid=()=>crypto.randomUUID();
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const keyPair=crypto.generateKeyPairSync('ed25519');
const consumed={
  authorizationId:uuid(),nonce:uuid(),capabilitySha256:hash('capability'),
  ownerSubject:'test-owner',sessionBindingSha256:hash('session'),
  keyId:'capability-key',archiveId:'test-archive',snapshotId:uuid(),
  expectedGeneration:7,expectedManifestSha256:hash('manifest')
};
const expected={issuer:'test-issuer',audience:'test-broker',ownerSubject:'test-owner',archiveId:'test-archive'};
const publicKeys={'status-key':keyPair.publicKey.export({type:'spki',format:'pem'})};
const privateKey=keyPair.privateKey;
const nonceLedger={status:'clean',records:[{...consumed}] ,async readLedger(){return this;}};
function authorization(overrides={}) {
  const now=Date.now();
  return signStatusAuthorizationV2({
    version:2,keyId:'status-key',issuer:expected.issuer,audience:expected.audience,
    authorizationId:consumed.authorizationId,capabilitySha256:consumed.capabilitySha256,
    ownerSubject:consumed.ownerSubject,sessionBindingSha256:consumed.sessionBindingSha256,
    nonce:uuid(),issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+20000).toISOString(),
    operation:'archive.status',archiveId:expected.archiveId,...overrides
  },privateKey);
}
async function main(){
  const dir=new MemoryDirectory();
  const replayAuthorization=authorization();
  const nonceLedgerBefore=JSON.stringify(nonceLedger.records);
  const pending=await resolveStatusV2({authorization:replayAuthorization,publicKeys,expected,nonceLedger,outcomeDirectory:dir});
  const pendingReplay=await resolveStatusV2({authorization:replayAuthorization,publicKeys,expected,nonceLedger,outcomeDirectory:dir});
  assert.equal(pending.status,'pending');
  assert.deepEqual(pendingReplay,pending,'the same signed status authorization is replayable while valid');
  assert.equal(JSON.stringify(nonceLedger.records),nonceLedgerBefore,'status reads do not consume or mutate nonce records');

  const receipt=await appendOutcomeV2({withLock:work=>work(),directory:dir,nonceLedger,consumed,outcome:'verified',verificationReceiptSha256:hash('verification receipt')});
  assert.equal(receipt.outcome,'verified');
  const verified=await resolveStatusV2({authorization:replayAuthorization,publicKeys,expected,nonceLedger,outcomeDirectory:dir});
  const verifiedReplay=await resolveStatusV2({authorization:replayAuthorization,publicKeys,expected,nonceLedger,outcomeDirectory:dir});
  assert.equal(verified.status,'verified');
  assert.equal(verified.receiptHash,receipt.receiptHash);
  assert.deepEqual(verifiedReplay,verified,'replayed status reads return the same durable terminal receipt');
  assert.equal(JSON.stringify(nonceLedger.records),nonceLedgerBefore,'terminal status reads remain read-only');

  const mismatchedLedger={status:'clean',records:[{...consumed,expectedGeneration:consumed.expectedGeneration+1}],async readLedger(){return this;}};
  const crossLedger=await resolveStatusV2({authorization:replayAuthorization,publicKeys,expected,nonceLedger:mismatchedLedger,outcomeDirectory:dir});
  assert.deepEqual(crossLedger,{status:'unresolved',reason:'cross_ledger_binding_mismatch'});

  const appendGuardDir=new MemoryDirectory();
  const appendGuardSource={status:'clean',records:[{...consumed}],async readLedger(){return this;}};
  await appendOutcomeV2({withLock:work=>work(),directory:appendGuardDir,nonceLedger:appendGuardSource,consumed,outcome:'verified',verificationReceiptSha256:hash('first')});
  appendGuardSource.records[0].expectedGeneration++;
  const nextConsumed={...consumed,authorizationId:uuid(),nonce:uuid(),capabilitySha256:hash('next capability'),snapshotId:uuid()};
  appendGuardSource.records.push({...nextConsumed});
  await assert.rejects(
    ()=>appendOutcomeV2({withLock:work=>work(),directory:appendGuardDir,nonceLedger:appendGuardSource,consumed:nextConsumed,outcome:'verified',verificationReceiptSha256:hash('second')}),
    /outcome_cross_ledger_binding_mismatch/,
    'a new terminal record must not extend an outcome chain whose prior record no longer matches the authoritative nonce ledger'
  );

  const expired=signStatusAuthorizationV2({
    version:2,keyId:'status-key',issuer:expected.issuer,audience:expected.audience,
    authorizationId:consumed.authorizationId,capabilitySha256:consumed.capabilitySha256,
    ownerSubject:consumed.ownerSubject,sessionBindingSha256:consumed.sessionBindingSha256,
    nonce:uuid(),issuedAt:new Date(Date.now()-40000).toISOString(),
    expiresAt:new Date(Date.now()-10000).toISOString(),operation:'archive.status',archiveId:expected.archiveId
  },privateKey);
  assert.throws(()=>verifyStatusAuthorizationV2(expired,publicKeys,expected),/status_authorization_expired_or_invalid_time/);

  await assert.rejects(()=>appendOutcomeV2({withLock:work=>work(),directory:dir,nonceLedger,consumed,outcome:'verified',verificationReceiptSha256:hash('second')}),/outcome_already_terminal/);

  const interrupted=new MemoryDirectory();
  const crashedConsumed={...consumed,authorizationId:uuid(),nonce:uuid()};
  const crashedLedger={status:'clean',records:[crashedConsumed],async readLedger(){return this;}};
  await assert.rejects(()=>appendOutcomeV2({withLock:work=>work(),directory:interrupted,nonceLedger:crashedLedger,consumed:crashedConsumed,outcome:'verified',verificationReceiptSha256:hash('x'),fault:stage=>{if(stage==='outcome_record_written')throw new Error('injected_crash');}}),/injected_crash/);
  assert.equal((await readOutcomeLedgerV2(interrupted)).status,'incomplete_staging');

  const tampered=new MemoryDirectory();
  await appendOutcomeV2({withLock:work=>work(),directory:tampered,nonceLedger,consumed,outcome:'verified',verificationReceiptSha256:hash('receipt')});
  const file=[...tampered.files.keys()][0];const bytes=Buffer.from(tampered.files.get(file));bytes[10]^=1;tampered.files.set(file,bytes);
  assert.equal((await readOutcomeLedgerV2(tampered)).status,'outcome_invalid_json');

  const failedDir=new MemoryDirectory(), failedConsumed={...consumed,authorizationId:uuid(),nonce:uuid()};
  const failedLedger={status:'clean',records:[failedConsumed],async readLedger(){return this;}};
  await appendOutcomeV2({withLock:work=>work(),directory:failedDir,nonceLedger:failedLedger,consumed:failedConsumed,outcome:'failed',failureCode:'snapshot_digest_mismatch',failureEvidenceSha256:hash('evidence')});
  const failedAuth=authorization({authorizationId:failedConsumed.authorizationId,capabilitySha256:failedConsumed.capabilitySha256});
  const failed=await resolveStatusV2({authorization:failedAuth,publicKeys,expected,nonceLedger:failedLedger,outcomeDirectory:failedDir});
  assert.equal(failed.status,'failed');

  const wrong=authorization({ownerSubject:'not-owner'});
  assert.throws(()=>require('../helpers/nativeArchiveOutcomeV2.cjs').verifyStatusAuthorizationV2(wrong,publicKeys,expected),/status_authorization_scope_invalid/);
  const badSig={...authorization(),signature:Buffer.alloc(64).toString('base64')};
  assert.throws(()=>require('../helpers/nativeArchiveOutcomeV2.cjs').verifyStatusAuthorizationV2(badSig,publicKeys,expected),/status_authorization_invalid_signature/);
  process.stdout.write('PASS: outcome ledger pending/verified/failed, bounded status replay, cross-ledger mismatch, expiry, duplicate terminal, staging crash, tamper and status authorization.\\n');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
