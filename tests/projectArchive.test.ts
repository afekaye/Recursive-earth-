import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import test from 'node:test';
import { buildRecursiveEarthProjectZip } from '../server/projectArchive';

test('project archive reads inventoried regular files through verified descriptors', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-earth-archive-'));
  try {
    fs.mkdirSync(path.join(root, 'src'));
    const expected = Buffer.from('Recursive Earth archive descriptor-read regression fixture');
    fs.writeFileSync(path.join(root, 'src', 'fixture.txt'), expected);
    const result = buildRecursiveEarthProjectZip(root);
    assert.equal(result.fileCount, 1);
    assert.equal(result.rawBytes, expected.length);
    assert.deepEqual(result.entries, ['src/fixture.txt']);

    const zip = result.buffer;
    assert.equal(zip.readUInt32LE(0), 0x04034b50);
    const method = zip.readUInt16LE(8);
    const compressedSize = zip.readUInt32LE(18);
    const filenameLength = zip.readUInt16LE(26);
    const extraLength = zip.readUInt16LE(28);
    const payloadStart = 30 + filenameLength + extraLength;
    const payload = zip.subarray(payloadStart, payloadStart + compressedSize);
    const restored = method === 8 ? zlib.inflateRawSync(payload) : payload;
    assert.deepEqual(restored, expected);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
