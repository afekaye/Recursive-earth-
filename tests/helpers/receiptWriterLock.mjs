import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

/**
 * Linux-only pinned-directory mutex for the isolated receipt-archive prototype.
 * Every lock child operation resolves through an already-open archive directory
 * descriptor. If procfs pinning is unavailable, this helper fails closed.
 * Stale locks are not auto-reclaimed.
 *
 * This pins the supplied archive directory after it is opened. Its ancestor
 * chain must itself be supplied from a trusted location; this helper is not a
 * portable openat(2) implementation and is not imported by production.
 */
async function openPinnedArchiveDirectory(archiveDir) {
  if (process.platform !== "linux") {
    throw new Error("writer_lock_pinned_directory_unavailable_fail_closed");
  }
  // A trusted caller may pass the exact /proc/self/fd path exported by the
  // test-only PinnedDirectory capability. Opening that magic link duplicates
  // the already-held directory reference; lstat would incorrectly classify
  // the procfs descriptor link itself as a symlink. Arbitrary paths retain
  // the stricter lstat/O_NOFOLLOW/fstat acquisition below.
  const isHeldDirectoryFd = /^\/proc\/self\/fd\/[0-9]+$/.test(archiveDir);
  const before = isHeldDirectoryFd ? undefined : await lstat(archiveDir);
  if (before && (before.isSymbolicLink() || !before.isDirectory())) {
    throw new Error("writer_lock_archive_directory_not_regular_directory");
  }
  const directory = await open(
    archiveDir,
    constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) |
      (isHeldDirectoryFd ? 0 : (constants.O_NOFOLLOW ?? 0))
  );
  try {
    const after = await directory.stat();
    if (!after.isDirectory() || (before && (after.dev !== before.dev || after.ino !== before.ino))) {
      throw new Error("writer_lock_archive_directory_changed_during_open");
    }
    // Probe procfs while the directory descriptor is live. Never fall back to
    // mutable absolute paths if descriptor-pinned traversal is unavailable.
    const probe = await open(`/proc/self/fd/${directory.fd}`, "r");
    await probe.close();
    return directory;
  } catch (error) {
    await directory.close();
    if (error?.code === "ENOENT" || error?.code === "EACCES") {
      throw new Error("writer_lock_pinned_directory_unavailable_fail_closed");
    }
    throw error;
  }
}

export async function withReceiptWriterLock(archiveDir, work, options = {}) {
  const archiveHandle = await openPinnedArchiveDirectory(archiveDir);
  const pinnedArchive = `/proc/self/fd/${archiveHandle.fd}`;
  const lockDir = `${pinnedArchive}/.receipt-writer.lock`;
  const ownerFile = `${lockDir}/owner.json`;
  const token = randomUUID();
  const timeoutMs = options.timeoutMs ?? 5_000;
  const pollMs = options.pollMs ?? 20;
  const deadline = Date.now() + timeoutMs;
  let acquired = false;

  try {
    while (!acquired) {
      try {
        await mkdir(lockDir);
        acquired = true;
        await options.afterLockDirectoryCreated?.({
          archiveDir, lockDir, ownerFile, token
        });
        const handle = await open(ownerFile, "wx");
        try {
          await handle.writeFile(JSON.stringify({
            token,
            pid: process.pid,
            acquiredAt: new Date().toISOString()
          }));
          await handle.sync();
        } finally {
          await handle.close();
        }
      } catch (error) {
        if (acquired) {
          // Cleanup remains anchored to the opened archive directory even if
          // archiveDir itself is renamed or replaced with a symlink.
          await rm(lockDir, { recursive: true, force: true });
          throw error;
        }
        if (error?.code !== "EEXIST") throw error;
        if (Date.now() >= deadline) throw new Error("writer_lock_timeout_fail_closed");
        await delay(Math.min(pollMs, Math.max(1, deadline - Date.now())));
      }
    }

    try {
      return await work();
    } finally {
      let owner;
      try {
        owner = JSON.parse(await readFile(ownerFile, "utf8"));
      } catch {
        throw new Error("writer_lock_owner_unreadable_fail_closed");
      }
      if (owner.token !== token) throw new Error("writer_lock_ownership_changed_fail_closed");
      await rm(lockDir, { recursive: true });
    }
  } finally {
    await archiveHandle.close();
  }
}
