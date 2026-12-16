import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { readSyntheticLinuxProcessIdentity, inspectSyntheticPair, recoverSyntheticState, seedSyntheticState, withSyntheticCommitLock } from "./helpers/syntheticProcessSafeStateCommit.mjs";

const helperPath = path.resolve("tests/helpers/syntheticProcessSafeStateCommit.mjs");
const linuxOnly = (t: test.TestContext) => {
  if (process.platform !== "linux") { t.skip("synthetic process identity prototype requires Linux procfs"); return false; }
  return true;
};
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "re-synthetic-kill-"));
  const initial = await seedSyntheticState(root, { count: 0 });
  return { root, initial, close: () => rm(root, { recursive: true, force: true }) };
}
function child(code: string, args: string[]): ChildProcess {
  return spawn(process.execPath, ["--input-type=module", "-e", code, ...args], { stdio: ["ignore", "ignore", "pipe"] });
}
async function killed(p: ChildProcess) {
  let stderr = "";
  p.stderr?.on("data", (b: Buffer) => stderr += b.toString());
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    p.once("error", reject);
    p.once("exit", (code, signal) => resolve({ code, signal }));
  });
  assert.equal(result.signal, "SIGKILL", "child must be terminated by SIGKILL; stderr=" + stderr);
}
async function killCommit(root: string, digest: string, phase: string) {
  const code = `import {pathToFileURL} from "node:url";
const m=await import(pathToFileURL(process.argv[1]));
await m.commitSyntheticState(process.argv[2],process.argv[3],{count:42},{timeoutMs:80,pollMs:5,fault:p=>{if(p===process.argv[4])process.kill(process.pid,"SIGKILL")}});
`;
  const p = child(code, [helperPath, root, digest, phase]);
  await killed(p);
}
async function killRecovery(root: string, phase: string) {
  const code = `import {pathToFileURL} from "node:url";
const m=await import(pathToFileURL(process.argv[1]));
await m.recoverSyntheticState(process.argv[2],{timeoutMs:80,pollMs:5,fault:p=>{if(p===process.argv[3])process.kill(process.pid,"SIGKILL")}});
`;
  const p = child(code, [helperPath, root, phase]);
  await killed(p);
}

test("SIGKILL at each durable commit boundary is recovered after a fresh process restart", async t => {
  if (!linuxOnly(t)) return;
  for (const phase of ["afterJournal", "afterPrimaryReplace", "afterLastGoodReplace", "afterDirectorySync"]) {
    await t.test(phase, async () => {
      const f = await fixture();
      try {
        await killCommit(f.root, f.initial.digest, phase);
        const recovered = await recoverSyntheticState(f.root, { timeoutMs: 80, pollMs: 5 });
        const pair = await inspectSyntheticPair(f.root);
        const shouldCommit = phase !== "afterJournal";
        assert.equal(recovered.generation, shouldCommit ? 1 : 0);
        assert.equal(pair.primary.digest, pair.lastGood.digest);
        assert.equal(pair.journalPresent, false);
      } finally { await f.close(); }
    });
  }
});

test("SIGKILL during recovery leaves evidence for a second restart to finish", async t => {
  if (!linuxOnly(t)) return;
  for (const [commitPhase, recoveryPhase, expectedGeneration] of [
    ["afterPrimaryReplace", "beforeRecoveryLastGood", 1],
    ["afterJournal", "beforeRecoveryRollback", 0],
  ] as const) {
    await t.test(recoveryPhase, async () => {
      const f = await fixture();
      try {
        await killCommit(f.root, f.initial.digest, commitPhase);
        await killRecovery(f.root, recoveryPhase);
        const final = await recoverSyntheticState(f.root, { timeoutMs: 80, pollMs: 5 });
        const pair = await inspectSyntheticPair(f.root);
        assert.equal(final.generation, expectedGeneration);
        assert.equal(pair.primary.digest, pair.lastGood.digest);
        assert.equal(pair.journalPresent, false);
      } finally { await f.close(); }
    });
  }
});

test("SIGKILL between lock-directory creation and owner publication fails closed and preserves evidence", async t => {
  if (!linuxOnly(t)) return;
  const f = await fixture();
  try {
    const code = `import {mkdir} from "node:fs/promises";
await mkdir(process.argv[1]+"/.state-commit.lock");
process.kill(process.pid,"SIGKILL");
`;
    await killed(child(code, [f.root]));
    await assert.rejects(withSyntheticCommitLock(f.root, async () => undefined, { timeoutMs: 30, pollMs: 5 }), /synthetic_lock_ambiguous_owner_fail_closed/);
    assert.equal(await access(path.join(f.root, ".state-commit.lock")).then(() => true, () => false), true);
    assert.equal(await access(path.join(f.root, ".state-commit.lock", "owner.json")).then(() => true, () => false), false);
  } finally { await f.close(); }
});

test("SIGKILL during abandoned-lock recovery marker publication leaves an explicit fail-closed marker", async t => {
  if (!linuxOnly(t)) return;
  const f = await fixture();
  try {
    const stale = await readSyntheticLinuxProcessIdentity(process.pid);
    const lockDir = path.join(f.root, ".state-commit.lock");
    await mkdir(lockDir);
    await writeFile(path.join(lockDir, "owner.json"), JSON.stringify({
      version: 1, token: randomUUID(), pid: 2147483000, bootId: stale.bootId, startTicks: "1"
    }), { mode: 0o600 });
    const code = `import {pathToFileURL} from "node:url";
const m=await import(pathToFileURL(process.argv[1]));
await m.withSyntheticCommitLock(process.argv[2],async()=>undefined,{timeoutMs:30,pollMs:5,fault:p=>{if(p==="afterRecoveryMarkerCreate")process.kill(process.pid,"SIGKILL")}});
`;
    await killed(child(code, [helperPath, f.root]));
    const marker = path.join(f.root, ".state-commit.recovery");
    assert.equal(await access(marker).then(() => true, () => false), true);
    await assert.rejects(withSyntheticCommitLock(f.root, async () => undefined, { timeoutMs: 30, pollMs: 5 }), /synthetic_lock_recovery_marker_present_fail_closed/);
    assert.equal(await access(lockDir).then(() => true, () => false), true);
  } finally { await f.close(); }
});
