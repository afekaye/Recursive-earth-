import assert from "node:assert/strict";
import test from "node:test";
import {
  assertNativeReceiptDirectoryCapability,
  assertNativeMountIdentityV4Unchanged,
  isNativeReceiptDescriptorAddon,
  isNativeReceiptDirectoryCapability,
  isNativeReceiptFileCapability,
  isNativeReceiptMountIdentityV4Capability,
  requireNativeMountIdentityV4,
  assertNativeDirectoryIdentityV5Unchanged,
  isNativeReceiptDirectoryIdentityV5Capability,
  requireNativeDirectoryIdentityV5,
  type NativeDirectoryDescriptorIdentityV5,
  type NativeMountIdentityV4,
  type NativeReceiptDirectoryCapability,
  type NativeReceiptFileCapability
} from "../server/receiptArchive/nativeCapability.ts";

const file: NativeReceiptFileCapability = {
  assertIdentity: (_expected) => undefined,
  read: (_maxBytes: number) => Buffer.alloc(0),
  assertUnchanged: () => undefined,
  write: (_bytes: Buffer) => 0,
  sync: () => undefined,
  close: () => undefined,
  readAsync: async (_maxBytes: number) => Buffer.alloc(0),
  writeAsync: async (_bytes: Buffer) => 0,
  syncAsync: async () => undefined,
  closeAsync: async () => undefined
};
let directory: NativeReceiptDirectoryCapability;
directory = {
  assertPrivate: () => undefined,
  lockExclusive: () => undefined,
  assertLocked: () => undefined,
  unlock: () => undefined,
  assertIdentity: (_expected) => undefined,
  assertChildIdentity: (_name, _pinnedChild) => undefined,
  assertChildArchiveIdentity: (_name, _pinnedChild) => undefined,
  assertArchiveEntryIdentity: (_name, _pinnedFile) => undefined,
  listEntries: () => [],
  openChild: (_name: string) => directory,
  openChildArchive: (_name, _expected) => directory,
  openReadArchive: (_name, _expected) => file,
  mkdir: (_name: string, _mode?: number) => undefined,
  openRead: (_name: string) => file,
  openLock: (_name: string) => file,
  assertEntryIdentity: (_name: string, _pinnedFile: NativeReceiptFileCapability) => undefined,
  createExclusive: (_name: string, _mode?: number) => file,
  publish: (_staged: string, _destination: string, _noReplace: boolean) => undefined,
  publishFileBetween: (_source: string, _pinned: NativeReceiptFileCapability, _target: NativeReceiptDirectoryCapability, _name: string, _noReplace?: boolean) => undefined,
  unlink: (_name: string) => undefined,
  rmdir: (_name: string) => undefined,
  unlinkPinned: (_name: string, _pinnedFile: NativeReceiptFileCapability) => 'removed',
  rmdirPinned: (_name: string, _pinnedDirectory: NativeReceiptDirectoryCapability) => 'removed',
  movePinnedToTombstone: (_name, _tombstone, _pinnedFile) => 'moved',
  moveDirectoryToTombstone: (_name, _tombstone, _pinnedDirectory) => 'moved',
  unlinkPinnedTombstone: (_tombstone, _pinnedFile) => 'removed',
  rmdirPinnedTombstone: (_tombstone, _pinnedDirectory) => 'removed',
  list: () => [],
  sync: () => undefined,
  close: () => undefined,
  openChildAsync: async (_name: string) => directory,
  mkdirAsync: async (_name: string, _mode?: number) => undefined,
  openReadAsync: async (_name: string) => file,
  createExclusiveAsync: async (_name: string, _mode?: number) => file,
  publishAsync: async (_staged: string, _destination: string, _noReplace: boolean) => undefined,
  unlinkAsync: async (_name: string) => undefined,
  rmdirAsync: async (_name: string) => undefined,
  listAsync: async () => [],
  syncAsync: async () => undefined,
  closeAsync: async () => undefined
};

test("native receipt file capability requires bounded async read/write and durable close/sync methods", () => {
  assert.equal(isNativeReceiptFileCapability(file), true);
  assert.equal(isNativeReceiptFileCapability({ readAsync: file.readAsync }), false);
});

test("native receipt directory capability requires the complete descriptor-relative method surface", () => {
  assert.equal(isNativeReceiptDirectoryCapability(directory), true);
  const incomplete = { ...directory };
  delete (incomplete as Partial<NativeReceiptDirectoryCapability>).publishAsync;
  assert.equal(isNativeReceiptDirectoryCapability(incomplete), false);
  assert.throws(() => assertNativeReceiptDirectoryCapability(incomplete), /native_archive_descriptor_capability_incomplete/);
});

test("native descriptor addon requires both synchronous store and asynchronous archive openers", () => {
  assert.equal(isNativeReceiptDescriptorAddon({
    openTrusted: () => directory,
    openTrustedAsync: async () => directory
  }), true);
  assert.equal(isNativeReceiptDescriptorAddon({ openTrustedAsync: async () => directory }), false);
});

test("ABI v4 mount identity capability is explicitly detected and legacy adapters fail closed", () => {
  const identity: NativeMountIdentityV4 = {
    identityAbiVersion: 4,
    mntIdUnique: 41n,
    mntIdUniqueValid: true
  };
  const mountAware: NativeReceiptDirectoryCapability = {
    ...directory,
    getMountIdentity: () => identity
  };
  assert.equal(isNativeReceiptMountIdentityV4Capability(mountAware), true);
  assert.deepEqual(requireNativeMountIdentityV4(mountAware), identity);
  assert.equal(isNativeReceiptMountIdentityV4Capability(directory), false);
  assert.throws(() => requireNativeMountIdentityV4(directory), /lacks a valid STATX_MNT_ID_UNIQUE/);
});

