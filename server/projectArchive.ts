import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { loadNativeReceiptDescriptorAddon } from './receiptArchive/nativeAddonLoader.ts';
import type { NativeReceiptDirectoryCapability, NativeReceiptEntryMetadata } from './receiptArchive/nativeCapability.ts';

export interface ProjectArchiveResult {
  filename: string;
  buffer: Buffer;
  fileCount: number;
  rawBytes: number;
  zipBytes: number;
  sha256: string;
  entries: string[];
}

const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.git',
  'backups',
  '.tmp',
  'tmp',
]);

const EXCLUDED_EXACT_FILES = new Set(['.DS_Store', 'Thumbs.db', 'debug.keystore']);

const MAX_ARCHIVE_FILES = 10_000;
const MAX_ARCHIVE_RAW_BYTES = 128 * 1024 * 1024; // 128 MB safety ceiling
const MAX_ARCHIVE_DEPTH = 64;
const MAX_ARCHIVE_COMPONENT_NAME_BYTES = 255;
const MAX_ARCHIVE_ENTRY_NAME_BYTES = 4_096;
const ZIP_UINT16_MAX = 0xffff;
const ZIP_UINT32_MAX = 0xffff_ffff;

function assertZipField(value: number, field: string, maximum: number): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw new Error(`Project archive exceeds classic ZIP ${field} field limits.`);
  }
}

export function validateProjectArchiveEntryName(relativePath: string, componentName: string): void {
  const componentBytes = Buffer.byteLength(componentName, 'utf8');
  const entryBytes = Buffer.byteLength(relativePath, 'utf8');
  if (componentBytes === 0 || componentBytes > MAX_ARCHIVE_COMPONENT_NAME_BYTES ||
      entryBytes === 0 || entryBytes > MAX_ARCHIVE_ENTRY_NAME_BYTES) {
    throw new Error('Project archive entry name exceeds the UTF-8 name safety limit.');
  }
}

export function assertProjectArchiveDepth(depth: number): void {
  if (!Number.isSafeInteger(depth) || depth < 0 || depth > MAX_ARCHIVE_DEPTH) {
    throw new Error('Project archive exceeds maximum directory depth safety limit.');
  }
}

export interface ProjectArchiveFileIdentity {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

/**
 * Read only the inode identified during collection. O_NOFOLLOW is required:
 * platforms without it fail closed rather than silently following a swapped
 * final-component symlink. The descriptor is checked before and after the
 * bounded read; pathname reads are deliberately avoided.
 */
export function readRegularFileNoFollow(
  filePath: string,
  expected: ProjectArchiveFileIdentity,
): Buffer {
  const noFollow = fs.constants.O_NOFOLLOW;
  if (typeof noFollow !== 'number') {
    throw new Error('Descriptor-pinned project archive reads are unsupported on this platform.');
  }

  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | noFollow);
  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile() ||
        before.dev !== expected.dev || before.ino !== expected.ino ||
        before.size !== expected.size || before.mtimeMs !== expected.mtimeMs ||
        before.ctimeMs !== expected.ctimeMs ||
        before.size < 0 || before.size > MAX_ARCHIVE_RAW_BYTES) {
      throw new Error('Project archive file identity changed or is not a bounded regular file.');
    }

    const chunks: Buffer[] = [];
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let totalBytes = 0;
    for (;;) {
      const bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
      if (totalBytes > MAX_ARCHIVE_RAW_BYTES || totalBytes > expected.size) {
        throw new Error('Project archive file grew beyond its collected size or safety limit.');
      }
      chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
    }

    const contents = Buffer.concat(chunks, totalBytes);
    const after = fs.fstatSync(fd);
    if (!after.isFile() ||
        before.dev !== after.dev || before.ino !== after.ino ||
        before.size !== after.size || before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs || contents.length !== after.size ||
        after.dev !== expected.dev || after.ino !== expected.ino) {
      throw new Error('Project archive file changed while its descriptor was being read.');
    }
    return contents;
  } finally {
    fs.closeSync(fd);
  }
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(mtime: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, mtime.getFullYear()));
  const month = mtime.getMonth() + 1;
  const day = mtime.getDate();
  const hours = mtime.getHours();
  const minutes = mtime.getMinutes();
  const seconds = Math.floor(mtime.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function shouldExcludeFile(name: string, relativePath = ''): boolean {
  const lower = name.toLowerCase();
  const lowerRel = relativePath.toLowerCase();
  if (EXCLUDED_EXACT_FILES.has(name) || EXCLUDED_EXACT_FILES.has(lower)) return true;
  if (lower.startsWith('.env') && lower !== '.env.example') return true;
  if (lower.includes('.recursive-earth-state')) return true;
  if (lowerRel.startsWith('public/assets/aistudio/') || lowerRel.includes('/assets/aistudio/')) {
    return true;
  }
  if (
    lower.endsWith('.rebackup') ||
    lower.endsWith('.rebackup.json') ||
    lower.endsWith('.zip') ||
    lower.endsWith('.log') ||
    lower.endsWith('.map') ||
    lower.endsWith('.keystore') ||
    lower.endsWith('.jks') ||
    lower.endsWith('.p12') ||
    lower.endsWith('.pfx') ||
    lower.endsWith('.pem') ||
    lower.endsWith('.key') ||
    lower.endsWith('.der') ||
    lower.endsWith('.mobileprovision')
  ) {
    return true;
  }
  return false;
}

interface CollectedProjectArchiveFile {
  relativePath: string;
  mtime: Date;
  size: number;
  raw: Buffer;
}

function readPinnedArchiveFile(
  parent: NativeReceiptDirectoryCapability,
  entry: NativeReceiptEntryMetadata,
): Buffer {
  if (entry.type !== 'file' || entry.size < 0 || entry.size > MAX_ARCHIVE_RAW_BYTES) {
    throw new Error('Project archive entry is not a bounded regular file.');
  }
  const file = parent.openReadArchive(entry.name, entry);
  try {
    // openReadArchive atomically verifies the complete seconds/nanoseconds
    // snapshot before returning this descriptor. The final directory snapshot
    // validates that the entry name still maps to this inode after traversal.
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const chunk = file.read(64 * 1024);
      if (chunk.length === 0) break;
      total += chunk.length;
      if (total > entry.size || total > MAX_ARCHIVE_RAW_BYTES) {
        throw new Error('Project archive file grew beyond its collected size or safety limit.');
      }
      chunks.push(chunk);
    }
    file.assertUnchanged();
    parent.assertArchiveEntryIdentity(entry.name, file);
    if (total !== entry.size) {
      throw new Error('Project archive file size changed during descriptor-pinned read.');
    }
    return Buffer.concat(chunks, total);
  } finally {
    file.close();
  }
}

