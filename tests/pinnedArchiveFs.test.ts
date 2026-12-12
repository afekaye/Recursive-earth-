import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openPinnedDirectory } from "./helpers/pinnedArchiveFs.mjs";

test("PINNED-FS-01: read, create, rename, unlink, list and directory sync remain anchored after parent-path substitution", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd is required for this adapter prototype");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-pinned-fs-lifecycle-"));
  const archive = path.join(root, "archive");
  const displaced = path.join(root, "archive-displaced");
  const attacker = path.join(root, "attacker");
  const outside = path.join(attacker, "outside.txt");
  await mkdir(archive);
  await mkdir(attacker);
  await writeFile(path.join(archive, "manifest.json"), "original-manifest");
  await writeFile(outside, "attacker-data");
  const pinned = await openPinnedDirectory(archive);
  try {
    await rename(archive, displaced);
    await symlink(attacker, archive, "dir");

    const readHandle = await pinned.openRead("manifest.json");
    try {
      assert.equal(await readHandle.readFile("utf8"), "original-manifest");
    } finally {
      await readHandle.close();
    }

    const created = await pinned.createExclusive("segment-new.ndjson");
    try {
      await created.writeFile("receipt-row\n");
      await created.sync();
    } finally {
      await created.close();
    }
    assert.equal(await readFile(path.join(displaced, "segment-new.ndjson"), "utf8"), "receipt-row\n");
    await assert.rejects(access(path.join(attacker, "segment-new.ndjson")), { code: "ENOENT" });

    await writeFile(path.join(displaced, "manifest-next.tmp"), "next-manifest");
    await pinned.renameReplace("manifest-next.tmp", "manifest.json");
    assert.equal(await readFile(path.join(displaced, "manifest.json"), "utf8"), "next-manifest");
    assert.equal(await readFile(outside, "utf8"), "attacker-data");

    await pinned.mkdir("staging-dir");
    assert.ok((await pinned.list()).includes("staging-dir"));
    await pinned.unlink("segment-new.ndjson");
    await pinned.sync();
    await assert.rejects(access(path.join(displaced, "segment-new.ndjson")), { code: "ENOENT" });
    await assert.rejects(access(path.join(attacker, "segment-new.ndjson")), { code: "ENOENT" });
  } finally {
    await pinned.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("PINNED-FS-02: adapter rejects traversal names and symlink leaves", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd is required for this adapter prototype");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-pinned-fs-leaves-"));
  const archive = path.join(root, "archive");
  const outside = path.join(root, "outside.txt");
  await mkdir(archive);
  await writeFile(outside, "outside");
  await symlink(outside, path.join(archive, "manifest.json"));
  const pinned = await openPinnedDirectory(archive);
  try {
    await assert.rejects(pinned.openRead("manifest.json"), /pinned_fs_not_regular_file|pinned_fs_leaf_changed_during_open/);
    for (const invalid of ["../outside.txt", ".", "..", "/tmp/escape", "a/b", ""]) {
      await assert.rejects(pinned.createExclusive(invalid), /pinned_fs_invalid_child_name/);
    }
    assert.equal(await readFile(outside, "utf8"), "outside");
  } finally {
    await pinned.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("PINNED-FS-03: adapter fails closed off Linux and after its descriptor is closed", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "re-pinned-fs-close-"));
  const archive = path.join(root, "archive");
  await mkdir(archive);
  if (process.platform !== "linux") {
    const { openPinnedDirectory: openDirectory } = await import("./helpers/pinnedArchiveFs.mjs");
    await assert.rejects(openDirectory(archive), /pinned_fs_unavailable_fail_closed/);
  } else {
    const pinned = await openPinnedDirectory(archive);
    await pinned.close();
    await assert.rejects(pinned.list(), /pinned_fs_handle_closed/);
    await assert.rejects(pinned.sync(), /pinned_fs_handle_closed/);
  }
  await rm(root, { recursive: true, force: true });
});

test("PINNED-FS-04: opening through a pre-existing symlinked ancestor follows that ancestor", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd is required for this adapter prototype");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-pinned-fs-ancestor-"));
  const realParent = path.join(root, "real-parent");
  const aliasParent = path.join(root, "trusted-looking-alias");
  const archive = path.join(realParent, "archive");
  const throughAlias = path.join(aliasParent, "archive");
  await mkdir(archive, { recursive: true });
  await symlink(realParent, aliasParent, "dir");
  await writeFile(path.join(archive, "marker.txt"), "resolved-through-ancestor");
  try {
    // openPinnedDirectory rejects a symlink at the final archive component,
    // but lstat/open of that component still traverse an existing symlink in
    // an ancestor. The descriptor therefore pins the resolved target, not
    // proof that the supplied path's complete ancestor chain was trusted.
    const pinned = await openPinnedDirectory(throughAlias);
    try {
      const marker = await pinned.openRead("marker.txt");
      try {
        assert.equal(await marker.readFile("utf8"), "resolved-through-ancestor");
      } finally {
        await marker.close();
      }
    } finally {
      await pinned.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
