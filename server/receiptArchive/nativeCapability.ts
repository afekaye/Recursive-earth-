export interface NativeReceiptFileCapability {
  readAsync(maxBytes: number): Promise<Buffer>;
  writeAsync(bytes: Buffer): Promise<number>;
  syncAsync(): Promise<void>;
  closeAsync(): Promise<void>;
}

export interface NativeReceiptDirectoryCapability {
  assertPrivate(): void;
  openChildAsync(name: string): Promise<NativeReceiptDirectoryCapability>;
  mkdirAsync(name: string, mode?: number): Promise<void>;
  openReadAsync(name: string): Promise<NativeReceiptFileCapability>;
  createExclusiveAsync(name: string, mode?: number): Promise<NativeReceiptFileCapability>;
  publishAsync(stagedName: string, destinationName: string, noReplace: boolean): Promise<void>;
  unlinkAsync(name: string): Promise<void>;
  rmdirAsync(name: string): Promise<void>;
  listAsync(): Promise<string[]>;
  syncAsync(): Promise<void>;
  closeAsync(): Promise<void>;
}

export interface NativeReceiptDescriptorAddon {
  openTrustedAsync(absoluteTrustedRoot: string): Promise<NativeReceiptDirectoryCapability>;
}

const DIRECTORY_METHODS = [
  "assertPrivate", "openChildAsync", "mkdirAsync", "openReadAsync",
  "createExclusiveAsync", "publishAsync", "unlinkAsync", "rmdirAsync",
  "listAsync", "syncAsync", "closeAsync"
] as const;
const FILE_METHODS = ["readAsync", "writeAsync", "syncAsync", "closeAsync"] as const;

function hasMethods(value: unknown, methods: readonly string[]): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return methods.every(method => typeof (value as Record<string, unknown>)[method] === "function");
}

export function isNativeReceiptFileCapability(value: unknown): value is NativeReceiptFileCapability {
  return hasMethods(value, FILE_METHODS);
}

export function isNativeReceiptDirectoryCapability(value: unknown): value is NativeReceiptDirectoryCapability {
  return hasMethods(value, DIRECTORY_METHODS);
}

export function isNativeReceiptDescriptorAddon(value: unknown): value is NativeReceiptDescriptorAddon {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).openTrustedAsync === "function";
}

export function assertNativeReceiptDirectoryCapability(
  value: unknown
): asserts value is NativeReceiptDirectoryCapability {
  if (!isNativeReceiptDirectoryCapability(value)) {
    throw new Error("native_archive_descriptor_capability_incomplete");
  }
}
