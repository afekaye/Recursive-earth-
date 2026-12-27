import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
type NativeTxn={acquireLock(file:string):number;releaseLock(fd:number):void;atomicWriteAt(dir:string,name:string,data:Buffer):void;renameAt(dir:string,from:string,to:string):void;unlinkAt(dir:string,name:string):void};
const require=createRequire(import.meta.url);
const native=require('../build/Release/recursive_earth_txn.node') as NativeTxn;
const TX_ID=/^[A-Za-z0-9_-]{8,128}$/;
const BASENAME=/^[A-Za-z0-9_.-]{1,180}$/;
const PREFIX='re-txn-',GENERATION='root-generation.json';
export interface FileIdentity{dev:string;ino:string;size:string;digest:string}
export interface ParticipantWrite{root:string;target:string;bytes:Buffer;expected:FileIdentity|null}
export interface RootReceipt{version:1;transactionId:string;generation:number;intentHash:string;participants:Array<{rootIndex:number;target:string;digest:string;identity:FileIdentity}>;receiptHash:string}
interface Participant{rootIndex:number;target:string;stage:string;digest:string;expected:FileIdentity|null}
interface Journal{version:1;transactionId:string;state:'PREPARED'|'COMMIT_DECIDED'|'COMMITTED'|'ABORTED';expectedGeneration:number;generation:number;intentHash:string;participants:Participant[];receipt?:RootReceipt}
export class RootTransactionConflict extends Error{}
export class RootTransactionIntegrityError extends Error{}
const hash=(b:Buffer|string)=>crypto.createHash('sha256').update(b).digest('hex');
const json=(v:unknown)=>JSON.stringify(v);
const safe=(s:string)=>BASENAME.test(s)&&s!=='.'&&s!=='..'&&!s.includes('/')&&!s.includes('\\');
function readFile(dir:string,name:string):{bytes:Buffer;identity:FileIdentity}|null{
 let fd:number;try{fd=fs.openSync(path.join(dir,name),fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;}
 try{const st=fs.fstatSync(fd,{bigint:true});if(!st.isFile())throw new RootTransactionIntegrityError('Not a regular file');const bytes=fs.readFileSync(fd);return{bytes,identity:{dev:String(st.dev),ino:String(st.ino),size:String(st.size),digest:hash(bytes)}};}finally{fs.closeSync(fd);}
}
function same(a:FileIdentity|null,b:FileIdentity|null){return a===null?b===null:b!==null&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.digest===b.digest;}
function writeJson(api:NativeTxn,dir:string,name:string,v:unknown){api.atomicWriteAt(dir,name,Buffer.from(json(v)));}
function parse(raw:Buffer):Journal{
 if(raw.length>1024*1024)throw new RootTransactionIntegrityError('Journal too large');const j=JSON.parse(raw.toString('utf8')) as Journal;
 if(!j||j.version!==1||!TX_ID.test(j.transactionId)||!['PREPARED','COMMIT_DECIDED','COMMITTED','ABORTED'].includes(j.state)||!Number.isSafeInteger(j.expectedGeneration)||j.expectedGeneration<0||!Number.isSafeInteger(j.generation)||j.generation<0||!Array.isArray(j.participants)||j.participants.length<2||j.participants.length>32||!/^[0-9a-f]{64}$/.test(j.intentHash))throw new RootTransactionIntegrityError('Invalid journal schema');
 for(const p of j.participants)if(!Number.isSafeInteger(p.rootIndex)||p.rootIndex<0||!safe(p.target)||!safe(p.stage)||!/^[0-9a-f]{64}$/.test(p.digest))throw new RootTransactionIntegrityError('Invalid participant schema');return j;
}
export class CrossDirectoryRootCoordinator{
 private readonly control:string;private readonly roots:string[];private readonly lock:string;
 constructor(control:string,roots:string[],private readonly api:NativeTxn=native){
  fs.mkdirSync(control,{recursive:true,mode:0o700});this.control=fs.realpathSync(control);
  if(roots.length<2||roots.length>32)throw new TypeError('2..32 participant roots required');
  this.roots=[...new Set(roots.map(x=>fs.realpathSync(x)))];if(this.roots.length!==roots.length)throw new TypeError('Participant roots must be distinct');
  this.lock=path.join(this.control,'.root-transaction.lock');
 }
 private locked<T>(fn:()=>T):T{const fd=this.api.acquireLock(this.lock);try{return fn();}finally{this.api.releaseLock(fd);}}
 private generation(){const f=readFile(this.control,GENERATION);if(!f)return{generation:0,receiptHash:null as string|null};const v=JSON.parse(f.bytes.toString()) as {version:number;generation:number;receiptHash:string|null};if(v.version!==1||!Number.isSafeInteger(v.generation)||v.generation<0||!(v.receiptHash===null||/^[0-9a-f]{64}$/.test(v.receiptHash)))throw new RootTransactionIntegrityError('Invalid generation record');return{generation:v.generation,receiptHash:v.receiptHash};}
 private journalName(id:string){return PREFIX+id+'.json';}
 private save(j:Journal){writeJson(this.api,this.control,this.journalName(j.transactionId),j);}
 private journals(){return fs.readdirSync(this.control).filter(n=>n.startsWith(PREFIX)&&n.endsWith('.json')).sort().map(n=>parse(fs.readFileSync(path.join(this.control,n))));}
 private receipt(j:Journal):RootReceipt{
  const participants=j.participants.map(p=>{const f=readFile(this.roots[p.rootIndex],p.target);if(!f||f.identity.digest!==p.digest)throw new RootTransactionIntegrityError('Published digest mismatch');return{rootIndex:p.rootIndex,target:p.target,digest:p.digest,identity:f.identity};});
  const core={version:1 as const,transactionId:j.transactionId,generation:j.generation,intentHash:j.intentHash,participants};return{...core,receiptHash:hash(json(core))};
 }
 private finish(j:Journal):RootReceipt{
  for(const p of j.participants){const dir=this.roots[p.rootIndex],target=readFile(dir,p.target);if(target?.identity.digest===p.digest){try{this.api.unlinkAt(dir,p.stage);}catch{}continue;}
   const staged=readFile(dir,p.stage);if(!staged||staged.identity.digest!==p.digest)throw new RootTransactionIntegrityError('Missing staged bytes; divergent target preserved');
   if(target&&!same(target.identity,p.expected))throw new RootTransactionConflict('Third-state target preserved');
   if(!target&&p.expected!==null)throw new RootTransactionConflict('Predecessor disappeared; refusing publish');
   this.api.renameAt(dir,p.stage,p.target);
  }
  const receipt=this.receipt(j);writeJson(this.api,this.control,GENERATION,{version:1,generation:j.generation,receiptHash:receipt.receiptHash});j.state='COMMITTED';j.receipt=receipt;this.save(j);return receipt;
 }
 private recoverLocked(){
  for(const j of this.journals()){
   if(j.state==='PREPARED'){for(const p of j.participants)try{this.api.unlinkAt(this.roots[p.rootIndex],p.stage);}catch{}j.state='ABORTED';this.save(j);}
   else if(j.state==='COMMIT_DECIDED')this.finish(j);
   else if(j.state==='COMMITTED'){const r=this.receipt(j);if(!j.receipt||j.receipt.receiptHash!==r.receiptHash)throw new RootTransactionIntegrityError('Receipt mismatch');const g=this.generation();if(g.generation<j.generation)writeJson(this.api,this.control,GENERATION,{version:1,generation:j.generation,receiptHash:r.receiptHash});}
  }
 }
 recover(){this.locked(()=>this.recoverLocked());}
 transact(id:string,expectedGeneration:number,writes:ParticipantWrite[]):RootReceipt{
  if(!TX_ID.test(id))throw new TypeError('Invalid transaction ID');if(!Number.isSafeInteger(expectedGeneration)||expectedGeneration<0)throw new TypeError('Invalid generation');if(!Array.isArray(writes)||writes.length<2||writes.length>this.roots.length)throw new TypeError('At least two roots required');
  return this.locked(()=>{this.recoverLocked();
   const ps=writes.map(w=>{const ix=this.roots.indexOf(fs.realpathSync(w.root));if(ix<0||!safe(w.target))throw new TypeError('Unregistered root or unsafe target');return{rootIndex:ix,target:w.target,stage:'.re-stage-'+id+'-'+ix,digest:hash(w.bytes),expected:w.expected};});
   if(new Set(ps.map(p=>p.rootIndex)).size!==ps.length||new Set(ps.map(p=>p.rootIndex+':'+p.target)).size!==ps.length)throw new TypeError('Participant roots/targets must be unique');
   const intentHash=hash(json({transactionId:id,expectedGeneration,participants:ps.map(p=>({rootIndex:p.rootIndex,target:p.target,digest:p.digest,expected:p.expected}))}));
   const old=this.journals().find(j=>j.transactionId===id);
   if(old?.state==='COMMITTED'&&old.receipt&&old.intentHash===intentHash)return old.receipt;
   if(old)throw new RootTransactionConflict('Transaction ID already used for a different or incomplete intent');
   if(this.generation().generation!==expectedGeneration)throw new RootTransactionConflict('Root-generation CAS failed');
   for(const p of ps){const actual=readFile(this.roots[p.rootIndex],p.target);if(!same(actual?.identity??null,p.expected))throw new RootTransactionConflict('Predecessor identity-and-digest CAS failed');}
   const j:Journal={version:1,transactionId:id,state:'PREPARED',expectedGeneration,generation:expectedGeneration+1,intentHash,participants:ps};
   writes.forEach((w,i)=>this.api.atomicWriteAt(this.roots[ps[i].rootIndex],ps[i].stage,w.bytes));this.save(j);j.state='COMMIT_DECIDED';this.save(j);return this.finish(j);
  });
 }
 read(root:string,target:string){return this.locked(()=>{this.recoverLocked();const ix=this.roots.indexOf(fs.realpathSync(root));if(ix<0||!safe(target))throw new TypeError('Unregistered root or unsafe target');const f=readFile(this.roots[ix],target);if(!f)return null;const g=this.generation();return{bytes:f.bytes,generation:g.generation,receiptHash:g.receiptHash};});}
}
