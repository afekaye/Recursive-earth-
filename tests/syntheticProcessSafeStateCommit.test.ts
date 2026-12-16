import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { access, mkdtemp, rm, writeFile, mkdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { readSyntheticLinuxProcessIdentity } from "./helpers/syntheticProcessSafeStateCommit.mjs";
import { commitSyntheticState, inspectSyntheticPair, loadSyntheticState, recoverSyntheticState, seedSyntheticState, withSyntheticCommitLock } from "./helpers/syntheticProcessSafeStateCommit.mjs";
const helperPath=path.resolve("tests/helpers/syntheticProcessSafeStateCommit.mjs");
async function fixture(){const root=await mkdtemp(path.join(os.tmpdir(),"re-synthetic-state-"));const initial=await seedSyntheticState(root,{count:0});return{root,initial,close:()=>rm(root,{recursive:true,force:true})}}
function child(code: string,args: string[]): ChildProcessByStdio<null, Readable, Readable>{return spawn(process.execPath,["--input-type=module","-e",code,...args],{stdio:["ignore","pipe","pipe"]})}
async function output(p: ChildProcessByStdio<null, Readable, Readable>): Promise<{code: number | null; out: string; err: string}>{let out="",err="";p.stdout.on("data",(b: Buffer)=>out+=b.toString());p.stderr.on("data",(b: Buffer)=>err+=b.toString());const code=await new Promise<number | null>((resolve,reject)=>{p.once("error",reject);p.once("exit",(value: number | null)=>resolve(value))});return{code,out,err}}
test("independent processes serialize; stale-base CAS prevents lost updates",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();try{
  const code="import {pathToFileURL} from 'node:url';const m=await import(pathToFileURL(process.argv[1]));const r=await m.commitSyntheticState(process.argv[2],process.argv[3],{writer:process.argv[4]});console.log(JSON.stringify({status:r.status,generation:r.state?.generation??r.current?.generation}));";
  const args=[helperPath,f.root,f.initial.digest];const a=child(code,[...args,"a"]),b=child(code,[...args,"b"]);
  const [ra,rb]=await Promise.all([output(a),output(b)]);assert.equal(ra.code,0,ra.err);assert.equal(rb.code,0,rb.err);
  assert.deepEqual([JSON.parse(ra.out.trim()).status,JSON.parse(rb.out.trim()).status].sort(),["committed","conflict"]);
  const pair=await inspectSyntheticPair(f.root);assert.equal(pair.primary.generation,1);assert.equal(pair.lastGood.digest,pair.primary.digest);
  const primaryBefore=await readFile(path.join(f.root,"state.json"));
  const lastBefore=await readFile(path.join(f.root,"state.json.last-good"));
  const stale=await commitSyntheticState(f.root,f.initial.digest,{count:99});assert.equal(stale.status,"conflict");assert.equal((await loadSyntheticState(f.root)).generation,1);
  assert.deepEqual(await readFile(path.join(f.root,"state.json")),primaryBefore);
  assert.deepEqual(await readFile(path.join(f.root,"state.json.last-good")),lastBefore);
 }finally{await f.close()}
});
test("restart completes commit interrupted after primary replacement",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();try{
  await assert.rejects(commitSyntheticState(f.root,f.initial.digest,{count:1},{fault:(p: string)=>{if(p==="afterPrimaryReplace")throw Error("injected_primary_crash")}}),/injected_primary_crash/);
  const before=await inspectSyntheticPair(f.root);assert.equal(before.primary.generation,1);assert.equal(before.lastGood.generation,0);assert.equal(before.journalPresent,true);
  const recovered=await recoverSyntheticState(f.root);assert.equal(recovered.generation,1);assert.deepEqual(recovered.state,{count:1});
  const after=await inspectSyntheticPair(f.root);assert.equal(after.primary.digest,after.lastGood.digest);assert.equal(after.journalPresent,false);
 }finally{await f.close()}
});
test("rollback recovery failure retains journal and retry completes safely",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();try{
  await assert.rejects(commitSyntheticState(f.root,f.initial.digest,{count:2},{fault:(p: string)=>{if(p==="afterJournal")throw Error("injected_before_primary")}}),/injected_before_primary/);
  await assert.rejects(recoverSyntheticState(f.root,{fault:(p: string)=>{if(p==="beforeRecoveryRollback")throw Error("injected_rollback_failure")}}),/injected_rollback_failure/);
  const blocked=await inspectSyntheticPair(f.root);assert.equal(blocked.journalPresent,true);assert.equal(blocked.primary.digest,f.initial.digest);
  const recovered=await recoverSyntheticState(f.root);assert.equal(recovered.digest,f.initial.digest);
  const final=await inspectSyntheticPair(f.root);assert.equal(final.journalPresent,false);assert.equal(final.primary.digest,final.lastGood.digest);
 }finally{await f.close()}
});
test("SIGKILL abandoned lock recovers only after process-start identity proves owner death",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();let p;try{
  const code="import {pathToFileURL} from 'node:url';const m=await import(pathToFileURL(process.argv[1]));await m.withSyntheticCommitLock(process.argv[2],async()=>{await import('node:fs/promises').then(fs=>fs.writeFile(process.argv[3],'locked'));await new Promise(()=>{})});";
  const marker=path.join(f.root,"child.locked");p=child(code,[helperPath,f.root,marker]);let locked=false;
  for(let i=0;i<300&&!locked;i++){try{await access(marker);locked=true}catch{}if(!locked)await delay(10)}
  assert.equal(locked,true,"child acquired lock");p.kill("SIGKILL");await output(p);p=undefined;
  const result=await commitSyntheticState(f.root,f.initial.digest,{count:3},{timeoutMs:300,pollMs:5});
  assert.equal(result.status,"committed");assert.equal((await inspectSyntheticPair(f.root)).primary.generation,1);
 }finally{if(p)p.kill("SIGKILL");await f.close()}
});
test("live owner and ambiguous recovery marker fail closed",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();try{
  await withSyntheticCommitLock(f.root,async()=>{await assert.rejects(withSyntheticCommitLock(f.root,async()=>undefined,{timeoutMs:35,pollMs:5}),/synthetic_lock_owner_still_live_fail_closed/)});
  const marker=path.join(f.root,".state-commit.recovery");await mkdir(marker);await mkdir(path.join(f.root,".state-commit.lock"));
  await assert.rejects(withSyntheticCommitLock(f.root,async()=>undefined,{timeoutMs:30,pollMs:5}),/synthetic_lock_ambiguous_owner_fail_closed/);
 }finally{await f.close()}
});

