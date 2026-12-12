import type { FileHandle } from "node:fs/promises";

export interface PinnedDirectory {
  readonly path: string;
  isOpen(): boolean;
  openRead(name: string): Promise<FileHandle>;
  createExclusive(name: string, mode?: number): Promise<FileHandle>;
  mkdir(name: string, mode?: number): Promise<void>;
  renameReplace(fromName: string, toName: string): Promise<void>;
  publishNoReplace(stagedName: string, destinationName: string): Promise<void>;
  unlink(name: string): Promise<void>;
  list(): Promise<string[]>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface TrustedDirectoryChainOptions {
  beforeComponentOpen?: (details: {
    component: string;
    index: number;
    parentDev: number;
    parentIno: number;
  }) => Promise<void> | void;
  afterComponentOpen?: (details: {
    component: string;
    index: number;
    uid: number;
    mode: number;
    dev: number;
    ino: number;
  }) => Promise<void> | void;
}

export function isPinnedDirectoryCapability(value: unknown): value is PinnedDirectory;

export function openPinnedDirectory(directoryPath: string): Promise<PinnedDirectory>;
export function openTrustedDirectoryChain(
  absolutePath: string,
  options?: TrustedDirectoryChainOptions
): Promise<PinnedDirectory>;
