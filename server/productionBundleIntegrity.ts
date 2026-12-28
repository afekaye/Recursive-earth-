import crypto from 'node:crypto';
import path from 'node:path';
import {
  loadNativeReceiptDescriptorAddon,
} from './receiptArchive/nativeAddonLoader.ts';
import type {
  NativeReceiptDirectoryCapability,
  NativeReceiptEntryMetadata,
} from './receiptArchive/nativeCapability.ts';

export const MAX_PRODUCTION_BUNDLE_MANIFEST_BYTES = 2 * 1024 * 1024;
export const MAX_PRODUCTION_BUNDLE_FILES = 20_000;
export const MAX_PRODUCTION_BUNDLE_FILE_BYTES = 128 * 1024 * 1024;
export const MAX_PRODUCTION_BUNDLE_TOTAL_BYTES = 512 * 1024 * 1024;
const MAX_REPORTED_MISMATCHES = 100;
const MANIFEST_NAME = '.re-build-integrity.json';
const MAX_NATIVE_READ_BYTES = 16 * 1024 * 1024;

export interface ProductionBundleIntegrityResult {
  manifestPresent: boolean;
  verified: boolean;
  checkedFiles: number;
  mismatchedFiles: string[];
  details: string;
}

function result(
  manifestPresent: boolean,
  verified: boolean,
  checkedFiles: number,
  mismatchedFiles: string[],
  details: string,
): ProductionBundleIntegrityResult {
  return { manifestPresent, verified, checkedFiles, mismatchedFiles, details };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validRelativeArtifactPath(value: string): string[] | null {
  if (!value || value.startsWith('/') || value.includes('\\') || value.includes('\0')) return null;
  const segments = value.split('/');
  if (segments.some(segment =>
    !segment || segment === '.' || segment === '..' || segment.includes(':') ||
    /[\u0000-\u001f\u007f]/u.test(segment)
  )) return null;
  return segments;
}

function findEntry(
  directory: NativeReceiptDirectoryCapability,
  name: string,
): NativeReceiptEntryMetadata | undefined {
  const entries = directory.listEntries();
  if (entries.length > MAX_PRODUCTION_BUNDLE_FILES) {
    throw new Error('bundle_directory_entry_limit_exceeded');
  }
  return entries.find(entry => entry.name === name);
}

function readPinnedFile(
  parent: NativeReceiptDirectoryCapability,
  entry: NativeReceiptEntryMetadata,
  maxBytes: number,
): Buffer {
  if (entry.type !== 'file' || typeof entry.size64 !== 'bigint' ||
      entry.size64 < 0n || entry.size64 > BigInt(maxBytes)) {
    throw new Error('bundle_artifact_not_regular_or_size_limit_exceeded');
  }
  const file = parent.openRead(entry.name);
  try {
    parent.assertEntryIdentity(entry.name, file);
    file.assertIdentity(entry);
    // The Node-API bridge intentionally caps each native read syscall at 16 MiB.
    // Read the already-bounded file in chunks so valid artifacts up to the
    // configured per-file limit are verified completely without exceeding that
    // native API contract or silently hashing a truncated prefix.
    const expectedBytes = Number(entry.size64);
    const bytes = Buffer.allocUnsafe(expectedBytes);
    let offset = 0;
    while (offset < expectedBytes) {
      const chunk = file.read(Math.min(expectedBytes - offset, MAX_NATIVE_READ_BYTES));
      if (chunk.length === 0 || chunk.length > expectedBytes - offset) {
        throw new Error('bundle_artifact_size_changed_during_read');
      }
      chunk.copy(bytes, offset);
      offset += chunk.length;
    }
    file.assertUnchanged();
    if (BigInt(offset) !== entry.size64) {
      throw new Error('bundle_artifact_size_changed_during_read');
    }
    return bytes;
  } finally {
    file.close();
  }
}

/**
 * Verify build artifacts only through retained native directory/file descriptors.
 * No pathname-based fallback is permitted: inability to obtain the native
 * capability is a verification failure, not permission to use fs.readFile.
 */
export function verifyProductionBundleIntegrityAt(
  projectRoot: string = process.cwd(),
): ProductionBundleIntegrityResult {
  if (!path.isAbsolute(projectRoot)) {
    return result(false, false, 0, ['project-root'], 'Project root must be an absolute path.');
  }

  let root: NativeReceiptDirectoryCapability | undefined;
  let dist: NativeReceiptDirectoryCapability | undefined;
  const openedDirectories: NativeReceiptDirectoryCapability[] = [];
  try {
    const addon = loadNativeReceiptDescriptorAddon();
    root = addon.openTrusted(path.normalize(projectRoot));
    const distEntry = findEntry(root, 'dist');
    if (!distEntry) {
      return result(false, false, 0, [], 'Production build output directory not found.');
    }
    if (distEntry.type !== 'directory') {
      return result(false, false, 0, ['dist'], 'Production build output is not a regular directory.');
    }

    dist = root.openChild('dist');
    root.assertChildIdentity('dist', dist);
    const manifestEntry = findEntry(dist, MANIFEST_NAME);
    if (!manifestEntry) {
      return result(false, false, 0, [], 'Production build integrity manifest not found (run npm run build to generate).');
    }

    let manifestBytes: Buffer;
    try {
      manifestBytes = readPinnedFile(dist, manifestEntry, MAX_PRODUCTION_BUNDLE_MANIFEST_BYTES);
    } catch {
      return result(true, false, 0, ['manifest-invalid'], 'Production build integrity manifest is not a bounded regular file.');
    }

    let manifest: unknown;
    try {
      manifest = JSON.parse(manifestBytes.toString('utf8'));
    } catch {
      return result(true, false, 0, ['manifest-corrupt'], 'Production build integrity manifest could not be parsed.');
    }
    if (!isRecord(manifest) || !isRecord(manifest.files)) {
      return result(true, false, 0, ['manifest-invalid'], 'Production build integrity manifest has an invalid shape.');
    }

    const entries = Object.entries(manifest.files);
    if (entries.length === 0 || entries.length > MAX_PRODUCTION_BUNDLE_FILES) {
      return result(true, false, 0, ['manifest-file-count'], 'Production build integrity manifest has an invalid or excessive file count.');
    }

    const mismatchedFiles: string[] = [];
    let checked = 0;
    let aggregateBytes = 0n;

    for (const [relativePath, expectedDigest] of entries) {
      const segments = validRelativeArtifactPath(relativePath);
      if (!segments || typeof expectedDigest !== 'string' || !/^[a-f0-9]{64}$/.test(expectedDigest)) {
        mismatchedFiles.push(segments ? relativePath : 'manifest-path-invalid');
        if (mismatchedFiles.length >= MAX_REPORTED_MISMATCHES) break;
        continue;
      }

      let parent = dist;
      let failed = false;
      for (const segment of segments.slice(0, -1)) {
        const childEntry = findEntry(parent, segment);
        if (!childEntry || childEntry.type !== 'directory') {
          failed = true;
          break;
        }
        try {
          const child = parent.openChild(segment);
          parent.assertChildIdentity(segment, child);
          openedDirectories.push(child);
          parent = child;
        } catch {
          failed = true;
          break;
        }
      }
      if (failed) {
        mismatchedFiles.push(relativePath);
        if (mismatchedFiles.length >= MAX_REPORTED_MISMATCHES) break;
        continue;
      }

      const fileEntry = findEntry(parent, segments[segments.length - 1]);
      if (!fileEntry || fileEntry.type !== 'file' ||
          typeof fileEntry.size64 !== 'bigint' || fileEntry.size64 < 0n ||
          fileEntry.size64 > BigInt(MAX_PRODUCTION_BUNDLE_FILE_BYTES) ||
          aggregateBytes + fileEntry.size64 > BigInt(MAX_PRODUCTION_BUNDLE_TOTAL_BYTES)) {
        mismatchedFiles.push(relativePath);
        if (mismatchedFiles.length >= MAX_REPORTED_MISMATCHES) break;
        continue;
      }

      try {
        aggregateBytes += fileEntry.size64;
        const bytes = readPinnedFile(parent, fileEntry, MAX_PRODUCTION_BUNDLE_FILE_BYTES);
        const actualDigest = crypto.createHash('sha256').update(bytes).digest('hex');
        checked++;
        if (actualDigest !== expectedDigest) mismatchedFiles.push(relativePath);
      } catch {
        mismatchedFiles.push(relativePath);
      }
      if (mismatchedFiles.length >= MAX_REPORTED_MISMATCHES) break;
    }

    const verified = mismatchedFiles.length === 0 && checked === entries.length;
    return result(
      true,
      verified,
      checked,
      mismatchedFiles,
      verified
        ? `Verified ${checked} bounded production bundle artifacts through native descriptors.`
        : `Detected invalid, missing, oversized, changed, or mismatched bundle artifacts: ${mismatchedFiles.join(', ')}`,
    );
  } catch {
    return result(
      false,
      false,
      0,
      ['native-descriptor-verification-unavailable'],
      'Native descriptor verification is unavailable; refusing pathname-based fallback.',
    );
  } finally {
    for (const directory of openedDirectories.reverse()) {
      try { directory.close(); } catch { /* preserve the verification result */ }
    }
    try { dist?.close(); } catch { /* preserve the verification result */ }
    try { root?.close(); } catch { /* preserve the verification result */ }
  }
}
