import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isPinnedDirectoryCapability, openPinnedDirectory, openTrustedDirectoryChain } from "./helpers/pinnedArchiveFs.mjs";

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

test("PINNED-FS-04: opening through a pre-existing symlinked ancestor fails closed", async t => {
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
    // The complete path is traversed from a trusted root descriptor.
    // A pre-existing symlink at any ancestor must fail closed rather than
    // silently pinning the symlink target.
    await assert.rejects(
      openPinnedDirectory(throughAlias),
      /pinned_fs_symlink_or_non_directory_component/
    );
    await assert.rejects(
      openPinnedDirectory(`${root}/real-parent/../real-parent/archive`),
      /pinned_fs_invalid_path_component/
    );
    await assert.rejects(
      openPinnedDirectory("relative/archive"),
      /pinned_fs_invalid_absolute_path/
    );
    const pinned = await openPinnedDirectory(archive);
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

test("PINNED-FS-07: ancestor replacement between descriptor traversal steps fails closed", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd is required for this adapter prototype");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-pinned-fs-race-"));
  const trusted = path.join(root, "trusted");
  const displaced = path.join(root, "trusted-displaced");
  const attacker = path.join(root, "attacker");
  await mkdir(path.join(trusted, "archive"), { recursive: true });
  await mkdir(path.join(attacker, "archive"), { recursive: true });
  try {
    await assert.rejects(
      openTrustedDirectoryChain(path.join(trusted, "archive"), {
        beforeComponentOpen: async ({ component }: { component: string }) => {
          if (component !== "trusted") return;
          await rename(trusted, displaced);
          await symlink(attacker, trusted, "dir");
        }
      }),
      /pinned_fs_symlink_or_non_directory_component/
    );
    await access(path.join(displaced, "archive"));
    await access(path.join(attacker, "archive"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("PINNED-FS-05: manifest-authoritative append and lookup stay on the pinned directory after ancestor substitution", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd is required for this adapter prototype");
    return;
  }
  const { createHash } = await import("node:crypto");
  const root = await mkdtemp(path.join(os.tmpdir(), "re-pinned-receipt-archive-"));
  const parent = path.join(root, "archive-parent");
  const displaced = path.join(root, "archive-parent-displaced");
  const attacker = path.join(root, "attacker-parent");
  const archivePath = path.join(parent, "archive");
  const attackerArchive = path.join(attacker, "archive");
  await mkdir(archivePath, { recursive: true });
  await mkdir(attackerArchive, { recursive: true });
  const initialManifest = { version: 2, generation: 0, segments: [] };
  await writeFile(path.join(archivePath, "manifest.json"), JSON.stringify(initialManifest));
  await writeFile(path.join(attackerArchive, "manifest.json"), JSON.stringify(initialManifest));
  const pinned = await openPinnedDirectory(archivePath);
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
  const readText = async (name: string) => {
    const handle = await pinned.openRead(name);
    try { return await handle.readFile("utf8"); } finally { await handle.close(); }
  };
  const atomicWrite = async (name: string, bytes: string) => {
    const temp = `tmp-${name}-${process.pid}`;
    const handle = await pinned.createExclusive(temp);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    await pinned.renameReplace(temp, name);
    await pinned.sync();
  };
  try {
    // The descriptor is opened before the path's ancestor is replaced.
    await rename(parent, displaced);
    await symlink(attacker, parent, "dir");

    const receipt = JSON.stringify({ txId: "pinned-commit-1", outcome: "committed" });
    const segment = "segment-000001.ndjson";
    await atomicWrite(segment, receipt + "\\n");
    const current = JSON.parse(await readText("manifest.json")) as {
      version: number; generation: number; segments: { file: string; sha256: string }[]
    };
    const next = {
      ...current,
      generation: current.generation + 1,
      segments: [...current.segments, { file: segment, sha256: digest(receipt + "\\n") }]
    };
    await atomicWrite("manifest.json", JSON.stringify(next));

    const committed = JSON.parse(await readText("manifest.json")) as typeof next;
    assert.equal(committed.generation, 1);
    const segmentText = await readText(committed.segments[0].file);
    assert.equal(digest(segmentText), committed.segments[0].sha256);
    assert.match(segmentText, /pinned-commit-1/);

    const originalManifest = JSON.parse(await readFile(path.join(displaced, "archive", "manifest.json"), "utf8"));
    const attackerManifest = JSON.parse(await readFile(path.join(attackerArchive, "manifest.json"), "utf8"));
    assert.equal(originalManifest.generation, 1);
    assert.equal(attackerManifest.generation, 0);
    assert.equal(await readFile(path.join(displaced, "archive", segment), "utf8"), receipt + "\\n");
    await assert.rejects(access(path.join(attackerArchive, segment)), { code: "ENOENT" });
  } finally {
    await pinned.close();
    await rm(root, { recursive: true, force: true });
  }
});


test("PINNED-FS-06: capability identity and liveness cannot be forged or shadowed", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd is required for this adapter prototype");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-pinned-fs-capability-"));
  const archive = path.join(root, "archive");
  const attacker = path.join(root, "attacker");
  await mkdir(archive);
  await mkdir(attacker);
  await writeFile(path.join(attacker, "sentinel.txt"), "attacker-data");
  const pinned = await openPinnedDirectory(archive);
  try {
    assert.equal(isPinnedDirectoryCapability(pinned), true);
    assert.equal(isPinnedDirectoryCapability({ path: attacker, isOpen: () => true }), false);
    assert.equal(Object.isFrozen(pinned), true);
    assert.throws(() => { (pinned as unknown as { path: string }).path = attacker; }, TypeError);
    assert.throws(() => { (pinned as unknown as { isOpen: () => boolean }).isOpen = () => true; }, TypeError);
    const created = await pinned.createExclusive("capability-proof.txt");
    await created.writeFile("pinned-only");
    await created.close();
    assert.equal(await readFile(path.join(archive, "capability-proof.txt"), "utf8"), "pinned-only");
    await assert.rejects(access(path.join(attacker, "capability-proof.txt")), { code: "ENOENT" });
    await pinned.close();
    assert.equal(isPinnedDirectoryCapability(pinned), false);
    await assert.rejects(pinned.createExclusive("after-close.txt"), /pinned_fs_handle_closed/);
    await assert.equal(await readFile(path.join(attacker, "sentinel.txt"), "utf8"), "attacker-data");
  } finally {
    await pinned.close();
    await rm(root, { recursive: true, force: true });
  }
});
