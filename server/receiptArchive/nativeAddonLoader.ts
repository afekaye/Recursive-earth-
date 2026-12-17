import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { NativeReceiptDescriptorAddon, NativeReceiptDirectoryCapability } from './nativeCapability.ts';
import {
  isNativeReceiptDescriptorAddon,
  assertNativeReceiptDirectoryCapability,
} from './nativeCapability.ts';

const DEFAULT_ADDON_PATH = path.resolve(
  process.cwd(),
  'build',
  'native',
  'native_dirfd_capability.node',
);

export class NativeReceiptAddonLoadError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'NativeReceiptAddonLoadError';
  }
}

function resolveAddonPath(candidate: string | undefined): string {
  const value = candidate?.trim() || DEFAULT_ADDON_PATH;
  if (!path.isAbsolute(value)) {
    throw new NativeReceiptAddonLoadError('RE_NATIVE_DIRFD_ADDON must be an absolute path.');
  }
  return path.normalize(value);
}

/**
 * Load the production Node-API descriptor addon.
 *
 * There is deliberately no JavaScript/pathname fallback: callers that require
 * descriptor-pinned persistence must fail closed if the native capability is
 * absent, unsafe to load, or does not expose the complete asynchronous API.
 */
export function loadNativeReceiptDescriptorAddon(
  addonPath = process.env.RE_NATIVE_DIRFD_ADDON,
  loadModule: (absolutePath: string) => unknown = createRequire(import.meta.url),
): NativeReceiptDescriptorAddon {
  if (process.platform !== 'linux') {
    throw new NativeReceiptAddonLoadError(
      `Native descriptor persistence is supported only on Linux (received ${process.platform}).`,
    );
  }

  const absolutePath = resolveAddonPath(addonPath);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(absolutePath);
  } catch (error) {
    throw new NativeReceiptAddonLoadError(
      `Native descriptor addon is unavailable at ${absolutePath}; refusing pathname-based fallback.`,
      { cause: error },
    );
  }

  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o022) !== 0) {
    throw new NativeReceiptAddonLoadError(
      'Native descriptor addon must be a regular, non-symlink file not writable by group or others.',
    );
  }

  let candidate: unknown;
  try {
    candidate = loadModule(absolutePath);
  } catch (error) {
    throw new NativeReceiptAddonLoadError(
      `Unable to load native descriptor addon at ${absolutePath}.`,
      { cause: error },
    );
  }

  if (!isNativeReceiptDescriptorAddon(candidate)) {
    throw new NativeReceiptAddonLoadError('Native descriptor addon export contract is incomplete.');
  }

  // Probe one trusted directory only at the point of use; loading the module
  // itself must not open or mutate application data.
  return candidate;
}

/** Open and validate a retained root capability without exposing a pathname API. */
export async function openNativeReceiptRoot(
  addon: NativeReceiptDescriptorAddon,
  absoluteTrustedRoot: string,
) {
  if (!path.isAbsolute(absoluteTrustedRoot)) {
    throw new NativeReceiptAddonLoadError('Trusted receipt root must be an absolute path.');
  }

  const root = await addon.openTrustedAsync(path.normalize(absoluteTrustedRoot));
  try {
    assertNativeReceiptDirectoryCapability(root);
    root.assertPrivate();
    return root;
  } catch (error) {
    await root.closeAsync().catch(() => undefined);
    throw new NativeReceiptAddonLoadError(
      'Native descriptor root failed capability or private-directory validation.',
      { cause: error },
    );
  }
}


/**
 * Open a retained store directory descriptor. openTrustedAsync validates every
 * path component as root/service-owned and non-writable by untrusted users;
 * unlike archive roots, an existing state directory need not be mode 0700.
 */
export function openNativeReceiptStoreDirectory(
  addon: NativeReceiptDescriptorAddon,
  absoluteTrustedDirectory: string,
): NativeReceiptDirectoryCapability {
  if (!path.isAbsolute(absoluteTrustedDirectory)) {
    throw new NativeReceiptAddonLoadError('Store directory must be an absolute path.');
  }
  const directory = addon.openTrusted(path.normalize(absoluteTrustedDirectory));
  try {
    assertNativeReceiptDirectoryCapability(directory);
    return directory;
  } catch (error) {
    directory.close();
    throw new NativeReceiptAddonLoadError(
      'Native store directory failed descriptor capability validation.',
      { cause: error },
    );
  }
}
