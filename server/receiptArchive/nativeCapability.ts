export interface NativeReceiptEntryMetadata {
  identityVersion: 3;
  name: string;
  type: "file" | "directory" | "symlink" | "other";
  dev: number;
  ino: number;
  size: number;
  dev64: bigint;
  ino64: bigint;
  size64: bigint;
  mode: number;
  mtimeMs: number;
  ctimeMs: number;
  mtimeSec: number;
  mtimeNsec: number;
  ctimeSec: number;
  ctimeNsec: number;
  mtimeSec64: bigint;
  ctimeSec64: bigint;
}

export interface NativeMountIdentityV4 {
  identityAbiVersion: 4;
  mntIdUnique: bigint;
  mntIdUniqueValid: true;
}

/** Durable root-directory identity read from the retained descriptor with fstat; mount ID remains a separate live-epoch value. */
export interface NativeDirectoryDescriptorIdentityV5 {
  identityAbiVersion: 5;
  dev64: bigint;
  ino64: bigint;
  mode: number;
  uid: number;
  gid: number;
  identityValid: true;
}

export interface NativeReceiptFileCapability {
  assertIdentity(expected: NativeReceiptEntryMetadata): void;
  read(maxBytes: number): Buffer;
  assertUnchanged(): void;
  write(bytes: Buffer): number;
  sync(): void;
  close(): void;
  readAsync(maxBytes: number): Promise<Buffer>;
  writeAsync(bytes: Buffer): Promise<number>;
  syncAsync(): Promise<void>;
  closeAsync(): Promise<void>;
}

export type NativePinnedRemovalOutcome = 'removed' | 'stale' | 'absent' | 'uncertain';
export type NativePinnedMoveOutcome = 'moved' | 'stale' | 'absent' | 'uncertain';

