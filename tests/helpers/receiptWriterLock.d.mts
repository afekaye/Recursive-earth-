export type ReceiptWriterLockOptions = {
  timeoutMs?: number;
  pollMs?: number;
  /** Deterministic test-only race injection seam; not a security control. */
  afterLockDirectoryCreated?: (paths: {
    archiveDir: string;
    lockDir: string;
    ownerFile: string;
    token: string;
  }) => Promise<void> | void;
};
export function withReceiptWriterLock<T>(
  archiveDir: string,
  work: () => Promise<T>,
  options?: ReceiptWriterLockOptions
): Promise<T>;
