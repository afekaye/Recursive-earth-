/** Synchronous per-account mutex for browser reconciliation entry points. */
export class AccountScopedSyncGuard {
  private readonly inFlight = new Set<string>();

  acquire(accountId: string): boolean {
    if (typeof accountId !== 'string' || !accountId.trim() || this.inFlight.has(accountId)) {
      return false;
    }
    this.inFlight.add(accountId);
    return true;
  }

  release(accountId: string): void {
    this.inFlight.delete(accountId);
  }

  get size(): number {
    return this.inFlight.size;
  }
}

/** A delayed response may update visible state only for its initiating account. */
export function isCurrentAccountSession(activeAccountId: string | null | undefined, capturedAccountId: string): boolean {
  return Boolean(capturedAccountId) && activeAccountId === capturedAccountId;
}

/** Do not acquire an account mutex while offline; callers may safely retry on reconnect. */
export function acquireAccountSyncIfOnline(
  isOnline: boolean,
  accountId: string,
  guard: AccountScopedSyncGuard
): boolean {
  return isOnline && guard.acquire(accountId);
}