export interface NativeReceiptDirectoryCapability {
  /** Optional on legacy v3 adapters; required before enabling mount-identity-dependent transactions. */
  getMountIdentity?(): NativeMountIdentityV4;
  /** Optional on legacy adapters; required to persist and revalidate a participant root across restart epochs. */
  getDirectoryIdentity?(): NativeDirectoryDescriptorIdentityV5;
  assertPrivate(): void;
  lockExclusive(): void;
  assertLocked(): void;
  unlock(): void;
  assertIdentity(expected: NativeReceiptEntryMetadata): void;
  assertChildIdentity(name: string, pinnedChild: NativeReceiptDirectoryCapability): void;
  assertChildArchiveIdentity(name: string, pinnedChild: NativeReceiptDirectoryCapability): void;
  assertArchiveEntryIdentity(name: string, pinnedFile: NativeReceiptFileCapability): void;
  listEntries(): NativeReceiptEntryMetadata[];
  openChild(name: string): NativeReceiptDirectoryCapability;
  openChildArchive(name: string, expected: NativeReceiptEntryMetadata): NativeReceiptDirectoryCapability;
  openReadArchive(name: string, expected: NativeReceiptEntryMetadata): NativeReceiptFileCapability;
  mkdir(name: string, mode?: number): void;
  openRead(name: string): NativeReceiptFileCapability;
  openLock(name: string): NativeReceiptFileCapability;
  assertEntryIdentity(name: string, pinnedFile: NativeReceiptFileCapability): void;
  createExclusive(name: string, mode?: number): NativeReceiptFileCapability;
  publish(stagedName: string, destinationName: string, noReplace: boolean): void;
  publishFileBetween(sourceName: string, pinnedFile: NativeReceiptFileCapability, targetDirectory: NativeReceiptDirectoryCapability, targetName: string, noReplace?: boolean): void;
  unlink(name: string): void;
  rmdir(name: string): void;
  unlinkPinned(name: string, pinnedFile: NativeReceiptFileCapability): NativePinnedRemovalOutcome;
  rmdirPinned(name: string, pinnedDirectory: NativeReceiptDirectoryCapability): NativePinnedRemovalOutcome;
  movePinnedToTombstone(name: string, tombstoneName: string, pinnedFile: NativeReceiptFileCapability): NativePinnedMoveOutcome;
  moveDirectoryToTombstone(name: string, tombstoneName: string, pinnedDirectory: NativeReceiptDirectoryCapability): NativePinnedMoveOutcome;
  unlinkPinnedTombstone(tombstoneName: string, pinnedFile: NativeReceiptFileCapability): NativePinnedRemovalOutcome;
  rmdirPinnedTombstone(tombstoneName: string, pinnedDirectory: NativeReceiptDirectoryCapability): NativePinnedRemovalOutcome;
  list(): string[];
  sync(): void;
  close(): void;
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

export interface NativeReceiptMountIdentityV4Capability extends NativeReceiptDirectoryCapability {
  getMountIdentity(): NativeMountIdentityV4;
}

export function isNativeReceiptMountIdentityV4Capability(
  value: unknown,
): value is NativeReceiptMountIdentityV4Capability {
  return isNativeReceiptDirectoryCapability(value) &&
    typeof (value as NativeReceiptDirectoryCapability).getMountIdentity === "function";
}

export function requireNativeMountIdentityV4(
  directory: NativeReceiptDirectoryCapability,
): NativeMountIdentityV4 {
  const identity = directory.getMountIdentity?.();
  if (!identity || identity.identityAbiVersion !== 4 ||
      identity.mntIdUniqueValid !== true || typeof identity.mntIdUnique !== "bigint" ||
      identity.mntIdUnique < 0n) {
    throw new Error("Native participant lacks a valid STATX_MNT_ID_UNIQUE ABI v4 identity.");
  }
  return identity;
}

/**
 * Re-read the mount identity from the retained descriptor and compare it with
 * a snapshot captured in the same live mount namespace. Never persist this
 * value as a reboot-stable participant identity: recovery after restart must
 * reopen and requalify every participant before constructing a new snapshot.
 */
export function assertNativeMountIdentityV4Unchanged(
  directory: NativeReceiptDirectoryCapability,
  expected: NativeMountIdentityV4,
): NativeMountIdentityV4 {
  if (!expected || expected.identityAbiVersion !== 4 ||
      expected.mntIdUniqueValid !== true || typeof expected.mntIdUnique !== "bigint" ||
      expected.mntIdUnique < 0n) {
    throw new Error("Expected native participant mount identity is invalid.");
  }
  const actual = requireNativeMountIdentityV4(directory);
  if (actual.mntIdUnique !== expected.mntIdUnique) {
    throw new Error("native_participant_mount_identity_changed");
  }
  return actual;
}


export interface NativeReceiptDirectoryIdentityV5Capability extends NativeReceiptDirectoryCapability {
  getDirectoryIdentity(): NativeDirectoryDescriptorIdentityV5;
}

export function isNativeReceiptDirectoryIdentityV5Capability(
  value: unknown,
): value is NativeReceiptDirectoryIdentityV5Capability {
  return isNativeReceiptDirectoryCapability(value) &&
    typeof (value as NativeReceiptDirectoryCapability).getDirectoryIdentity === "function";
}

export function requireNativeDirectoryIdentityV5(
  directory: NativeReceiptDirectoryCapability,
): NativeDirectoryDescriptorIdentityV5 {
  const identity = directory.getDirectoryIdentity?.();
  if (!identity || identity.identityAbiVersion !== 5 || identity.identityValid !== true ||
      typeof identity.dev64 !== "bigint" || typeof identity.ino64 !== "bigint" ||
      identity.dev64 < 0n || identity.ino64 < 0n ||
      !Number.isInteger(identity.mode) || (identity.mode & 0o170000) !== 0o040000 ||
      !Number.isInteger(identity.uid) || identity.uid < 0 || identity.uid > 0xffffffff ||
      !Number.isInteger(identity.gid) || identity.gid < 0 || identity.gid > 0xffffffff) {
    throw new Error("Native participant lacks a valid descriptor-bound directory identity ABI v5.");
  }
  return identity;
}

/**
 * Compare durable directory identity after reopening a participant from its
 * trusted root. Capture a new ABI v4 mount ID separately for the current live
 * epoch; never store that mount ID in the restart-stable participant identity.
 */
export function assertNativeDirectoryIdentityV5Unchanged(
  directory: NativeReceiptDirectoryCapability,
  expected: NativeDirectoryDescriptorIdentityV5,
): NativeDirectoryDescriptorIdentityV5 {
  if (!expected || expected.identityAbiVersion !== 5 || expected.identityValid !== true ||
      typeof expected.dev64 !== "bigint" || typeof expected.ino64 !== "bigint" ||
      expected.dev64 < 0n || expected.ino64 < 0n ||
      !Number.isInteger(expected.mode) || (expected.mode & 0o170000) !== 0o040000 ||
      !Number.isInteger(expected.uid) || expected.uid < 0 || expected.uid > 0xffffffff ||
      !Number.isInteger(expected.gid) || expected.gid < 0 || expected.gid > 0xffffffff) {
    throw new Error("Expected native participant directory identity is invalid.");
  }
  const actual = requireNativeDirectoryIdentityV5(directory);
  if (actual.dev64 !== expected.dev64 || actual.ino64 !== expected.ino64 ||
      actual.mode !== expected.mode || actual.uid !== expected.uid || actual.gid !== expected.gid) {
    throw new Error("native_participant_directory_identity_changed");
  }
  return actual;
}

export interface NativeReceiptDescriptorAddon {
  openTrusted(absoluteTrustedRoot: string): NativeReceiptDirectoryCapability;
  openTrustedAsync(absoluteTrustedRoot: string): Promise<NativeReceiptDirectoryCapability>;
}

const DIRECTORY_METHODS = [
  "assertPrivate", "lockExclusive", "assertLocked", "unlock", "assertIdentity", "assertChildIdentity", "assertChildArchiveIdentity", "assertArchiveEntryIdentity", "listEntries", "openChild", "openChildArchive", "openReadArchive", "mkdir", "openRead", "openLock", "assertEntryIdentity", "createExclusive",
  "publish", "publishFileBetween", "unlink", "rmdir", "unlinkPinned", "rmdirPinned", "movePinnedToTombstone", "moveDirectoryToTombstone", "unlinkPinnedTombstone", "rmdirPinnedTombstone", "list", "sync", "close",
  "openChildAsync", "mkdirAsync", "openReadAsync", "createExclusiveAsync",
  "publishAsync", "unlinkAsync", "rmdirAsync", "listAsync", "syncAsync", "closeAsync"
] as const;
const FILE_METHODS = ["assertIdentity", "read", "assertUnchanged", "write", "sync", "close", "readAsync", "writeAsync", "syncAsync", "closeAsync"] as const;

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
    typeof (value as Record<string, unknown>).openTrusted === "function" &&
    typeof (value as Record<string, unknown>).openTrustedAsync === "function";
}

export function assertNativeReceiptDirectoryCapability(
  value: unknown
): asserts value is NativeReceiptDirectoryCapability {
  if (!isNativeReceiptDirectoryCapability(value)) {
    throw new Error("native_archive_descriptor_capability_incomplete");
  }
}
