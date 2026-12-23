import assert from "node:assert/strict";
import test from "node:test";
import {
  assertNativeReceiptDirectoryCapability,
  isNativeReceiptDescriptorAddon,
  isNativeReceiptDirectoryCapability,
  isNativeReceiptFileCapability,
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
