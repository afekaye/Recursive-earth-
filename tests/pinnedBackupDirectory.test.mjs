import assert from "node:assert/strict";
import { mkdtemp, mkdir, open, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openTrustedDirectoryChain } from "./helpers/pinnedArchiveFs.mjs";

const emptyManifest = JSON.stringify({ version: 2, generation: 0, segments: [] });

async function makeLayout() {
  const root = await mkdtemp(path.join(os.tmpdir(), "re-pinned-backup-boundary-"));
  const trusted = path.join(root, "trusted");
  const displaced = path.join(root, "trusted-displaced");
  const attacker = path.join(root, "attacker");
  const source = path.join(trusted, "backup-source");
  const destination = path.join(trusted, "backup-destination");
  const attackerSource = path.join(attacker, "backup-source");
  const attackerDestination = path.join(attacker, "backup-destination");
  await Promise.all([
    mkdir(source, { recursive: true }),
    mkdir(destination, { recursive: true }),
    mkdir(attackerSource, { recursive: true }),
    mkdir(attackerDestination, { recursive: true })
  ]);
  await writeFile(path.join(source, "manifest.json"), emptyManifest);
  await writeFile(path.join(attackerSource, "manifest.json"), emptyManifest);
  await writeFile(path.join(attackerDestination, "sentinel.txt"), "attacker-owned");
  return { root, trusted, displaced, attacker, source, destination, attackerSource, attackerDestination };
}

test("BACKUP-PIN-01: independently pinned backup source and destination survive ancestor replacement", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd pinned-directory prototype is required");
    return;
  }
  const f = await makeLayout();
  const sourcePin = await openTrustedDirectoryChain(f.source);
  const destinationPin = await openTrustedDirectoryChain(f.destination);
  try {
    await rename(f.trusted, f.displaced);
    await symlink(f.attacker, f.trusted, "dir");

    // The unpinned control demonstrates the threat: the substituted ancestor
    // redirects a path-based write into the attacker's destination directory.
    await writeFile(path.join(f.trusted, "backup-destination", "untrusted-control.txt"), "redirected");
    assert.equal(await readFile(path.join(f.attackerDestination, "untrusted-control.txt"), "utf8"), "redirected");

    // The source manifest and segment are read through the independently held
    // source capability, not by resolving the replaced ancestor again.
    const sourceManifest = await sourcePin.openRead("manifest.json");
    let manifestBytes;
    try { manifestBytes = await sourceManifest.readFile(); }
    finally { await sourceManifest.close(); }
    assert.equal(manifestBytes.toString("utf8"), emptyManifest);

    const segment = await sourcePin.createExclusive("segment-0001.ndjson");
    try {
      await segment.writeFile("receipt-record\n");
      await segment.sync();
    } finally { await segment.close(); }

    const staged = await destinationPin.createExclusive(".manifest-stage.tmp");
    try {
      await staged.writeFile(JSON.stringify({
        version: 2,
        generation: 1,
        segments: [{ file: "segment-0001.ndjson", sha256: "0".repeat(64) }]
      }));
      await staged.sync();
    } finally { await staged.close(); }
    await destinationPin.publishNoReplace(".manifest-stage.tmp", "manifest.json");
    await destinationPin.sync();

    const pinnedManifest = await destinationPin.openRead("manifest.json");
    try {
      const published = JSON.parse(await pinnedManifest.readFile("utf8"));
      assert.equal(published.generation, 1);
      assert.equal(published.segments[0].file, "segment-0001.ndjson");
    } finally { await pinnedManifest.close(); }

    assert.equal(await readFile(path.join(f.attackerDestination, "sentinel.txt"), "utf8"), "attacker-owned");
    await assert.rejects(
      open(path.join(f.attackerDestination, "manifest.json"), "r"),
      { code: "ENOENT" }
    );
    const anchoredDestination = path.join(f.displaced, "backup-destination");
    assert.equal(JSON.parse(await readFile(path.join(anchoredDestination, "manifest.json"), "utf8")).generation, 1);
    assert.equal(await readFile(path.join(f.displaced, "backup-source", "manifest.json"), "utf8"), emptyManifest);
  } finally {
    await sourcePin.close();
    await destinationPin.close();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("BACKUP-PIN-02: interrupted staged manifest is not published and destination collisions are not overwritten", async t => {
  if (process.platform !== "linux") {
    t.skip("Linux /proc/self/fd pinned-directory prototype is required");
    return;
  }
  const f = await makeLayout();
  const destinationPin = await openTrustedDirectoryChain(f.destination);
  try {
    const staged = await destinationPin.createExclusive(".manifest-interrupted.tmp");
    try {
      await staged.writeFile('{"version":2');
      await staged.sync();
      // Deterministic failure point: before atomic publication.
      throw new Error("injected_before_backup_manifest_publish");
    } catch (error) {
      assert.match(String(error), /injected_before_backup_manifest_publish/);
    } finally {
      await staged.close();
      await destinationPin.unlink(".manifest-interrupted.tmp");
    }
    await assert.rejects(destinationPin.openRead("manifest.json"), /ENOENT|not_regular_file/);

    const existing = await destinationPin.createExclusive("manifest.json");
    try { await existing.writeFile('{"generation":99}'); await existing.sync(); }
    finally { await existing.close(); }
    const replacement = await destinationPin.createExclusive(".manifest-replacement.tmp");
    try { await replacement.writeFile('{"generation":100}'); await replacement.sync(); }
    finally { await replacement.close(); }
    await assert.rejects(
      destinationPin.publishNoReplace(".manifest-replacement.tmp", "manifest.json"),
      { code: "EEXIST" }
    );
    const preserved = await destinationPin.openRead("manifest.json");
    try { assert.equal(await preserved.readFile("utf8"), '{"generation":99}'); }
    finally { await preserved.close(); }
  } finally {
    await destinationPin.close();
    await rm(f.root, { recursive: true, force: true });
  }
});
