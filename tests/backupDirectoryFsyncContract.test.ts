import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicWriteFile } from '../server/backupManager';

test('atomicWriteFile keeps the renamed file when directory fsync is unsupported or fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-directory-fsync-'));
  const target = join(root, 'state.json');
  const originalFsync = fs.fsyncSync;
  let directoryFsyncAttempted = false;

  try {
    fs.fsyncSync = ((fd: number) => {
      if (fs.fstatSync(fd).isDirectory()) {
        directoryFsyncAttempted = true;
        throw new Error('injected directory fsync failure');
      }
      return originalFsync(fd);
    }) as typeof fs.fsyncSync;

    assert.doesNotThrow(() => atomicWriteFile(target, '{"committed":true}'));
    fs.fsyncSync = originalFsync;

    assert.equal(directoryFsyncAttempted, true, 'test must exercise the directory fsync failure path');
    assert.equal(readFileSync(target, 'utf8'), '{"committed":true}');
  } finally {
    fs.fsyncSync = originalFsync;
    rmSync(root, { recursive: true, force: true });
  }
});