test("restart verifies and completes after last-good replacement but before journal removal",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();try{
  await assert.rejects(commitSyntheticState(f.root,f.initial.digest,{count:4},{fault:(p: string)=>{if(p==="afterLastGoodReplace")throw Error("injected_after_last_good")}}),/injected_after_last_good/);
  const interrupted=await inspectSyntheticPair(f.root);assert.equal(interrupted.primary.digest,interrupted.lastGood.digest);assert.equal(interrupted.journalPresent,true);
  const recovered=await recoverSyntheticState(f.root);assert.equal(recovered.generation,1);assert.equal(recovered.state.count,4);
  const final=await inspectSyntheticPair(f.root);assert.equal(final.journalPresent,false);assert.equal(final.primary.digest,final.lastGood.digest);
 }finally{await f.close()}
});

test("corrupt journal digest fails closed and preserves the recovery record",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();try{
  await assert.rejects(commitSyntheticState(f.root,f.initial.digest,{count:5},{fault:(p: string)=>{if(p==="afterJournal")throw Error("injected_journal_boundary")}}),/injected_journal_boundary/);
  const journalPath=path.join(f.root,".state-commit.journal");
  const journal=JSON.parse(await readFile(journalPath,"utf8"));journal.nextHash="0".repeat(64);
  await writeFile(journalPath,JSON.stringify(journal));
  await assert.rejects(recoverSyntheticState(f.root),/synthetic_journal_integrity_fail_closed/);
  assert.equal((await inspectSyntheticPair(f.root)).journalPresent,true);
  assert.equal((await loadSyntheticState(f.root)).generation,0);
 }finally{await f.close()}
});
test("divergent primary and last-good pair blocks a new commit",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();try{
  await writeFile(path.join(f.root,"state.json.last-good"),"corrupt-last-good");
  await assert.rejects(commitSyntheticState(f.root,f.initial.digest,{count:6}),/synthetic_state_invalid_fail_closed/);
  assert.equal((await loadSyntheticState(f.root)).digest,f.initial.digest);
 }finally{await f.close()}
});

test("malformed primary JSON fails closed without rewriting either state image",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();try{
  const primaryPath=path.join(f.root,"state.json"),lastPath=path.join(f.root,"state.json.last-good");
  const originalLast=await readFile(lastPath),corrupt=Buffer.from("{malformed");
  await writeFile(primaryPath,corrupt);
  await assert.rejects(loadSyntheticState(f.root),/synthetic_state_invalid_fail_closed/);
  await assert.rejects(commitSyntheticState(f.root,f.initial.digest,{count:8}),/synthetic_state_invalid_fail_closed/);
  assert.deepEqual(await readFile(primaryPath),corrupt);
  assert.deepEqual(await readFile(lastPath),originalLast);
 }finally{await f.close()}
});

