import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/**
 * Cross-process filesystem mutex for the isolated receipt-archive prototype.
 * Atomic mkdir acquires the lock. Stale locks are not auto-reclaimed: a crashed
 * writer causes a fail-closed timeout and requires verified manual recovery.
 *
 * afterLockDirectoryCreated is a deterministic fault-injection seam for tests.
 * It is not a security control; the current path-based implementation remains
 * vulnerable if an attacker can replace archiveDir between filesystem calls.
 */
export async function withReceiptWriterLock(archiveDir, work, options = {}) {
  const lockDir = path.join(archiveDir, ".receipt-writer.lock");
  const ownerFile = path.join(lockDir, "owner.json");
  const token = randomUUID();
  const timeoutMs = options.timeoutMs ?? 5_000;
  const pollMs = options.pollMs ?? 20;
  const deadline = Date.now() + timeoutMs;
  let acquired = false;

  while (!acquired) {
    try {
      await mkdir(lockDir);
      acquired = true;
      await options.afterLockDirectoryCreated?.({ archiveDir, lockDir, ownerFile, token });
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
}
