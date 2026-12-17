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
 * The caller supplies read-back so the same retained directory is used for
 * reopening and verifying the published target.
 */
export function publishNativeStoreSnapshot(
  directory: NativeReceiptDirectoryCapability,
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

    // assertUnchanged compares against the descriptor's opening stat and is
    // intentionally invalid after these writes. Publication instead binds the
    // rename to this still-open descriptor and verifies the destination inode.
    // Keep the descriptor open: native publication checks that the source
    // directory entry still identifies this exact inode before and after rename.
    directory.publishFileBetween(stageName, file, directory, name, false);
    directory.sync();
    directory.assertEntryIdentity(name, file);
    file.close();
    file = null;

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