test("boot identity read failure is not misclassified as a dead process",async t=>{
 if(process.platform!=="linux"){t.skip("prototype identity reader requires Linux");return}
 const root=await mkdtemp(path.join(os.tmpdir(),"re-proc-fixture-"));
 try{
  await assert.rejects(readSyntheticLinuxProcessIdentity(424242,root),/ENOENT/);
  await mkdir(path.join(root,"sys/kernel/random"),{recursive:true});
  await writeFile(path.join(root,"sys/kernel/random/boot_id"),"12345678-1234-1234-1234-123456789abc");
  await assert.rejects(readSyntheticLinuxProcessIdentity(424242,root),(e: unknown)=>e instanceof Error&&(e as NodeJS.ErrnoException).code==="ESYNTHETIC_PROCESS_NOT_FOUND");
 }finally{await rm(root,{recursive:true,force:true})}
});

test("recovery refuses to overwrite an unknown current last-good image",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();try{
  await assert.rejects(commitSyntheticState(f.root,f.initial.digest,{count:7},{fault:(p: string)=>{if(p==="afterPrimaryReplace")throw Error("injected_after_primary")}}),/injected_after_primary/);
  const last=path.join(f.root,"state.json.last-good");
  await writeFile(last,"unexpected-external-image");
  await assert.rejects(recoverSyntheticState(f.root),/synthetic_recovery_last_good_ambiguous_fail_closed/);
  assert.equal((await loadSyntheticState(f.root)).generation,1);
  await assert.doesNotReject(access(path.join(f.root,".state-commit.journal")));
  assert.equal(await readFile(last,"utf8"),"unexpected-external-image");
 }finally{await f.close()}
});

test("ownerless lock directory from interrupted initialization fails closed and is preserved",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();try{
  const lockDir=path.join(f.root,".state-commit.lock");
  await mkdir(lockDir);
  await assert.rejects(withSyntheticCommitLock(f.root,async()=>undefined,{timeoutMs:25,pollMs:5}),/synthetic_lock_ambiguous_owner_fail_closed/);
  assert.equal(await access(lockDir).then(()=>true,()=>false),true);
  assert.equal(await access(path.join(lockDir,"owner.json")).then(()=>true,()=>false),false);
 }finally{await f.close()}
});

test("generation overflow is rejected before journal or state files are changed",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();try{
  const generation=Number.MAX_SAFE_INTEGER;
  const core={version:1,generation,state:{count:0}};
  const digest=createHash("sha256").update(Buffer.from(JSON.stringify(core))).digest("hex");
  const bytes=Buffer.from(JSON.stringify({...core,digest}));
  const primary=path.join(f.root,"state.json"),last=path.join(f.root,"state.json.last-good");
  await writeFile(primary,bytes);await writeFile(last,bytes);
  const beforePrimary=await readFile(primary),beforeLast=await readFile(last);
  await assert.rejects(commitSyntheticState(f.root,digest,{count:1}),/synthetic_generation_overflow_fail_closed/);
  assert.deepEqual(await readFile(primary),beforePrimary);
  assert.deepEqual(await readFile(last),beforeLast);
  assert.equal(await access(path.join(f.root,".state-commit.journal")).then(()=>true,()=>false),false);
 }finally{await f.close()}
});

test("SIGKILL during lock initialization never publishes an ownerless canonical lock",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();let p;try{
  const marker=path.join(f.root,"child.staged");
  const code="import {pathToFileURL} from 'node:url';const m=await import(pathToFileURL(process.argv[1]));await m.withSyntheticCommitLock(process.argv[2],async()=>{}, {fault:async phase=>{if(phase==='afterLockOwnerStaged'){await import('node:fs/promises').then(fs=>fs.writeFile(process.argv[3],'staged'));await new Promise(()=>{})}}});";
  p=child(code,[helperPath,f.root,marker]);let staged=false;
  for(let i=0;i<300&&!staged;i++){try{await access(marker);staged=true}catch{}if(!staged)await delay(10)}
  assert.equal(staged,true,"child completed durable staging before the publication boundary");
  p.kill("SIGKILL");await output(p);p=undefined;
  await assert.rejects(access(path.join(f.root,".state-commit.lock")),{code:"ENOENT"});
  const committed=await commitSyntheticState(f.root,f.initial.digest,{count:11},{timeoutMs:500,pollMs:5});
  assert.equal(committed.status,"committed");
  const pair=await inspectSyntheticPair(f.root);assert.equal(pair.primary.generation,1);assert.equal(pair.primary.digest,pair.lastGood.digest);
 }finally{if(p)p.kill("SIGKILL");await f.close()}
});

