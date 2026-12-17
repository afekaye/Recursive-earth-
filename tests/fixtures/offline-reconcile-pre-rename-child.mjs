import fs from 'node:fs';
import { RecursiveEarthStore } from '../../server/store.ts';

const dataFile = process.env.RE_STATE_FILE;
const backupRoot = process.env.RE_BACKUP_ROOT;
const markerFile = process.env.RE_CRASH_MARKER_FILE;
const readyFile = process.env.RE_READY_MARKER_FILE;
const continueFile = process.env.RE_CONTINUE_FILE;
const owner = JSON.parse(process.env.RE_OWNER_JSON || 'null');
const mutation = JSON.parse(process.env.RE_MUTATION_JSON || 'null');
if (!dataFile || !backupRoot || !markerFile || !readyFile || !continueFile || !owner || !mutation) {
  process.exit(80);
}

const store = new RecursiveEarthStore({ dataFile, backupRoot });
// Let startup migrations finish before the parent captures the pre-operation baseline.
fs.writeFileSync(readyFile, 'store-ready');
while (!fs.existsSync(continueFile)) {
  await new Promise((resolve) => setTimeout(resolve, 10));
}
const originalFsyncSync = fs.fsyncSync;
let pausedAtPrimaryTempFile = false;

// Stop at the real atomic writer boundary after the temporary file has been
// flushed, but before close/rename can publish it as the primary state file.
fs.fsyncSync = ((fd) => {
  if (!pausedAtPrimaryTempFile && fs.fstatSync(fd).isFile()) {
    originalFsyncSync(fd);
    pausedAtPrimaryTempFile = true;
    fs.writeFileSync(markerFile, 'temporary-file-fsynced-before-rename');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    return;
  }
  return originalFsyncSync(fd);
});

store.reconcileOfflineMutations([mutation], owner);
process.exit(81);
