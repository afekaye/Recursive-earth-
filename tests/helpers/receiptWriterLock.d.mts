export type ReceiptWriterLockOptions = {
  timeoutMs?: number;
  pollMs?: number;
};
export function withReceiptWriterLock<T>(
  archiveDir: string,
  work: () => Promise<T>,
  options?: ReceiptWriterLockOptions
): Promise<T>;
