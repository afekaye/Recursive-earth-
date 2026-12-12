import assert from "node:assert/strict";
import { constants } from "node:fs";
import { lstat, mkdtemp, mkdir, open, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { withReceiptWriterLock } from "./helpers/receiptWriterLock.mjs";

test("PATH-RACE-01: replacing the archive parent after lock mkdir redirects cleanup outside the archive", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "re-parent-race-"));
  const archiveDir = path.join(root, "archive");
  const displacedArchive = path.join(root, "archive-displaced");
  const outside = path.join(root, "outside");
  const outsideLock = path.join(outside, ".receipt-writer.lock");
  const outsideSentinel = path.join(outsideLock, "must-survive.txt");
  try {
    await mkdir(archiveDir);
    await mkdir(outsideLock, { recursive: true });
    await writeFile(path.join(outsideLock, "owner.json"), JSON.stringify({ token: "attacker-owned" }));
    await writeFile(outsideSentinel, "outside data");

    await assert.rejects(
      withReceiptWriterLock(archiveDir, async () => undefined, {
        afterLockDirectoryCreated: async () => {
          // Deterministic adversarial schedule: the lock was created in the
          // original directory, then the parent pathname is redirected.
          await rename(archiveDir, displacedArchive);
          await symlink(outside, archiveDir, "dir");
        }
      }),
      /EEXIST/
    );

    // The current error cleanup follows the replaced parent pathname and
    // recursively deletes the attacker's outside lock directory.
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

    // This reproduces the current leaf-only sequence: lstat(path), then
    // open(path, O_NOFOLLOW), then compare lstat/fstat identity.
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
