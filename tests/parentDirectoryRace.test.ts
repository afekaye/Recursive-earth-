import assert from "node:assert/strict";
import { constants } from "node:fs";
import { access, lstat, mkdir, mkdtemp, open, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const linuxProcFdAvailable = async (): Promise<boolean> => {
  if (process.platform !== "linux") return false;
  try {
    const handle = await open("/proc/self/fd", "r");
    await handle.close();
    return true;
  } catch {
    return false;
  }
};

const pinnedChild = (directoryHandle: Awaited<ReturnType<typeof open>>, name: string) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,179}$/.test(name) || name === "." || name === "..") {
    throw new Error("unsafe_pinned_child_name");
  }
  return `/proc/self/fd/${directoryHandle.fd}/${name}`;
};

test("PDR-01: parent substitution changes a path lookup; leaf O_NOFOLLOW alone does not pin its parent", async t => {
  if (!(await linuxProcFdAvailable())) {
    t.skip("Linux /proc/self/fd is required for this deterministic directory-handle experiment");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-parent-race-read-"));
  const archive = path.join(root, "archive");
  const moved = path.join(root, "archive-original");
  const attacker = path.join(root, "attacker");
  await mkdir(archive);
  await mkdir(attacker);
  const originalFile = path.join(archive, "manifest.json");
  const attackerFile = path.join(attacker, "manifest.json");
  await writeFile(originalFile, "original-manifest");
  await writeFile(attackerFile, "substituted-manifest");
  const directoryHandle = await open(archive, "r");
  try {
    const checked = await lstat(originalFile);
    assert.equal(checked.isFile(), true);

    // Deterministic TOCTOU: replace the checked parent path after lstat, before open.
    await rename(archive, moved);
    await symlink(attacker, archive);
    const raced = await open(originalFile, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await raced.stat();
      assert.equal(opened.isFile(), true);
      assert.ok(
        opened.dev !== checked.dev || opened.ino !== checked.ino,
        "fstat identity comparison detects that the path resolved into the substituted parent"
      );
      assert.equal(await raced.readFile("utf8"), "substituted-manifest");
    } finally {
      await raced.close();
    }

    // The already-open directory descriptor still names the original directory.
    const pinned = await open(pinnedChild(directoryHandle, "manifest.json"), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      assert.equal(await pinned.readFile("utf8"), "original-manifest");
    } finally {
      await pinned.close();
    }
  } finally {
    await directoryHandle.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("PDR-02: path-based create follows a substituted parent; /proc/self/fd-relative create stays in the pinned directory", async t => {
  if (!(await linuxProcFdAvailable())) {
    t.skip("Linux /proc/self/fd is required for this deterministic directory-handle experiment");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-parent-race-write-"));
  const archive = path.join(root, "archive");
  const moved = path.join(root, "archive-original");
  const attacker = path.join(root, "attacker");
  await mkdir(archive);
  await mkdir(attacker);
  const directoryHandle = await open(archive, "r");
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  try {
    const parentBefore = await lstat(archive);
    assert.equal(parentBefore.isDirectory(), true);

    // Replace the path after its validation. O_NOFOLLOW protects only the leaf,
    // so a path-based create lands in the attacker's replacement directory.
    await rename(archive, moved);
    await symlink(attacker, archive);
    const redirected = await open(path.join(archive, "redirected.bin"), flags, 0o600);
    try {
      await redirected.writeFile("attacker-controlled-parent");
      await redirected.sync();
    } finally {
      await redirected.close();
    }
    assert.equal(await readFile(path.join(attacker, "redirected.bin"), "utf8"), "attacker-controlled-parent");

    // Resolve the child through the retained directory descriptor instead.
    const pinned = await open(pinnedChild(directoryHandle, "pinned.bin"), flags, 0o600);
    try {
      await pinned.writeFile("original-parent");
      await pinned.sync();
    } finally {
      await pinned.close();
    }
    assert.equal(await readFile(path.join(moved, "pinned.bin"), "utf8"), "original-parent");
    await assert.rejects(access(path.join(attacker, "pinned.bin")), { code: "ENOENT" });
  } finally {
    await directoryHandle.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("PDR-03: a retained directory handle does not help if later operations keep using the mutable pathname", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "re-parent-race-limit-"));
  const archive = path.join(root, "archive");
  const moved = path.join(root, "archive-original");
  const attacker = path.join(root, "attacker");
  await mkdir(archive);
  await mkdir(attacker);
  const directoryHandle = await open(archive, "r");
  try {
    await rename(archive, moved);
    await symlink(attacker, archive);
    // Merely holding a directory descriptor is not a mitigation. The caller
    // must use descriptor-relative paths for every security-sensitive operation.
    const stillPathBased = await open(path.join(archive, "still-path-based"), "wx");
    await stillPathBased.close();
    await access(path.join(attacker, "still-path-based"));
    await assert.rejects(access(path.join(moved, "still-path-based")), { code: "ENOENT" });
    assert.ok(Number.isInteger(directoryHandle.fd));
  } finally {
    await directoryHandle.close();
    await rm(root, { recursive: true, force: true });
  }
});
