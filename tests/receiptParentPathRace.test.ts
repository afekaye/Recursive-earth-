import assert from "node:assert/strict";
import { constants } from "node:fs";
import { access, lstat, mkdir, mkdtemp, open, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { withReceiptWriterLock } from "./helpers/receiptWriterLock.mjs";

test("PATH-RACE-01: the vulnerable path-based cleanup algorithm deletes an outside lock after parent substitution", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "re-parent-race-vulnerable-"));
  const archiveDir = path.join(root, "archive");
  const displacedArchive = path.join(root, "archive-displaced");
  const outside = path.join(root, "outside");
  const outsideLock = path.join(outside, ".receipt-writer.lock");
  const outsideSentinel = path.join(outsideLock, "must-survive.txt");
  const archiveLock = path.join(archiveDir, ".receipt-writer.lock");
  try {
    await mkdir(archiveDir);
    await mkdir(archiveLock);
    await mkdir(outsideLock, { recursive: true });
    await writeFile(path.join(outsideLock, "owner.json"), JSON.stringify({ token: "attacker-owned" }));
    await writeFile(outsideSentinel, "outside data");

    // Reproduce the vulnerable helper's catch cleanup after lock mkdir:
    // the lock is in the original directory, but the parent path is replaced.
    await rename(archiveDir, displacedArchive);
    await symlink(outside, archiveDir, "dir");
    await rm(path.join(archiveDir, ".receipt-writer.lock"), { recursive: true, force: true });

    await assert.rejects(readFile(outsideSentinel, "utf8"), { code: "ENOENT" });
    assert.equal(await lstat(path.join(displacedArchive, ".receipt-writer.lock")).then(s => s.isDirectory()), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("PATH-RACE-02: O_NOFOLLOW on the leaf does not prevent a symlinked parent directory", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "re-parent-nofollow-limit-"));
  const realDirectory = path.join(root, "outside");
  const aliasDirectory = path.join(root, "archive-alias");
  const outsideFile = path.join(realDirectory, "manifest.json");
  const throughAlias = path.join(aliasDirectory, "manifest.json");
  try {
    await mkdir(realDirectory);
    await writeFile(outsideFile, "outside-manifest");
    await symlink(realDirectory, aliasDirectory, "dir");

    // Leaf lstat/open/fstat all agree: O_NOFOLLOW does not reject parent symlinks.
    const before = await lstat(throughAlias);
    assert.equal(before.isSymbolicLink(), false);
    const handle = await open(throughAlias, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const after = await handle.stat();
      assert.equal(after.isFile(), true);
      assert.equal(after.dev, before.dev);
      assert.equal(after.ino, before.ino);
      assert.equal(await handle.readFile("utf8"), "outside-manifest");
    } finally {
      await handle.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("PATH-RACE-03: pinned lock operations survive archive-parent substitution without deleting outside data", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "re-parent-race-pinned-"));
  const archiveDir = path.join(root, "archive");
  const displacedArchive = path.join(root, "archive-displaced");
  const outside = path.join(root, "outside");
  const outsideLock = path.join(outside, ".receipt-writer.lock");
  const outsideSentinel = path.join(outsideLock, "must-survive.txt");
  let workRan = false;
  try {
    await mkdir(archiveDir);
    await mkdir(outsideLock, { recursive: true });
    await writeFile(path.join(outsideLock, "owner.json"), JSON.stringify({ token: "attacker-owned" }));
    await writeFile(outsideSentinel, "outside data");

    await withReceiptWriterLock(archiveDir, async () => {
      workRan = true;
    }, {
      afterLockDirectoryCreated: async () => {
        // Replace the mutable pathname after acquisition. The helper must keep
        // using the already-open directory descriptor for owner and cleanup.
        await rename(archiveDir, displacedArchive);
        await symlink(outside, archiveDir, "dir");
      }
    });

    assert.equal(workRan, true);
    assert.equal(await readFile(outsideSentinel, "utf8"), "outside data");
    assert.deepEqual(
      JSON.parse(await readFile(path.join(outsideLock, "owner.json"), "utf8")),
      { token: "attacker-owned" }
    );
    await assert.rejects(access(path.join(displacedArchive, ".receipt-writer.lock")), { code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