function collectProjectFiles(
  currentDir: NativeReceiptDirectoryCapability,
  prefix: string,
  out: CollectedProjectArchiveFile[],
  state: { totalRawBytes: number },
  depth = 0,
): void {
  assertProjectArchiveDepth(depth);
  const entries = currentDir.listEntries().sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    // Names are single directory components returned by getdents; all subsequent
    // opens remain relative to retained directory descriptors.
    const hasControlCharacter = Array.from(entry.name).some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    });
    if (!entry.name || entry.name === '.' || entry.name === '..' || entry.name.includes('/') ||
        entry.name.includes('\\') || entry.name.includes(':') || hasControlCharacter) {
      throw new Error('Native archive enumerator returned an invalid directory entry name.');
    }
    if (entry.type === 'symlink' || entry.type === 'other') continue;
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    validateProjectArchiveEntryName(relativePath, entry.name);
    if (entry.type === 'directory') {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      const child = currentDir.openChildArchive(entry.name, entry);
      try {
        // openChildArchive already checked the complete native timestamp
        // identity (seconds plus nanoseconds) at the pathname-to-descriptor
        // transition. The parent's final snapshot below checks it again after
        // recursion without converting timestamps through millisecond doubles.
        collectProjectFiles(child, relativePath, out, state, depth + 1);
        currentDir.assertChildArchiveIdentity(entry.name, child);
      } finally {
        child.close();
      }
      continue;
    }
    if (entry.type !== 'file' || shouldExcludeFile(entry.name, relativePath)) continue;
    if (out.length >= MAX_ARCHIVE_FILES) {
      throw new Error('Project archive exceeds maximum file count safety limit.');
    }
    if (entry.size < 0 || state.totalRawBytes + entry.size > MAX_ARCHIVE_RAW_BYTES) {
      throw new Error('Project archive exceeds maximum total uncompressed size safety limit.');
    }
    const raw = readPinnedArchiveFile(currentDir, entry);
    state.totalRawBytes += raw.length;
    out.push({ relativePath, mtime: new Date(entry.mtimeMs), size: raw.length, raw });
  }
  // Re-enumerate through the same retained directory descriptor. Any addition,
  // removal, rename, replacement, chmod, or metadata/content change during the
  // recursive walk invalidates the whole archive rather than producing a partial view.
  const finalEntries = currentDir.listEntries().sort((a, b) => a.name.localeCompare(b.name));
  const unchanged = entries.length === finalEntries.length && entries.every((entry, index) => {
    const after = finalEntries[index];
    return entry.name === after.name && entry.type === after.type &&
      entry.dev === after.dev && entry.ino === after.ino && entry.size === after.size &&
      entry.mode === after.mode && entry.mtimeSec === after.mtimeSec &&
      entry.mtimeNsec === after.mtimeNsec && entry.ctimeSec === after.ctimeSec &&
      entry.ctimeNsec === after.ctimeNsec;
  });
  if (!unchanged) throw new Error('Project archive directory changed during descriptor-pinned traversal.');
}

