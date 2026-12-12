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
  // String.raw preserves the escaped newlines for the child JavaScript source.
  const script = String.raw\`
    import { appendFile } from "node:fs/promises";
    import { withReceiptWriterLock } from \${JSON.stringify(helperUrl)};
    await withReceiptWriterLock(process.argv[1], async () => {
      await appendFile(process.argv[2], "child-start\\n");
      await new Promise(resolve => setTimeout(resolve, 180));
      await appendFile(process.argv[2], "child-end\\n");
    });
  \`;
  const child = spawn("node", ["--input-type=module", "-e", script, dir, log], {
    stdio: ["ignore", "pipe", "pipe"]
  });
  let childStderr = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", chunk => { childStderr += chunk; });
  const childExit = new Promise<{ code: number | null; error?: Error }>(resolve => {
    child.once("error", error => resolve({ code: null, error }));
    child.once("exit", code => resolve({ code }));
  });

  try {
    let started = false;
    const deadline = Date.now() + 3_000;
    while (!started && Date.now() < deadline && child.exitCode === null) {
      try {
        await access(log);
        started = (await readFile(log, "utf8")).includes("child-start\n");
      } catch {
        // The child has not entered its critical section yet.
      }
      if (!started && child.exitCode === null) await delay(10);
    }
    assert.equal(
      started,
      true,
      \`child process should acquire the filesystem lock; exitCode=\${child.exitCode}; stderr=\${childStderr}\`
    );

    await withReceiptWriterLock(dir, async () => {
      await appendFile(log, "parent\n");
    }, { timeoutMs: 3_000, pollMs: 10 });

    const exit = await childExit;
    assert.equal(exit.error, undefined, exit.error?.message);
    assert.equal(exit.code, 0, childStderr);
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
