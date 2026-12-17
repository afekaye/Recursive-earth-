import fs from 'node:fs';
import { RecursiveEarthStore } from '../../server/store.ts';

const dataFile = process.env.RE_STATE_FILE;
const backupRoot = process.env.RE_BACKUP_ROOT;
const markerFile = process.env.RE_CRASH_MARKER_FILE;
const owner = JSON.parse(process.env.RE_OWNER_JSON || 'null');
const mutation = JSON.parse(process.env.RE_MUTATION_JSON || 'null');
if (!dataFile || !backupRoot || !markerFile || !owner || !mutation) {
  process.exit(80);
}

const store = new RecursiveEarthStore({ dataFile, backupRoot });
const originalFsyncSync = fs.fsyncSync;
let pausedAtPrimaryTempFile = false;

// Stop at the real atomic writer boundary after the temporary file has been
// flushed, but before close/rename can publish it as the primary state file.
fs.fsyncSync = ((fd: number) => {
  if (!pausedAtPrimaryTempFile && fs.fstatSync(fd).isFile()) {
    originalFsyncSync(fd);
    pausedAtPrimaryTempFile = true;
    fs.writeFileSync(markerFile, 'temporary-file-fsynced-before-rename');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    return;
  }
  return originalFsyncSync(fd);
}) as typeof fs.fsyncSync;

store.reconcileOfflineMutations([mutation], owner);
process.exit(81);
