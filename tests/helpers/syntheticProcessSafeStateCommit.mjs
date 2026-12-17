import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, rename, rm, mkdir, lstat, mkdtemp } from "node:fs/promises";
import { spawn, execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

const names={primary:"state.json",last:"state.json.last-good",journal:".state-commit.journal",lock:".state-commit.lock"};
const MAX_JOURNAL_BYTES=2*1024*1024;
const hash=b=>createHash("sha256").update(b).digest("hex");
function linux(){if(process.platform!=="linux")throw Error("synthetic_commit_platform_unsupported_fail_closed")}
let nativeHelperPromise;
async function resolveNativeHelper(){
 if(process.env.RE_NATIVE_STATE_LOCK_HELPER)return process.env.RE_NATIVE_STATE_LOCK_HELPER;
 if(!nativeHelperPromise)nativeHelperPromise=(async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"re-native-state-lock-"));
  const output=path.join(dir,"native_state_commit_lock_holder");
  execFileSync("cc",["-std=c11","-Wall","-Wextra","-Werror","-O2","-pthread","-Itests/native","tests/native/native_state_commit_lock.c","tests/native/native_state_commit_lock_holder.c","-o",output],{stdio:"pipe"});
  process.env.RE_NATIVE_STATE_LOCK_HELPER=output;
  return output;
 })();
 return nativeHelperPromise;
}
async function syncDir(root){const h=await open(root,constants.O_RDONLY|(constants.O_DIRECTORY??0));try{await h.sync()}finally{await h.close()}}
async function writeNew(p,b){const h=await open(p,"wx",0o600);try{await h.writeFile(b);await h.sync()}finally{await h.close()}}
async function replace(root,name,b){const tmp=path.join(root,"."+name+"."+process.pid+"."+Date.now()+".tmp");await writeNew(tmp,b);await rename(tmp,path.join(root,name));await syncDir(root)}
async function exists(p){try{await lstat(p);return true}catch(e){if(e.code==="ENOENT")return false;throw e}}
function lineReader(stream){
 let buffer="",lines=[],waiters=[],ended=false,failure=null;
 const deliver=()=>{while(lines.length&&waiters.length)waiters.shift().resolve(lines.shift())};
 stream.setEncoding("utf8");
 stream.on("data",chunk=>{buffer+=chunk;for(;;){const at=buffer.indexOf("\n");if(at<0)break;lines.push(buffer.slice(0,at).replace(/\r$/,""));buffer=buffer.slice(at+1)}deliver()});
 stream.on("end",()=>{ended=true;while(waiters.length)waiters.shift().reject(failure??Error("native_stable_lock_holder_closed_output"))});
 stream.on("error",error=>{failure=error;ended=true;while(waiters.length)waiters.shift().reject(error)});
 return ()=>{if(lines.length)return Promise.resolve(lines.shift());if(failure)return Promise.reject(failure);if(ended)return Promise.reject(Error("native_stable_lock_holder_closed_output"));return new Promise((resolve,reject)=>waiters.push({resolve,reject}))};
}
async function acquireStableLock(root,options={}){
 linux();
 const nativeHelper=await resolveNativeHelper();
 const timeoutMs=options.timeoutMs??2500;
 if(!Number.isInteger(timeoutMs)||timeoutMs<0||timeoutMs>30000)throw Error("native_state_lock_timeout_invalid_fail_closed");
 const dirHandle=await open(root,constants.O_RDONLY|(constants.O_DIRECTORY??0)|constants.O_NOFOLLOW);
 let child;
 try{child=spawn(nativeHelper,[String(timeoutMs)],{stdio:["pipe","pipe","pipe",dirHandle.fd]})}
 finally{await dirHandle.close()}
 let stderr="";
 child.stderr.setEncoding("utf8");child.stderr.on("data",value=>stderr+=value);
 const nextLine=lineReader(child.stdout);
 child.once("error",()=>{});
 let ready;
 try{ready=await nextLine()}
 catch(error){throw Error("native_stable_lock_acquire_failed:"+stderr,{cause:error})}
 const match=/^READY (\d+)$/.exec(ready);
 if(!match)throw Error("native_stable_lock_unexpected_ready:"+ready+":"+stderr);
 const generation=Number(match[1]);
 if(!Number.isSafeInteger(generation)||generation<1)throw Error("native_stable_lock_generation_invalid_fail_closed");
 const assertHeld=async()=>{
  if(child.exitCode!==null||child.signalCode!==null)throw Error("native_stable_lock_holder_exited_fail_closed");
  if(!child.stdin.write("V"))throw Error("native_stable_lock_validation_pipe_closed_fail_closed");
  const line=await nextLine();
  if(line!==`VALID ${generation}`)throw Error("native_stable_lock_validation_failed:"+line+":"+stderr);
 };
 return{child,generation,assertHeld,stderr:()=>stderr};
}
async function releaseStableLock(handle){
 if(handle.child.exitCode===null&&handle.child.signalCode===null)handle.child.stdin.end();
 const result=await new Promise((resolve,reject)=>{
  if(handle.child.exitCode!==null||handle.child.signalCode!==null)return resolve({code:handle.child.exitCode,signal:handle.child.signalCode});
  handle.child.once("error",reject);
  handle.child.once("exit",(code,signal)=>resolve({code,signal}));
 });
 if(result.code!==0)throw Error("native_stable_lock_release_failed:"+JSON.stringify(result)+":"+handle.stderr());
}
export async function withSyntheticCommitLock(root,work,options={}){
 const handle=await acquireStableLock(root,options);
 try{
  await handle.assertHeld();
  await options.fault?.("afterLockAcquired",handle.generation);
  await handle.assertHeld();
  return await work(handle.generation,handle.assertHeld);
 }finally{
  try{await options.fault?.("beforeLockRelease",handle.generation)}
  finally{await releaseStableLock(handle)}
 }
}
function encode(generation,state){const core={version:1,generation,state};return Buffer.from(JSON.stringify({...core,digest:hash(Buffer.from(JSON.stringify(core)))}))}
function decode(bytes){let v;try{v=JSON.parse(bytes.toString("utf8"))}catch{throw Error("synthetic_state_invalid_fail_closed")}if(!v||typeof v!=="object"||Array.isArray(v)||v.version!==1||!Number.isSafeInteger(v.generation)||v.generation<0||!v.state||typeof v.state!=="object"||typeof v.digest!=="string")throw Error("synthetic_state_invalid_fail_closed");const core={version:v.version,generation:v.generation,state:v.state};if(hash(Buffer.from(JSON.stringify(core)))!==v.digest)throw Error("synthetic_state_digest_invalid_fail_closed");return v}
async function readImage(root,name){return readFile(path.join(root,name))}
async function readCurrent(root){const bytes=await readImage(root,names.primary);return{bytes,value:decode(bytes)}}
function journalBytes(phase,oldBytes,nextBytes){
 const core={version:2,phase,oldImage:oldBytes.toString("base64"),nextImage:nextBytes.toString("base64"),oldHash:hash(oldBytes),nextHash:hash(nextBytes)};
 const body=JSON.stringify(core),journal=Buffer.from(JSON.stringify({...core,recordDigest:hash(Buffer.from(body))}));
 if(journal.length>MAX_JOURNAL_BYTES)throw Error("synthetic_journal_writer_size_limit_exceeded_fail_closed");
 return journal;
}
async function writeJournal(root,bytes){const tmp=path.join(root,names.journal+"."+process.pid+"."+Date.now()+".tmp");await writeNew(tmp,bytes);await rename(tmp,path.join(root,names.journal));await syncDir(root)}
function parseJournal(bytes){
 if(bytes.length>MAX_JOURNAL_BYTES)throw Error("synthetic_journal_oversized_fail_closed");
 let j;try{j=JSON.parse(bytes.toString("utf8"))}catch{throw Error("synthetic_journal_invalid_fail_closed")}
 if(j.version!==2||!["PREPARED","COMMIT_DECIDED"].includes(j.phase)||typeof j.oldImage!=="string"||typeof j.nextImage!=="string")throw Error("synthetic_journal_invalid_fail_closed");
 const {recordDigest,...core}=j;if(hash(Buffer.from(JSON.stringify(core)))!==recordDigest)throw Error("synthetic_journal_record_digest_invalid_fail_closed");
 const oldBytes=Buffer.from(j.oldImage,"base64"),nextBytes=Buffer.from(j.nextImage,"base64");
 if(hash(oldBytes)!==j.oldHash||hash(nextBytes)!==j.nextHash)throw Error("synthetic_journal_integrity_fail_closed");
 const oldValue=decode(oldBytes),nextValue=decode(nextBytes);
 if(nextValue.generation!==oldValue.generation+1)throw Error("synthetic_journal_generation_invalid_fail_closed");
 return{...j,oldBytes,nextBytes}
}
async function recoverJournal(root,fault,assertHeld=async()=>{}){
 const jp=path.join(root,names.journal);if(!(await exists(jp)))return;
 await assertHeld();
 const j=parseJournal(await readFile(jp));
 const p=await readImage(root,names.primary),l=await readImage(root,names.last);
 const allowed=new Set([j.oldHash,j.nextHash]);
 if(!allowed.has(hash(p))||!allowed.has(hash(l)))throw Error("synthetic_recovery_ambiguous_image_fail_closed");
 const target=j.phase==="COMMIT_DECIDED"?j.nextBytes:j.oldBytes;
 await assertHeld();await fault?.("beforeRecoveryPrimaryReplace",j.phase);await assertHeld();
 await replace(root,names.primary,target);await assertHeld();
 await fault?.("afterRecoveryPrimaryReplace",j.phase);await assertHeld();
 await replace(root,names.last,target);await assertHeld();
 await fault?.("afterRecoveryLastGoodReplace",j.phase);await assertHeld();
 await syncDir(root);await assertHeld();await fault?.("afterRecoveryDirectorySync",j.phase);
 await assertHeld();await rm(jp);await syncDir(root);await assertHeld();
}
export async function seedSyntheticState(root,state={count:0}){await mkdir(root,{recursive:true});const b=encode(0,state);await writeNew(path.join(root,names.primary),b);await writeNew(path.join(root,names.last),b);await syncDir(root);return decode(b)}
export async function loadSyntheticState(root){return decode(await readImage(root,names.primary))}
export async function commitSyntheticState(root,expectedDigest,state,options={}){
 return withSyntheticCommitLock(root,async(_fence,assertHeld)=>{
  await recoverJournal(root,options.fault,assertHeld);const current=await readCurrent(root);
  if(current.value.digest!==expectedDigest)return{status:"conflict",current:current.value};
  if(current.value.generation>=Number.MAX_SAFE_INTEGER)throw Error("synthetic_generation_overflow_fail_closed");
  const oldLast=await readImage(root,names.last),oldLastValue=decode(oldLast);
  if(oldLastValue.digest!==current.value.digest||hash(oldLast)!==hash(current.bytes))throw Error("synthetic_primary_last_good_diverged_fail_closed");
  const next=encode(current.value.generation+1,state);
  await assertHeld();await writeJournal(root,journalBytes("PREPARED",current.bytes,next));await assertHeld();
  await options.fault?.("afterPreparedJournalSync");
  await assertHeld();await replace(root,names.primary,next);await assertHeld();
  await options.fault?.("afterPrimaryReplaceSync");
  await assertHeld();await writeJournal(root,journalBytes("COMMIT_DECIDED",current.bytes,next));await assertHeld();
  await options.fault?.("afterCommitDecidedSync");
  await assertHeld();await replace(root,names.last,next);await assertHeld();
  await options.fault?.("afterLastGoodReplaceSync");
  await syncDir(root);await assertHeld();
  await options.fault?.("afterMirrorDirectorySync");
  await options.fault?.("beforeJournalRemoval");
  await assertHeld();await rm(path.join(root,names.journal));await syncDir(root);await assertHeld();
  return{status:"committed",state:decode(next)};
 },options);
}
export async function recoverSyntheticState(root,options={}){
 return withSyntheticCommitLock(root,async(_fence,assertHeld)=>{await recoverJournal(root,options.fault,assertHeld);const p=await readCurrent(root),l=decode(await readImage(root,names.last));if(p.value.digest!==l.digest)throw Error("synthetic_primary_last_good_diverged_fail_closed");return p.value},options);
}
export async function inspectSyntheticPair(root){const primary=decode(await readImage(root,names.primary)),lastGood=decode(await readImage(root,names.last));return{primary,lastGood,journalPresent:await exists(path.join(root,names.journal)),lockPresent:await exists(path.join(root,names.lock))}}
