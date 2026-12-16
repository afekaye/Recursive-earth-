import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {spawn, type ChildProcess} from "node:child_process";
import {access,mkdtemp,rm,readFile,writeFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {setTimeout as delay} from "node:timers/promises";
import {commitSyntheticState,inspectSyntheticPair,loadSyntheticState,recoverSyntheticState,seedSyntheticState,withSyntheticCommitLock} from "./helpers/syntheticProcessSafeStateCommit.mjs";
const helper=path.resolve("tests/helpers/syntheticProcessSafeStateCommit.mjs");
async function fixture(){const root=await mkdtemp(path.join(os.tmpdir(),"re-stable-state-"));const initial=await seedSyntheticState(root,{count:0});return{root,initial,close:()=>rm(root,{recursive:true,force:true})}}
function child(code:string,args:string[]):ChildProcess{return spawn(process.execPath,["--input-type=module","-e",code,...args],{stdio:["ignore","pipe","pipe"]})}
async function result(p:ChildProcess):Promise<{code:number|null;out:string;err:string}>{let out="",err="";p.stdout?.on("data",(b:Buffer)=>out+=b.toString());p.stderr?.on("data",(b:Buffer)=>err+=b.toString());const code=await new Promise<number|null>((resolve,reject)=>{p.once("error",reject);p.once("exit",value=>resolve(value))});return{code,out,err}}
async function waitFor(p:string):Promise<boolean>{for(let i=0;i<400;i++){try{await access(p);return true}catch{}await delay(10)}return false}
test("one persistent lock inode serializes writers and increments fencing epochs",async()=>{const f=await fixture();try{let ino:number|undefined;await withSyntheticCommitLock(f.root,async(g:number)=>{assert.equal(g,1);ino=(await (await import("node:fs/promises")).stat(path.join(f.root,".state-commit.lock"))).ino});await withSyntheticCommitLock(f.root,async(g:number)=>{assert.equal(g,2);assert.equal((await (await import("node:fs/promises")).stat(path.join(f.root,".state-commit.lock"))).ino,ino)});assert.equal((await inspectSyntheticPair(f.root)).lockPresent,true)}finally{await f.close()}});
test("exception and cleanup-hook failure release the same kernel lock without unlinking it",async()=>{const f=await fixture();try{await assert.rejects(withSyntheticCommitLock(f.root,async()=>{throw Error("work-fault")}),/work-fault/);await assert.rejects(withSyntheticCommitLock(f.root,async()=>{}, {fault:(phase:string)=>{if(phase==="beforeLockRelease")throw Error("cleanup-hook-fault")}}),/cleanup-hook-fault/);const r=await commitSyntheticState(f.root,f.initial.digest,{count:1});assert.equal(r.status,"committed");assert.equal((await inspectSyntheticPair(f.root)).lockPresent,true)}finally{await f.close()}});
test("stale compare-and-swap cannot overwrite a committed state",async()=>{const f=await fixture();try{const r=await commitSyntheticState(f.root,f.initial.digest,{count:1});assert.equal(r.status,"committed");const stale=await commitSyntheticState(f.root,f.initial.digest,{count:2});assert.equal(stale.status,"conflict");assert.equal((await loadSyntheticState(f.root)).state.count,1)}finally{await f.close()}});
test("child-process SIGKILL restart matrix follows durable COMMIT_DECIDED boundary",async()=>{const phases:Array<[string,number]>=[["afterPreparedJournalSync",0],["afterPrimaryReplaceSync",0],["afterCommitDecidedSync",1],["afterLastGoodReplaceSync",1],["afterMirrorDirectorySync",1],["beforeJournalRemoval",1]];for(const [phase,expected] of phases){const f=await fixture();let p:ChildProcess|undefined;try{const marker=path.join(f.root,"phase.marker");const code="import {pathToFileURL} from 'node:url';const m=await import(pathToFileURL(process.argv[1]));await m.commitSyntheticState(process.argv[2],process.argv[3],{count:9},{fault:async p=>{if(p===process.argv[4]){await import('node:fs/promises').then(fs=>fs.writeFile(process.argv[5],p));await new Promise(()=>{})}}});";p=child(code,[helper,f.root,f.initial.digest,phase,marker]);assert.equal(await waitFor(marker),true,"reached "+phase);p.kill("SIGKILL");await result(p);p=undefined;const recovered=await recoverSyntheticState(f.root);assert.equal(recovered.generation,expected?1:0,phase);assert.equal(recovered.state.count,expected?9:0,phase);const pair=await inspectSyntheticPair(f.root);assert.equal(pair.primary.digest,pair.lastGood.digest);assert.equal(pair.journalPresent,false)}finally{if(p)p.kill("SIGKILL");await f.close()}}});
test("a killed lock owner releases kernel flock; the persistent inode is reused",async()=>{const f=await fixture();let p:ChildProcess|undefined;try{const marker=path.join(f.root,"locked.marker");const code="import {pathToFileURL} from 'node:url';const m=await import(pathToFileURL(process.argv[1]));await m.withSyntheticCommitLock(process.argv[2],async()=>{await import('node:fs/promises').then(fs=>fs.writeFile(process.argv[3],'locked'));await new Promise(()=>{})});";p=child(code,[helper,f.root,marker]);assert.equal(await waitFor(marker),true);const before=await (await import("node:fs/promises")).stat(path.join(f.root,".state-commit.lock"));p.kill("SIGKILL");await result(p);p=undefined;const r=await commitSyntheticState(f.root,f.initial.digest,{count:3},{timeoutMs:3000});assert.equal(r.status,"committed");const after=await (await import("node:fs/promises")).stat(path.join(f.root,".state-commit.lock"));assert.equal(after.ino,before.ino)}finally{if(p)p.kill("SIGKILL");await f.close()}});
test("competing recovery actors serialize through the same stable lock",async()=>{const f=await fixture();let a:ChildProcess|undefined,b:ChildProcess|undefined;try{await assert.rejects(commitSyntheticState(f.root,f.initial.digest,{count:4},{fault:(phase:string)=>{if(phase==="afterPreparedJournalSync")throw Error("leave-prepared")}}),/leave-prepared/);const code="import {pathToFileURL} from 'node:url';const m=await import(pathToFileURL(process.argv[1]));const r=await m.recoverSyntheticState(process.argv[2]);console.log(JSON.stringify({generation:r.generation,count:r.state.count}));";a=child(code,[helper,f.root]);b=child(code,[helper,f.root]);const [ra,rb]=await Promise.all([result(a),result(b)]);a=b=undefined;assert.equal(ra.code,0,ra.err);assert.equal(rb.code,0,rb.err);assert.deepEqual(JSON.parse(ra.out.trim()),{generation:0,count:0});assert.deepEqual(JSON.parse(rb.out.trim()),{generation:0,count:0});const pair=await inspectSyntheticPair(f.root);assert.equal(pair.journalPresent,false);assert.equal(pair.primary.digest,pair.lastGood.digest)}finally{if(a)a.kill("SIGKILL");if(b)b.kill("SIGKILL");await f.close()}});
test("corrupt journal fails closed without deleting recovery evidence",async()=>{const f=await fixture();try{await assert.rejects(commitSyntheticState(f.root,f.initial.digest,{count:5},{fault:(phase:string)=>{if(phase==="afterPreparedJournalSync")throw Error("prepared")}}),/prepared/);const jp=path.join(f.root,".state-commit.journal"),j=JSON.parse(await readFile(jp,"utf8"));j.recordDigest="0".repeat(64);await writeFile(jp,JSON.stringify(j));await assert.rejects(recoverSyntheticState(f.root),/record_digest/);assert.equal((await inspectSyntheticPair(f.root)).journalPresent,true)}finally{await f.close()}});
test("journal writer enforces the same two-megabyte recovery bound",async()=>{const f=await fixture();try{const huge={data:"x".repeat(2*1024*1024)};await assert.rejects(commitSyntheticState(f.root,f.initial.digest,huge),/writer_size_limit/);assert.equal((await inspectSyntheticPair(f.root)).journalPresent,false);assert.equal((await loadSyntheticState(f.root)).generation,0)}finally{await f.close()}});

test("descriptor-bound native capability rejects lock pathname substitution",async()=>{const f=await fixture();try{await assert.rejects(withSyntheticCommitLock(f.root,async(_g:number,assertHeld:()=>Promise<void>)=>{const lockPath=path.join(f.root,".state-commit.lock");await rm(lockPath);await writeFile(lockPath,"replacement",{flag:"wx",mode:0o600});await assertHeld()}),/native_stable_lock_(validation_failed|release_failed)/);assert.equal((await inspectSyntheticPair(f.root)).lockPresent,true)}finally{await f.close()}});


test("journal writer accepts the largest encodable image and rejects the next byte at the exact 2 MiB boundary",async()=>{
 const f=await fixture();
 const limit=2*1024*1024;
 const hash=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
 const oldBytes=await readFile(path.join(f.root,"state.json"));
 const encodedJournalLength=(payloadLength:number)=>{
  const state={payload:"x".repeat(payloadLength)};
  const stateCore={version:1,generation:1,state};
  const stateCoreBytes=Buffer.from(JSON.stringify(stateCore));
  const nextBytes=Buffer.from(JSON.stringify({...stateCore,digest:hash(stateCoreBytes)}));
  const journalCore={version:2,phase:"PREPARED",oldImage:oldBytes.toString("base64"),nextImage:nextBytes.toString("base64"),oldHash:hash(oldBytes),nextHash:hash(nextBytes)};
  const body=JSON.stringify(journalCore);
  return Buffer.byteLength(JSON.stringify({...journalCore,recordDigest:hash(Buffer.from(body))}));
 };
 try{
  let low=0,high=3*1024*1024;
  while(low<high){
   const mid=Math.ceil((low+high)/2);
   if(encodedJournalLength(mid)<=limit)low=mid;else high=mid-1;
  }
  const largestPayload=low;
  const exactSize=encodedJournalLength(largestPayload);
  const nextSize=encodedJournalLength(largestPayload+1);
  assert.ok(exactSize<=limit,"largest payload must fit the encoded journal limit");
  assert.ok(nextSize>limit,"one additional payload byte must exceed the encoded journal limit");
  assert.equal(largestPayload+1>0,true);

  let observedSize=-1;
  await assert.rejects(commitSyntheticState(f.root,f.initial.digest,{payload:"x".repeat(largestPayload)},{fault:async (phase:string)=>{
   if(phase==="afterPreparedJournalSync"){
    observedSize=(await readFile(path.join(f.root,".state-commit.journal"))).length;
    throw Error("boundary_capture");
   }
  }}),/boundary_capture/);
  assert.equal(observedSize,exactSize,"published PREPARED journal must match independently computed encoded size");
  assert.equal(observedSize<=limit,true);

  // JSON permits trailing whitespace. Use it to exercise the parser's exact
  // byte ceiling independently of the writer's Base64 size increments.
  const journalPath=path.join(f.root,".state-commit.journal");
  const captured=await readFile(journalPath);
  assert.equal(captured.length,exactSize);
  const exactLimitJournal=Buffer.concat([captured,Buffer.alloc(limit-captured.length,0x20)]);
  assert.equal(exactLimitJournal.length,limit);
  await import("node:fs/promises").then(fs=>fs.writeFile(journalPath,Buffer.concat([exactLimitJournal,Buffer.from(" ")])));
  await assert.rejects(recoverSyntheticState(f.root),/synthetic_journal_oversized_fail_closed/);
  assert.equal((await inspectSyntheticPair(f.root)).journalPresent,true,"over-limit recovery evidence must be retained");
  await import("node:fs/promises").then(fs=>fs.writeFile(journalPath,exactLimitJournal));
  const rolledBack=await recoverSyntheticState(f.root);
  assert.equal(rolledBack.generation,0);
  assert.equal((await inspectSyntheticPair(f.root)).journalPresent,false);

  await assert.rejects(commitSyntheticState(f.root,f.initial.digest,{payload:"x".repeat(largestPayload+1)}),/synthetic_journal_writer_size_limit_exceeded_fail_closed/);
  const pair=await inspectSyntheticPair(f.root);
  assert.equal(pair.journalPresent,false,"over-limit journal must not be published");
  assert.equal(pair.primary.digest,pair.lastGood.digest);
  assert.equal((await loadSyntheticState(f.root)).generation,0);
 }finally{await f.close()}
});
