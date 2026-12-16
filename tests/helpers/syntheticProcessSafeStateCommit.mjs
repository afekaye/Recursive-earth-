import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, rename, rm, mkdir, lstat } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const names={primary:"state.json",last:"state.json.last-good",journal:".state-commit.journal",lock:".state-commit.lock"};
const MAX_JOURNAL_BYTES=2*1024*1024;
const hash=b=>createHash("sha256").update(b).digest("hex");
function linux(){if(process.platform!=="linux")throw Error("synthetic_commit_platform_unsupported_fail_closed")}
async function syncDir(root){const h=await open(root,constants.O_RDONLY|(constants.O_DIRECTORY??0));try{await h.sync()}finally{await h.close()}}
async function writeNew(p,b){const h=await open(p,"wx",0o600);try{await h.writeFile(b);await h.sync()}finally{await h.close()}}
async function replace(root,name,b){const tmp=path.join(root,"."+name+"."+process.pid+"."+Date.now()+".tmp");await writeNew(tmp,b);await rename(tmp,path.join(root,name));await syncDir(root)}
async function exists(p){try{await lstat(p);return true}catch(e){if(e.code==="ENOENT")return false;throw e}}
function crc32(buf){let c=0xffffffff;for(const byte of buf){c^=byte;for(let i=0;i<8;i++)c=(c>>>1)^(0xedb88320&-(c&1))}return(~c)>>>0}
function slot(g){const b=Buffer.alloc(16);b.write("REFG",0);b.writeBigUInt64BE(BigInt(g),4);b.writeUInt32BE(crc32(b.subarray(0,12)),12);return b}
function parseSlot(b){if(b.subarray(0,4).toString()!=="REFG"||b.readUInt32BE(12)!==crc32(b.subarray(0,12)))return null;const g=b.readBigUInt64BE(4);if(g===0n||g>BigInt(Number.MAX_SAFE_INTEGER))return null;return Number(g)}
async function bumpFence(root,identity){
 const p=path.join(root,names.lock),h=await open(p,constants.O_RDWR|constants.O_NOFOLLOW);
 try{
  const st=await h.stat(),named=await lstat(p);
  if(!st.isFile()||st.uid!==process.getuid?.()||st.nlink!==1||(st.mode&0o077)!==0||st.dev!==identity.dev||st.ino!==identity.ino||named.dev!==st.dev||named.ino!==st.ino||named.nlink!==1)throw Error("synthetic_lock_inode_identity_invalid_fail_closed");
  const bytes=Buffer.alloc(32);if(st.size!==0&&st.size!==32)throw Error("synthetic_fencing_ledger_size_invalid_fail_closed");
  if(st.size===32){await h.read(bytes,0,32,0)}
  const a=parseSlot(bytes.subarray(0,16)),b=parseSlot(bytes.subarray(16,32));
  if(a===null&&b===null&&st.size!==0)throw Error("synthetic_fencing_ledger_corrupt_fail_closed");
  if(a!==null&&b!==null&&Math.abs(a-b)!==1)throw Error("synthetic_fencing_ledger_divergent_fail_closed");
  const current=a===null?(b??0):b===null?a:Math.max(a,b);
  if(current>=Number.MAX_SAFE_INTEGER)throw Error("synthetic_fencing_generation_overflow_fail_closed");
  const next=current+1,encoded=slot(next),offset=(next&1)?16:0;
  await h.write(encoded,0,encoded.length,offset);await h.truncate(32);await h.sync();await syncDir(root);
  return next;
 }finally{await h.close()}
}
const holderScript = `const expected=Number(process.argv[1]);if(process.ppid!==expected)process.exit(73);process.stdout.write("READY\\n");const timer=setInterval(()=>{if(process.ppid!==expected)process.exit(0)},10);process.stdin.resume();process.stdin.on("end",()=>{clearInterval(timer);process.exit(0)});`;
async function acquireStableLock(root,options={}){
 linux();await mkdir(root,{recursive:true});
 const lockPath=path.join(root,names.lock);
 let h;
 try{h=await open(lockPath,constants.O_RDWR|constants.O_CREAT|constants.O_NOFOLLOW,0o600)}catch(e){throw Error("synthetic_stable_lock_open_failed_fail_closed",{cause:e})}
 let st;try{st=await h.stat();const named=await lstat(lockPath);if(!st.isFile()||st.uid!==process.getuid?.()||st.nlink!==1||(st.mode&0o077)!==0||named.dev!==st.dev||named.ino!==st.ino||named.nlink!==1)throw Error("synthetic_stable_lock_identity_invalid_fail_closed");await h.sync();await syncDir(root)}finally{await h.close()}
 const identity={dev:st.dev,ino:st.ino};
 const timeoutMs=options.timeoutMs??2500;
 const child=spawn("flock",["-F","-x","-w",String(timeoutMs/1000),lockPath,process.execPath,"-e",holderScript,String(process.pid)],{stdio:["pipe","pipe","pipe"]});
 let stderr="",buffer="",ready=false;
 child.stderr.setEncoding("utf8");child.stderr.on("data",v=>stderr+=v);
 const acquired=new Promise((resolve,reject)=>{
  child.once("error",reject);
  child.once("exit",(code)=>{if(!ready)reject(Error(code===1?"synthetic_stable_lock_timeout_fail_closed":"synthetic_stable_lock_holder_exit_"+code+":"+stderr))});
  child.stdout.setEncoding("utf8");child.stdout.on("data",v=>{buffer+=v;if(buffer.includes("\n")&&!ready){ready=true;resolve()}})
 });
 try{await acquired;const generation=await bumpFence(root,identity);return{child,generation,identity}}
 catch(e){child.stdin.end();if(child.pid&&child.exitCode===null&&child.signalCode===null){try{await new Promise(r=>child.once("exit",r))}catch{}}throw e}
}
async function releaseStableLock(handle){
 handle.child.stdin.end();
 const result=await new Promise((resolve,reject)=>{handle.child.once("error",reject);handle.child.once("exit",(code,signal)=>resolve({code,signal}))});
 if(result.code!==0&&result.code!==null)throw Error("synthetic_stable_lock_release_failed:"+JSON.stringify(result));
}
export async function withSyntheticCommitLock(root,work,options={}){
 const handle=await acquireStableLock(root,options);
 try{await options.fault?.("afterLockAcquired",handle.generation);return await work(handle.generation)}
 finally{try{await options.fault?.("beforeLockRelease",handle.generation)}finally{await releaseStableLock(handle)}}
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
async function recoverJournal(root,fault){
 const jp=path.join(root,names.journal);if(!(await exists(jp)))return;
 const j=parseJournal(await readFile(jp));
 const p=await readImage(root,names.primary),l=await readImage(root,names.last);
 const allowed=new Set([j.oldHash,j.nextHash]);
 if(!allowed.has(hash(p))||!allowed.has(hash(l)))throw Error("synthetic_recovery_ambiguous_image_fail_closed");
 const target=j.phase==="COMMIT_DECIDED"?j.nextBytes:j.oldBytes;
 await fault?.("beforeRecoveryPrimaryReplace",j.phase);
 await replace(root,names.primary,target);
 await fault?.("afterRecoveryPrimaryReplace",j.phase);
 await replace(root,names.last,target);
 await fault?.("afterRecoveryLastGoodReplace",j.phase);
 await syncDir(root);await fault?.("afterRecoveryDirectorySync",j.phase);
 await rm(jp);await syncDir(root);
}
export async function seedSyntheticState(root,state={count:0}){await mkdir(root,{recursive:true});const b=encode(0,state);await writeNew(path.join(root,names.primary),b);await writeNew(path.join(root,names.last),b);await syncDir(root);return decode(b)}
export async function loadSyntheticState(root){return decode(await readImage(root,names.primary))}
export async function commitSyntheticState(root,expectedDigest,state,options={}){
 return withSyntheticCommitLock(root,async()=>{
  await recoverJournal(root,options.fault);const current=await readCurrent(root);
  if(current.value.digest!==expectedDigest)return{status:"conflict",current:current.value};
  if(current.value.generation>=Number.MAX_SAFE_INTEGER)throw Error("synthetic_generation_overflow_fail_closed");
  const oldLast=await readImage(root,names.last),oldLastValue=decode(oldLast);
  if(oldLastValue.digest!==current.value.digest||hash(oldLast)!==hash(current.bytes))throw Error("synthetic_primary_last_good_diverged_fail_closed");
  const next=encode(current.value.generation+1,state);
  await writeJournal(root,journalBytes("PREPARED",current.bytes,next));
  await options.fault?.("afterPreparedJournalSync");
  await replace(root,names.primary,next);
  await options.fault?.("afterPrimaryReplaceSync");
  await writeJournal(root,journalBytes("COMMIT_DECIDED",current.bytes,next));
  await options.fault?.("afterCommitDecidedSync");
  await replace(root,names.last,next);
  await options.fault?.("afterLastGoodReplaceSync");
  await syncDir(root);
  await options.fault?.("afterMirrorDirectorySync");
  await options.fault?.("beforeJournalRemoval");
  await rm(path.join(root,names.journal));await syncDir(root);
  return{status:"committed",state:decode(next)};
 },options);
}
export async function recoverSyntheticState(root,options={}){
 return withSyntheticCommitLock(root,async()=>{await recoverJournal(root,options.fault);const p=await readCurrent(root),l=decode(await readImage(root,names.last));if(p.value.digest!==l.digest)throw Error("synthetic_primary_last_good_diverged_fail_closed");return p.value},options);
}
export async function inspectSyntheticPair(root){const primary=decode(await readImage(root,names.primary)),lastGood=decode(await readImage(root,names.last));return{primary,lastGood,journalPresent:await exists(path.join(root,names.journal)),lockPresent:await exists(path.join(root,names.lock))}}