test("SIGKILL after atomic lock claim publication is recovered using durable owner identity",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();let p;try{
  const marker=path.join(f.root,"child.published");
  const code="import {pathToFileURL} from 'node:url';const m=await import(pathToFileURL(process.argv[1]));await m.withSyntheticCommitLock(process.argv[2],async()=>{}, {fault:async phase=>{if(phase==='afterLockClaimPublished'){await import('node:fs/promises').then(fs=>fs.writeFile(process.argv[3],'published'));await new Promise(()=>{})}}});";
  p=child(code,[helperPath,f.root,marker]);let published=false;
  for(let i=0;i<300&&!published;i++){try{await access(marker);published=true}catch{}if(!published)await delay(10)}
  assert.equal(published,true,"child atomically published its complete owner record");
  const owner=JSON.parse(await readFile(path.join(f.root,".state-commit.lock"),"utf8"));
  assert.equal(owner.version,1);assert.equal(owner.pid,p.pid);
  p.kill("SIGKILL");await output(p);p=undefined;
  const committed=await commitSyntheticState(f.root,f.initial.digest,{count:12},{timeoutMs:500,pollMs:5});
  assert.equal(committed.status,"committed");
  const pair=await inspectSyntheticPair(f.root);assert.equal(pair.primary.generation,1);assert.equal(pair.primary.digest,pair.lastGood.digest);
 }finally{if(p)p.kill("SIGKILL");await f.close()}
});

test("post-publication exceptions release only this process claim at every cleanup boundary",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 for(const phase of ["afterLockClaimPublished","afterLockStagingUnlink","beforeLockDirectorySync"]){
  const f=await fixture();try{
   await assert.rejects(withSyntheticCommitLock(f.root,async()=>undefined,{fault:(seen: string)=>{if(seen===phase)throw Error("injected_"+phase)}}),new RegExp("injected_"+phase));
   await assert.rejects(access(path.join(f.root,".state-commit.lock")),{code:"ENOENT"});
   const committed=await commitSyntheticState(f.root,f.initial.digest,{count:13},{timeoutMs:500,pollMs:5});
   assert.equal(committed.status,"committed");
   const pair=await inspectSyntheticPair(f.root);assert.equal(pair.primary.generation,1);assert.equal(pair.primary.digest,pair.lastGood.digest);
  }finally{await f.close()}
 }
});

test("restart reconciles the fully synced mirror pair when interrupted before journal removal",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();try{
  await assert.rejects(commitSyntheticState(f.root,f.initial.digest,{count:14},{fault:(p: string)=>{if(p==="afterDirectorySync")throw Error("injected_after_directory_sync")}}),/injected_after_directory_sync/);
  const interrupted=await inspectSyntheticPair(f.root);
  assert.equal(interrupted.primary.generation,1);
  assert.equal(interrupted.lastGood.generation,1);
  assert.equal(interrupted.primary.digest,interrupted.lastGood.digest);
  assert.equal(interrupted.journalPresent,true);
  const recovered=await recoverSyntheticState(f.root);
  assert.equal(recovered.generation,1);
  assert.deepEqual(recovered.state,{count:14});
  const after=await inspectSyntheticPair(f.root);
  assert.equal(after.journalPresent,false);
  assert.equal(after.primary.digest,after.lastGood.digest);
  const repeated=await recoverSyntheticState(f.root);
  assert.equal(repeated.digest,recovered.digest);
 }finally{await f.close()}
});

test("recovery is repeatable when interrupted after mirror directory sync before journal removal",async t=>{
 if(process.platform!=="linux"){t.skip("prototype lock requires Linux procfs identity");return}
 const f=await fixture();try{
  await assert.rejects(commitSyntheticState(f.root,f.initial.digest,{count:15},{fault:(p: string)=>{if(p==="afterDirectorySync")throw Error("injected_commit_after_directory_sync")}}),/injected_commit_after_directory_sync/);
  await assert.rejects(recoverSyntheticState(f.root,{fault:(p: string)=>{if(p==="afterRecoveryDirectorySync")throw Error("injected_recovery_after_directory_sync")}}),/injected_recovery_after_directory_sync/);
  const interrupted=await inspectSyntheticPair(f.root);
  assert.equal(interrupted.primary.generation,1);
  assert.equal(interrupted.primary.digest,interrupted.lastGood.digest);
  assert.equal(interrupted.journalPresent,true);
  const recovered=await recoverSyntheticState(f.root);
  assert.equal(recovered.generation,1);
  assert.deepEqual(recovered.state,{count:15});
  const after=await inspectSyntheticPair(f.root);
  assert.equal(after.journalPresent,false);
  assert.equal(after.primary.digest,after.lastGood.digest);
  const repeated=await recoverSyntheticState(f.root);
  assert.equal(repeated.digest,recovered.digest);
 }finally{await f.close()}
});
