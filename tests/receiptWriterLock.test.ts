import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { withReceiptWriterLock } from "./helpers/receiptWriterLock.mjs";

test("filesystem writer fence serializes independent operating-system processes", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "re-receipt-lock-"));
  const log = path.join(dir, "order.log");
  const helperUrl = pathToFileURL(path.resolve("tests/helpers/receiptWriterLock.mjs")).href;
  const script = `
    import { appendFile } from "node:fs/promises";
    import { withReceiptWriterLock } from ${JSON.stringify(helperUrl)};
    await withReceiptWriterLock(process.argv[1], async () => {
      await appendFile(process.argv[2], "child-start\n");
      await new Promise(resolve => setTimeout(resolve, 180));
      await appendFile(process.argv[2], "child-end\n");
    });
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, dir, log], {
    stdio: ["ignore", "pipe", "pipe"]
  });
  let childOutput = "";
  child.stdout?.on("data", chunk => { childOutput += chunk.toString(); });
  child.stderr?.on("data", chunk => { childOutput += chunk.toString(); });
  const childExit = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", code => resolve(code));
  });
  try {
    let started = false;
    const deadline = Date.now() + 3_000;
    while (!started && Date.now() < deadline) {
      try { await access(log); started = (await readFile(log, "utf8")).includes("child-start"); }
      catch { /* child has not entered its critical section yet */ }
      if (!started) await delay(10);
    }
    if (!started) {\n      const exitCode = await childExit.catch(error => String(error));\n      assert.fail(`child process did not acquire the lock; exit=${exitCode}; output=${childOutput}`);\n    }
    await withReceiptWriterLock(dir, async () => {
      await appendFile(log, "parent\n");
    }, { timeoutMs: 3_000, pollMs: 10 });
    const exitCode = await childExit;
    assert.equal(exitCode, 0);
    assert.equal(await readFile(log, "utf8"), "child-start\nchild-end\nparent\n");
  } finally {
    child.kill();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a held or abandoned writer lock times out fail-closed", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "re-receipt-lock-timeout-"));
  try {
    await import("node:fs/promises").then(fs => fs.mkdir(path.join(dir, ".receipt-writer.lock")));
    await assert.rejects(
      withReceiptWriterLock(dir, async () => undefined, { timeoutMs: 35, pollMs: 5 }),
      /writer_lock_timeout_fail_closed/
    );
  } finally { await rm(dir, { recursive: true, force: true }); }
});
