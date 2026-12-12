import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export type ReceiptWriterLockOptions = {
  timeoutMs?: number;
  pollMs?: number;
};

/**
 * Cross-process filesystem mutex for the isolated receipt-archive prototype.
 * Lock acquisition is the atomic mkdir. Stale locks are deliberately NOT
 * auto-reclaimed: a crashed writer causes a fail-closed timeout and requires
 * an operator to establish that no writer remains before manual cleanup.
 */
export async function withReceiptWriterLock<T>(
  archiveDir: string,
  work: () => Promise<T>,
  options: ReceiptWriterLockOptions = {}
): Promise<T> {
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
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= deadline) {
        throw new Error("writer_lock_timeout_fail_closed");
      }
      await delay(Math.min(pollMs, Math.max(1, deadline - Date.now())));
    }
  }

  try {
    return await work();
  } finally {
    let owner: { token?: string } | undefined;
    try {
      owner = JSON.parse(await readFile(ownerFile, "utf8")) as { token?: string };
    } catch {
      throw new Error("writer_lock_owner_unreadable_fail_closed");
    }
    if (owner.token !== token) throw new Error("writer_lock_ownership_changed_fail_closed");
    await rm(lockDir, { recursive: true });
  }
}
