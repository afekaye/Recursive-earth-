'use strict';
const { NativeReceiptArchive, publishBytes } = require('../helpers/nativeReceiptArchive.cjs');
(async () => {
  const rootPath = process.argv[2];
  if (!rootPath) throw new Error('archive root path required');
  const native = require(process.env.NATIVE_DIRFD_ADDON);
  const archive = await NativeReceiptArchive.open(native, rootPath);
  try {
    await publishBytes(archive.root, 'manifest.json',
      Buffer.from(JSON.stringify({ version: 2, generation: 0, segments: [] })), true);
  } finally { await archive.root.closeAsync(); }
})().catch(error => { console.error(error); process.exit(1); });