export function buildRecursiveEarthProjectZip(rootDir: string = process.cwd()): ProjectArchiveResult {
  const projectRoot = path.resolve(rootDir);
  const addon = loadNativeReceiptDescriptorAddon();
  const root = addon.openTrusted(projectRoot);
  const collected: CollectedProjectArchiveFile[] = [];
  const walkState = { totalRawBytes: 0 };
  try {
    collectProjectFiles(root, '', collected, walkState);
  } finally {
    root.close();
  }
  collected.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const item of collected) {
    const raw = item.raw;
    const nameBuf = Buffer.from(item.relativePath, 'utf8');
    assertZipField(nameBuf.length, 'filename length', ZIP_UINT16_MAX);
    assertZipField(raw.length, 'uncompressed size', ZIP_UINT32_MAX);
    const checksum = crc32(raw);
    const { dosTime, dosDate } = toDosDateTime(item.mtime);

    const deflated = raw.length > 0 ? zlib.deflateRawSync(raw, { level: 6 }) : raw;
    const useDeflate = raw.length > 0 && deflated.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : raw;
    assertZipField(payload.length, 'compressed size', ZIP_UINT32_MAX);
    assertZipField(offset, 'local-header offset', ZIP_UINT32_MAX);
    assertZipField(collected.length, 'entry count', ZIP_UINT16_MAX);

    // Local File Header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // General purpose bit flag (UTF-8 filename)
    localHeader.writeUInt16LE(method, 8); // Compression method
    localHeader.writeUInt16LE(dosTime, 10); // Last mod file time
    localHeader.writeUInt16LE(dosDate, 12); // Last mod file date
    localHeader.writeUInt32LE(checksum, 14); // CRC-32
    localHeader.writeUInt32LE(payload.length, 18); // Compressed size
    localHeader.writeUInt32LE(raw.length, 22); // Uncompressed size
    localHeader.writeUInt16LE(nameBuf.length, 26); // File name length
    localHeader.writeUInt16LE(0, 28); // Extra field length

    localChunks.push(localHeader, nameBuf, payload);

    // Central Directory Header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
    centralHeader.writeUInt16LE(0x031e, 4); // Version made by (UNIX / 3.0)
    centralHeader.writeUInt16LE(20, 6); // Version needed to extract (2.0)
    centralHeader.writeUInt16LE(0x0800, 8); // General purpose bit flag (UTF-8 filename)
    centralHeader.writeUInt16LE(method, 10); // Compression method
    centralHeader.writeUInt16LE(dosTime, 12); // Last mod file time
    centralHeader.writeUInt16LE(dosDate, 14); // Last mod file date
    centralHeader.writeUInt32LE(checksum, 16); // CRC-32
    centralHeader.writeUInt32LE(payload.length, 20); // Compressed size
    centralHeader.writeUInt32LE(raw.length, 24); // Uncompressed size
    centralHeader.writeUInt16LE(nameBuf.length, 28); // File name length
    centralHeader.writeUInt16LE(0, 30); // Extra field length
    centralHeader.writeUInt16LE(0, 32); // File comment length
    centralHeader.writeUInt16LE(0, 34); // Disk number start
    centralHeader.writeUInt16LE(0, 36); // Internal file attributes
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // External file attributes
    centralHeader.writeUInt32LE(offset, 42); // Relative offset of local header

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuffer = Buffer.concat(centralChunks);
  assertZipField(centralDirBuffer.length, 'central-directory size', ZIP_UINT32_MAX);
  assertZipField(offset, 'central-directory offset', ZIP_UINT32_MAX);
  assertZipField(collected.length, 'entry count', ZIP_UINT16_MAX);

  // End of Central Directory Record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(0, 4); // Number of this disk
  eocd.writeUInt16LE(0, 6); // Disk where central directory starts
  eocd.writeUInt16LE(collected.length, 8); // Entries on this disk
  eocd.writeUInt16LE(collected.length, 10); // Total entries
  eocd.writeUInt32LE(centralDirBuffer.length, 12); // Size of central directory
  eocd.writeUInt32LE(offset, 16); // Offset of start of central directory
  eocd.writeUInt16LE(0, 20); // Comment length

  const zipEndOffset = offset + centralDirBuffer.length + eocd.length;
  assertZipField(zipEndOffset, 'archive size', ZIP_UINT32_MAX);
  const buffer = Buffer.concat([...localChunks, centralDirBuffer, eocd]);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  return {
    filename: `recursive-earth-project-${stamp}.zip`,
    buffer,
    fileCount: collected.length,
    rawBytes: walkState.totalRawBytes,
    zipBytes: buffer.length,
    sha256,
    entries: collected.map((c) => c.relativePath),
  };
}
