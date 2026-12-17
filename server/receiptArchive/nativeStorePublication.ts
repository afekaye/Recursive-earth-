import crypto from 'node:crypto';
import type {
  NativeReceiptDirectoryCapability,
  NativeReceiptFileCapability,
} from './nativeCapability.ts';

export class NativeStorePublicationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NativeStorePublicationError';
  }
}

/**
 * Publishes one bounded store snapshot through a pinned native file descriptor.
 * Source and destination use separate retained directory descriptors; read-back
 * is supplied by the store so verification uses its trusted read capability.
 */
export function publishNativeStoreSnapshot(
  directory: NativeReceiptDirectoryCapability,
  publicationDirectory: NativeReceiptDirectoryCapability,
  name: string,
  bytes: Buffer,
  readBack: (publishedName: string) => { existed: boolean; bytes?: Buffer },
): void {
  if (bytes.length > 128 * 1024 * 1024) {
    throw new NativeStorePublicationError('Native store write exceeds the 128 MiB safety limit.');
  }

  const stageName = `.${name}.${crypto.randomUUID()}.stage`;
  const expectedSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  let file: NativeReceiptFileCapability | null = null;

  try {
    file = directory.createExclusive(stageName, 0o600);
    let offset = 0;
    while (offset < bytes.length) {
      const written = file.write(bytes.subarray(offset));
      if (!Number.isInteger(written) || written <= 0 || written > bytes.length - offset) {
        throw new NativeStorePublicationError('Native store write returned an invalid byte count.');
      }
      offset += written;
    }

    file.sync();
    file.close();
    file = null;

    // Reopen the completed stage read-only so its opening-stat snapshot reflects
    // the finished bytes. The native publication API then binds the rename to
    // this pinned descriptor and checks the source entry before and after rename.
    const pinnedFile = directory.openRead(stageName);
    try {
      pinnedFile.assertUnchanged();
      directory.publishFileBetween(stageName, pinnedFile, publicationDirectory, name, false);
      directory.sync();
      publicationDirectory.sync();
      publicationDirectory.assertEntryIdentity(name, pinnedFile);
    } finally {
      pinnedFile.close();
    }

    const published = readBack(name);
    if (!published.existed || !published.bytes ||
        published.bytes.length !== bytes.length ||
        crypto.createHash('sha256').update(published.bytes).digest('hex') !== expectedSha256) {
      throw new NativeStorePublicationError('Native store publication read-back digest verification failed.');
    }
  } finally {
    if (file) {
      // Publication outcome may be uncertain. Never unlink a mutable stage name
      // here; preserve evidence for identity-bound reconciliation.
      try { file.close(); } catch { /* preserve the primary publication error */ }
    }
  }
}
