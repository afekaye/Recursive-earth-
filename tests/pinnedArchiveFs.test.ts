import assert from "node:assert/strict";
import { access, chmod, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openPinnedDirectory, openTrustedDirectoryChain } from "./helpers/pinnedArchiveFs.mjs";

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


test("PINNED-CHAIN-01: complete absolute-path traversal rejects a symlink ancestor that final-component pinning follows", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd is required for this adapter prototype");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-trusted-chain-symlink-"));
  const realParent = path.join(root, "real-parent");
  const aliasParent = path.join(root, "alias-parent");
  const archive = path.join(realParent, "archive");
  await mkdir(archive, { recursive: true });
  await symlink(realParent, aliasParent, "dir");
  try {
    const legacy = await openPinnedDirectory(path.join(aliasParent, "archive"));
    await legacy.close();
    await assert.rejects(
      openTrustedDirectoryChain(path.join(aliasParent, "archive")),
      /pinned_fs_symlink_or_non_directory_component/
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("PINNED-CHAIN-02: substitution after a parent component is opened continues beneath the pinned original", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd is required for this adapter prototype");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-trusted-chain-swap-after-"));
  const parent = path.join(root, "parent");
  const displaced = path.join(root, "parent-displaced");
  const attacker = path.join(root, "attacker");
  await mkdir(path.join(parent, "archive"), { recursive: true });
  await mkdir(path.join(attacker, "archive"), { recursive: true });
  let substituted = false;
  const pinned = await openTrustedDirectoryChain(path.join(parent, "archive"), {
    afterComponentOpen: async ({ component }) => {
      if (component === "parent" && !substituted) {
        substituted = true;
        await rename(parent, displaced);
        await symlink(attacker, parent, "dir");
      }
    },
  });
  try {
    const marker = await pinned.createExclusive("chain-marker.txt");
    try { await marker.writeFile("original-directory"); await marker.sync(); }
    finally { await marker.close(); }
    assert.equal(await readFile(path.join(displaced, "archive", "chain-marker.txt"), "utf8"), "original-directory");
    await assert.rejects(access(path.join(attacker, "archive", "chain-marker.txt")), { code: "ENOENT" });
    assert.equal(substituted, true);
  } finally {
    await pinned.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("PINNED-CHAIN-03: parent substitution after its parent is pinned but before child open is rejected", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd is required for this adapter prototype");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-trusted-chain-swap-before-"));
  const parent = path.join(root, "parent");
  const displaced = path.join(root, "parent-original");
  const attacker = path.join(root, "attacker");
  await mkdir(path.join(parent, "archive"), { recursive: true });
  await mkdir(path.join(attacker, "archive"), { recursive: true });
  let substituted = false;
  try {
    await assert.rejects(
      openTrustedDirectoryChain(path.join(parent, "archive"), {
        beforeComponentOpen: async ({ component, index }) => {
          if (!substituted && component === "parent" && index > 0) {
            substituted = true;
            await rename(parent, displaced);
            await symlink(attacker, parent, "dir");
          }
        }
      }),
      /pinned_fs_symlink_or_non_directory_component/
    );
    assert.equal(substituted, true);
    await assert.rejects(access(path.join(attacker, "archive", "manifest.json")), { code: "ENOENT" });
    await access(path.join(displaced, "archive"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("PINNED-CHAIN-04: traversal, relative paths, empty components and non-canonical paths fail closed", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd is required for this adapter prototype");
    return;
  }
  for (const invalid of ["relative/archive", "/", "/tmp//archive", "/tmp/./archive", "/tmp/../archive"]) {
    await assert.rejects(openTrustedDirectoryChain(invalid), /pinned_fs_invalid_/);
  }
});

test("PINNED-CHAIN-05: group/world-writable non-sticky directories are rejected as untrusted components", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd is required for this adapter prototype");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-trusted-chain-mode-"));
  const unsafe = path.join(root, "unsafe");
  const archive = path.join(unsafe, "archive");
  await mkdir(archive, { recursive: true });
  await chmod(unsafe, 0o777);
  try {
    await assert.rejects(
      openTrustedDirectoryChain(archive),
      /pinned_fs_untrusted_component_permissions/
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("PINNED-FS-06: no-clobber publication atomically creates a destination and consumes its staged name", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd is required for this adapter prototype");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-pinned-publish-"));
  const archive = path.join(root, "archive");
  await mkdir(archive);
  const pinned = await openPinnedDirectory(archive);
  try {
    const staged = await pinned.createExclusive("manifest-next.tmp");
    try {
      await staged.writeFile("complete-manifest");
      await staged.sync();
    } finally { await staged.close(); }
    await pinned.publishNoReplace("manifest-next.tmp", "manifest.json");
    assert.equal(await readFile(path.join(archive, "manifest.json"), "utf8"), "complete-manifest");
    await assert.rejects(access(path.join(archive, "manifest-next.tmp")), { code: "ENOENT" });
    await pinned.sync();
  } finally {
    await pinned.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("PINNED-FS-07: no-clobber publication preserves an existing destination and leaves the staged file retryable", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd is required for this adapter prototype");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-pinned-no-clobber-"));
  const archive = path.join(root, "archive");
  await mkdir(archive);
  await writeFile(path.join(archive, "manifest.json"), "authoritative-old");
  const pinned = await openPinnedDirectory(archive);
  try {
    const staged = await pinned.createExclusive("manifest-next.tmp");
    try {
      await staged.writeFile("candidate-new");
      await staged.sync();
    } finally { await staged.close(); }
    await assert.rejects(pinned.publishNoReplace("manifest-next.tmp", "manifest.json"), { code: "EEXIST" });
    assert.equal(await readFile(path.join(archive, "manifest.json"), "utf8"), "authoritative-old");
    assert.equal(await readFile(path.join(archive, "manifest-next.tmp"), "utf8"), "candidate-new");
  } finally {
    await pinned.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("PINNED-FS-08: no-clobber publication rejects symlink staging sources", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd is required for this adapter prototype");
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "re-pinned-publish-symlink-"));
  const archive = path.join(root, "archive");
  const outside = path.join(root, "outside");
  await mkdir(archive);
  await writeFile(outside, "outside-content");
  await symlink(outside, path.join(archive, "candidate.tmp"));
  const pinned = await openPinnedDirectory(archive);
  try {
    await assert.rejects(pinned.publishNoReplace("candidate.tmp", "manifest.json"), /pinned_fs_publish_source_not_regular_file/);
    await assert.rejects(access(path.join(archive, "manifest.json")), { code: "ENOENT" });
    assert.equal(await readFile(outside, "utf8"), "outside-content");
  } finally {
    await pinned.close();
    await rm(root, { recursive: true, force: true });
  }
});