test("ABI v4 participant revalidation compares the live descriptor mount identity exactly", () => {
  let current: NativeMountIdentityV4 = {
    identityAbiVersion: 4,
    mntIdUnique: 9007199254740997n,
    mntIdUniqueValid: true
  };
  const mountAware: NativeReceiptDirectoryCapability = {
    ...directory,
    getMountIdentity: () => current
  };
  const captured = requireNativeMountIdentityV4(mountAware);
  assert.equal(assertNativeMountIdentityV4Unchanged(mountAware, captured).mntIdUnique, captured.mntIdUnique);
  current = { ...current, mntIdUnique: 9007199254740998n };
  assert.throws(
    () => assertNativeMountIdentityV4Unchanged(mountAware, captured),
    /native_participant_mount_identity_changed/
  );
});

test("ABI v4 mount identity snapshots reject malformed or non-BigInt expected values", () => {
  const mountAware: NativeReceiptDirectoryCapability = {
    ...directory,
    getMountIdentity: () => ({ identityAbiVersion: 4, mntIdUnique: 7n, mntIdUniqueValid: true })
  };
  assert.throws(
    () => assertNativeMountIdentityV4Unchanged(mountAware, {
      identityAbiVersion: 4,
      mntIdUnique: 7 as unknown as bigint,
      mntIdUniqueValid: true
    }),
    /Expected native participant mount identity is invalid/
  );
});


test("ABI v5 directory identity capability detects durable descriptor-bound root identity", () => {
  const identity: NativeDirectoryDescriptorIdentityV5 = {
    identityAbiVersion: 5,
    dev64: 9007199254740997n,
    ino64: 9007199254740999n,
    mode: 0o40700,
    uid: 1000,
    gid: 1000,
    identityValid: true
  };
  const identityAware: NativeReceiptDirectoryCapability = {
    ...directory,
    getDirectoryIdentity: () => identity
  };
  assert.equal(isNativeReceiptDirectoryIdentityV5Capability(identityAware), true);
  assert.deepEqual(requireNativeDirectoryIdentityV5(identityAware), identity);
  assert.equal(isNativeReceiptDirectoryIdentityV5Capability(directory), false);
  assert.throws(() => requireNativeDirectoryIdentityV5(directory), /lacks a valid descriptor-bound directory identity/);
});

test("ABI v5 participant root revalidation compares full BigInt device and inode identity", () => {
  let current: NativeDirectoryDescriptorIdentityV5 = {
    identityAbiVersion: 5,
    dev64: 9007199254740997n,
    ino64: 9007199254740999n,
    mode: 0o40700,
    uid: 1000,
    gid: 1000,
    identityValid: true
  };
  const identityAware: NativeReceiptDirectoryCapability = {
    ...directory,
    getDirectoryIdentity: () => current
  };
  const captured = requireNativeDirectoryIdentityV5(identityAware);
  assert.deepEqual(assertNativeDirectoryIdentityV5Unchanged(identityAware, captured), captured);
  current = { ...current, ino64: current.ino64 + 1n };
  assert.throws(
    () => assertNativeDirectoryIdentityV5Unchanged(identityAware, captured),
    /native_participant_directory_identity_changed/
  );
});

test("ABI v5 directory identity rejects malformed and non-directory identities", () => {
  const identityAware: NativeReceiptDirectoryCapability = {
    ...directory,
    getDirectoryIdentity: () => ({
      identityAbiVersion: 5,
      dev64: 1n,
      ino64: 2n,
      mode: 0o100600,
      uid: 1000,
      gid: 1000,
      identityValid: true
    })
  };
  assert.throws(() => requireNativeDirectoryIdentityV5(identityAware), /descriptor-bound directory identity ABI v5/);
});

import { removePinnedDirectoryTree } from "../server/receiptArchive/nativeDirectoryCleanup.ts";

test("uncertain root tombstone removal preserves the staged directory for reconciliation", () => {
  const expected = {
    identityVersion: 3 as const,
    name: "stage-root",
    type: "directory" as const,
    dev: 1,
    ino: 2,
    size: 0,
    dev64: 1n,
    ino64: 2n,
    size64: 0n,
    mode: 0o700,
    mtimeMs: 0,
    ctimeMs: 0,
    mtimeSec: 0,
    mtimeNsec: 0,
    ctimeSec: 0,
    ctimeNsec: 0,
    mtimeSec64: 0n,
    ctimeSec64: 0n
  };
  let parentListCalls = 0;
  let parentUnlocked = false;
  let childClosed = false;
  const child: NativeReceiptDirectoryCapability = {
    ...directory,
    listEntries: () => [],
    close: () => { childClosed = true; }
  };
  const parent: NativeReceiptDirectoryCapability = {
    ...directory,
    listEntries: () => {
      parentListCalls += 1;
      return parentListCalls === 1 ? [expected] : [{
        ...expected,
        name: ".re-pin-orphaned-tombstone",
        type: "directory" as const
      }];
    },
    openChildArchive: (_name, _metadata) => child,
    rmdirPinned: (_name, _pinnedChild) => "uncertain",
    unlock: () => { parentUnlocked = true; }
  };

  assert.throws(
    () => removePinnedDirectoryTree(parent, "stage-root", expected),
    /Pinned root directory cleanup uncertain: stage-root/
  );
  assert.equal(parentListCalls, 0,
    "an uncertain native outcome must not be reclassified by checking only the vanished original basename");
  assert.equal(parentUnlocked, true, "the parent namespace lock must be released");
  assert.equal(childClosed, true, "the retained child capability must be closed");
});
