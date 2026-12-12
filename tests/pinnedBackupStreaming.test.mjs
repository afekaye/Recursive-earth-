import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openTrustedDirectoryChain } from "./helpers/pinnedArchiveFs.mjs";

async function copyVerified(sourceDir, destinationDir, sourceName, destinationName, fault = () => {}) {
  const input = await sourceDir.openRead(sourceName);
  let output;
  let published = false;
  const hash = createHash("sha256");
  try {
    output = await destinationDir.createExclusive(destinationName);
    const buffer = Buffer.alloc(64 * 1024);
    while (true) {
      const { bytesRead } = await input.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      let offset = 0;
      while (offset < bytesRead) {
        const result = await output.write(chunk, offset, bytesRead - offset, null);
        if (!result.bytesWritten) throw new Error("pinned_copy_zero_progress");
        offset += result.bytesWritten;
      }
    }
    fault("before_segment_flush");
    await output.sync();
    await output.close();
    output = undefined;
    const digest = hash.digest("hex");
    fault("before_segment_publish");
    await destinationDir.publishNoReplace(destinationName, destinationName.replace(/\.tmp$/, ".ndjson"));
    published = true;
    fault("after_segment_publish");
    await destinationDir.sync();
    return digest;
  } catch (error) {
    if (output) await output.close().catch(() => undefined);
    if (!published) await destinationDir.unlink(destinationName).catch(() => undefined);
    throw error;
  } finally {
    await input.close();
  }
}

test("BACKUP-COPY-01: pinned streaming backup and restore copies verify exact segment digests", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd pinned-directory prototype is required");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-pinned-copy-"));
  const parent = path.join(root, "trusted");
  const displaced = path.join(root, "trusted-displaced");
  const attacker = path.join(root, "attacker");
  const archive = path.join(parent, "archive");
  const backup = path.join(parent, "backup");
  const restored = path.join(parent, "restored");
  const attackerBackup = path.join(attacker, "backup");
  await Promise.all([mkdir(archive,{recursive:true}),mkdir(backup,{recursive:true}),mkdir(restored,{recursive:true}),mkdir(attackerBackup,{recursive:true})]);
  const payload = Buffer.from(("receipt-record-".repeat(12000)) + "\n");
  await writeFile(path.join(archive,"segment-0001.ndjson"),payload);
  await writeFile(path.join(attackerBackup,"sentinel.txt"),"attacker-owned");
  const archivePin = await openTrustedDirectoryChain(archive);
  const backupPin = await openTrustedDirectoryChain(backup);
  const restoredPin = await openTrustedDirectoryChain(restored);
  try {
    await rename(parent,displaced);
    await symlink(attacker,parent,"dir");
    const digest = await copyVerified(archivePin,backupPin,"segment-0001.ndjson",".backup-0001.tmp");
    const expected = createHash("sha256").update(payload).digest("hex");
    assert.equal(digest,expected);
    assert.deepEqual(await readFile(path.join(displaced,"backup","backup-0001.ndjson")),payload);
    assert.equal(await readFile(path.join(attackerBackup,"sentinel.txt"),"utf8"),"attacker-owned");

    // Restore is a separate pinned source/destination operation; verify digest again.
    const restoredDigest = await copyVerified(backupPin,restoredPin,"backup-0001.ndjson",".restore-0001.tmp");
    assert.equal(restoredDigest,expected);
    assert.deepEqual(await readFile(path.join(displaced,"restored","restore-0001.ndjson")),payload);
  } finally {
    await archivePin.close(); await backupPin.close(); await restoredPin.close();
    await rm(root,{recursive:true,force:true});
  }
});

test("BACKUP-COPY-02: interrupted copy removes only its own uncommitted staging file", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd pinned-directory prototype is required");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(),"re-pinned-copy-fault-"));
  const source = path.join(root,"source");
  const destination = path.join(root,"destination");
  await mkdir(source); await mkdir(destination);
  await writeFile(path.join(source,"segment.ndjson"),"authoritative-segment");
  await writeFile(path.join(destination,"sentinel.txt"),"preserve-me");
  const sourcePin = await openTrustedDirectoryChain(source);
  const destinationPin = await openTrustedDirectoryChain(destination);
  try {
    await assert.rejects(
      copyVerified(sourcePin,destinationPin,"segment.ndjson",".interrupted.tmp",point=>{
        if(point==="before_segment_publish") throw new Error("injected_copy_interruption");
      }),
      /injected_copy_interruption/
    );
    assert.deepEqual(await destinationPin.list(),["sentinel.txt"]);
    assert.equal(await readFile(path.join(destination,"sentinel.txt"),"utf8"),"preserve-me");
  } finally {
    await sourcePin.close(); await destinationPin.close();
    await rm(root,{recursive:true,force:true});
  }
});
