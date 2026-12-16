import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const hash = b => createHash("sha256").update(b).digest("hex");
const names = { primary:"state.json", last:"state.json.last-good", journal:".state-commit.journal", lock:".state-commit.lock", recovery:".state-commit.recovery" };
function linux(){ if(process.platform!=="linux") throw Error("synthetic_commit_platform_unsupported_fail_closed"); }
export async function readSyntheticLinuxProcessIdentity(pid,procRoot="/proc"){
 linux();
 const bootId=(await readFile(path.join(procRoot,"sys/kernel/random/boot_id"),"utf8")).trim();
 if(!/^[0-9a-f-]{36}$/i.test(bootId)) throw Error("synthetic_boot_identity_invalid_fail_closed");
 let line;
 try{line=await readFile(path.join(procRoot,String(pid),"stat"),"utf8")}catch(e){if(e.code==="ENOENT"){const absent=Error("synthetic_process_absent");absent.code="ESYNTHETIC_PROCESS_NOT_FOUND";throw absent}throw e}
 const close=line.lastIndexOf(")");
 if(close<0) throw Error("synthetic_process_identity_invalid");
 const fields=line.slice(close+2).trim().split(/\s+/);
 const state=fields[0],startTicks=fields[19];
 if(!/^\d+$/.test(startTicks||"")) throw Error("synthetic_process_identity_invalid");
 return {pid,bootId,startTicks,state};
}
async function identity(pid){return readSyntheticLinuxProcessIdentity(pid)}
async function exists(p){try{await stat(p);return true}catch(e){if(e.code==="ENOENT")return false;throw e}}
async function syncDir(root){const h=await open(root,constants.O_RDONLY|(constants.O_DIRECTORY??0));try{await h.sync()}finally{await h.close()}}
async function writeNew(p,b){const h=await open(p,"wx",0o600);try{await h.writeFile(b);await h.sync()}finally{await h.close()}}
async function replace(root,name,b){const tmp=path.join(root,"."+name+"."+randomUUID()+".tmp");await writeNew(tmp,b);await rename(tmp,path.join(root,name))}
async function readOwner(lockPath){
 try{const b=await readFile(lockPath);if(b.length>4096)throw Error("lock_owner_oversized");const o=JSON.parse(b);
 if(o.version!==1||typeof o.token!=="string"||!Number.isInteger(o.pid)||typeof o.bootId!=="string"||typeof o.startTicks!=="string")throw Error("lock_owner_invalid");return o;
 }catch(e){if(e.code==="ENOENT")throw Error("synthetic_lock_owner_missing_fail_closed");throw e}
}
async function recoverAbandoned(root,options={}){
 const lockPath=path.join(root,names.lock), marker=path.join(root,names.recovery);let owner;
 try{owner=await readOwner(lockPath)}catch{throw Error("synthetic_lock_ambiguous_owner_fail_closed")}
 try{await mkdir(marker)}catch(e){if(e.code==="EEXIST")throw Error("synthetic_lock_recovery_marker_present_fail_closed");throw e}
 await options.fault?.("afterRecoveryMarkerCreate");
 try{
  const again=await readOwner(lockPath);
  if(again.token!==owner.token||again.pid!==owner.pid||again.bootId!==owner.bootId||again.startTicks!==owner.startTicks)throw Error("synthetic_lock_owner_changed_fail_closed");
  let live=false;try{const seen=await identity(owner.pid);live=seen.bootId===owner.bootId&&seen.startTicks===owner.startTicks&&seen.state!=="Z"&&seen.state!=="X"}catch(e){if(e.code!=="ESYNTHETIC_PROCESS_NOT_FOUND")throw e}
  if(live)throw Error("synthetic_lock_owner_still_live_fail_closed");
  await rm(lockPath);await syncDir(root);
 }finally{await rm(marker,{recursive:true,force:true});await syncDir(root)}
}
export async function withSyntheticCommitLock(root,work,options={}){
 linux();const lockPath=path.join(root,names.lock),token=randomUUID(),staging=path.join(root,names.lock+".init-"+token),me=await identity(process.pid),deadline=Date.now()+(options.timeoutMs??2500);let acquired=false;
 while(!acquired){
  let staged=false;
  try{
   await writeNew(staging,Buffer.from(JSON.stringify({version:1,token,...me})));staged=true;
   await options.fault?.("afterLockOwnerStaged");
   try{
    await link(staging,lockPath);acquired=true;await options.fault?.("afterLockClaimPublished");
   }catch(e){
    if(e.code!=="EEXIST")throw e;
    await rm(staging,{force:true});staged=false;
    if(Date.now()>=deadline){await recoverAbandoned(root,options);continue}
    await delay(Math.min(options.pollMs??10,Math.max(1,deadline-Date.now())));
   }
   if(acquired){await rm(staging);staged=false;await options.fault?.("afterLockStagingUnlink");await options.fault?.("beforeLockDirectorySync");await syncDir(root)}
  }catch(e){
   let cleanupError;
   if(acquired){
    try{
     const owner=await readOwner(lockPath);
     if(owner.token!==token)throw Error("synthetic_lock_ownership_changed_fail_closed");
     await rm(lockPath);await syncDir(root);acquired=false;
    }catch(error){cleanupError=error}
   }
   if(staged){
    try{await rm(staging,{force:true})}catch(error){cleanupError??=error}
   }
   if(cleanupError)throw new AggregateError([e,cleanupError],"synthetic_lock_acquisition_cleanup_uncertain_fail_closed");
   throw e;
  }
 }
 try{return await work()}finally{const owner=await readOwner(lockPath);if(owner.token!==token)throw Error("synthetic_lock_ownership_changed_fail_closed");await rm(lockPath);await syncDir(root)}
}
function encode(generation,state){const core={version:1,generation,state};return Buffer.from(JSON.stringify({...core,digest:hash(Buffer.from(JSON.stringify(core)))}))}
function decode(bytes){let v;try{v=JSON.parse(bytes.toString("utf8"))}catch{throw Error("synthetic_state_invalid_fail_closed")}if(!v||typeof v!=="object"||Array.isArray(v)||v.version!==1||!Number.isSafeInteger(v.generation)||v.generation<0||!v.state||typeof v.state!=="object"||typeof v.digest!=="string")throw Error("synthetic_state_invalid_fail_closed");const core={version:v.version,generation:v.generation,state:v.state};if(hash(Buffer.from(JSON.stringify(core)))!==v.digest)throw Error("synthetic_state_digest_invalid_fail_closed");return v}
async function readCurrent(root){const bytes=await readFile(path.join(root,names.primary));return{bytes,value:decode(bytes)}}
async function recoverJournal(root,fault){
 const jp=path.join(root,names.journal);if(!(await exists(jp)))return;
 const b=await readFile(jp);if(b.length>2*1024*1024)throw Error("synthetic_journal_oversized_fail_closed");
 const j=JSON.parse(b);if(j.version!==1||typeof j.oldPrimary!=="string"||typeof j.oldLast!=="string"||typeof j.next!=="string")throw Error("synthetic_journal_invalid_fail_closed");
 const oldP=Buffer.from(j.oldPrimary,"base64"),oldL=Buffer.from(j.oldLast,"base64"),next=Buffer.from(j.next,"base64");
 if(hash(oldP)!==j.oldHash||hash(oldL)!==j.oldLastHash||hash(next)!==j.nextHash)throw Error("synthetic_journal_integrity_fail_closed");
 const oldPrimaryValue=decode(oldP),oldLastValue=decode(oldL),nextValue=decode(next);
 if(j.oldHash!==j.oldLastHash||oldPrimaryValue.digest!==oldLastValue.digest||oldPrimaryValue.generation!==oldLastValue.generation||nextValue.generation!==oldPrimaryValue.generation+1)throw Error("synthetic_journal_generation_or_pair_inconsistent_fail_closed");
 let current;try{current=await readFile(path.join(root,names.primary))}catch{current=Buffer.alloc(0)}
 let currentLast;try{currentLast=await readFile(path.join(root,names.last))}catch{currentLast=Buffer.alloc(0)}
 const currentLastHash=hash(currentLast);
 if(currentLastHash!==j.oldLastHash&&currentLastHash!==j.nextHash)throw Error("synthetic_recovery_last_good_ambiguous_fail_closed");
 if(hash(current)===j.nextHash){await fault?.("beforeRecoveryLastGood");await replace(root,names.last,next)}
 else if(hash(current)===j.oldHash){await fault?.("beforeRecoveryRollback");await replace(root,names.primary,oldP);await replace(root,names.last,oldL)}
 else throw Error("synthetic_recovery_ambiguous_fail_closed");
 await syncDir(root);await fault?.("afterRecoveryDirectorySync");await rm(jp);await syncDir(root);
}
export async function seedSyntheticState(root,state={count:0}){
 await mkdir(root,{recursive:true});const b=encode(0,state);await writeNew(path.join(root,names.primary),b);await writeNew(path.join(root,names.last),b);await syncDir(root);return decode(b);
}
export async function loadSyntheticState(root){return decode(await readFile(path.join(root,names.primary)))}
export async function commitSyntheticState(root,expectedDigest,state,options={}){
 return withSyntheticCommitLock(root,async()=>{
  await recoverJournal(root,options.fault);const current=await readCurrent(root);
  if(current.value.digest!==expectedDigest)return{status:"conflict",current:current.value};
  if(current.value.generation>=Number.MAX_SAFE_INTEGER)throw Error("synthetic_generation_overflow_fail_closed");
  const next=encode(current.value.generation+1,state),oldLast=await readFile(path.join(root,names.last));const oldLastValue=decode(oldLast);if(oldLastValue.digest!==current.value.digest||hash(oldLast)!==hash(current.bytes))throw Error("synthetic_primary_last_good_diverged_fail_closed");
  const j={version:1,oldPrimary:current.bytes.toString("base64"),oldLast:oldLast.toString("base64"),next:next.toString("base64"),oldHash:hash(current.bytes),oldLastHash:hash(oldLast),nextHash:hash(next)};
  const jp=path.join(root,names.journal),tmp=jp+"."+randomUUID()+".tmp";await writeNew(tmp,Buffer.from(JSON.stringify(j)));await rename(tmp,jp);await syncDir(root);
  await options.fault?.("afterJournal");await replace(root,names.primary,next);await options.fault?.("afterPrimaryReplace");
  await replace(root,names.last,next);await options.fault?.("afterLastGoodReplace");await syncDir(root);await options.fault?.("afterDirectorySync");
  await rm(jp);await syncDir(root);return{status:"committed",state:decode(next)};
 },options);
}
export async function recoverSyntheticState(root,options={}){
 return withSyntheticCommitLock(root,async()=>{await recoverJournal(root,options.fault);const p=await readCurrent(root),l=decode(await readFile(path.join(root,names.last)));if(p.value.digest!==l.digest)throw Error("synthetic_primary_last_good_diverged_fail_closed");return p.value},options);
}
export async function inspectSyntheticPair(root){
 const p=decode(await readFile(path.join(root,names.primary))),l=decode(await readFile(path.join(root,names.last)));return{primary:p,lastGood:l,journalPresent:await exists(path.join(root,names.journal))};
}
