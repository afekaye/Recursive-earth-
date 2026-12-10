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
