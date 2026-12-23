import fs from 'node:fs';
import { RecursiveEarthStore } from '../../server/store.ts';
import { createNativeStoreTestDependencies } from '../helpers/nativeStoreTestDependencies.ts';

const mode = process.env.RE_STORE_RECOVERY_MODE;
const root = process.env.RE_STORE_RECOVERY_ROOT;
if (!mode || !root) throw new Error('Fresh-process store fixture requires mode and root.');

const dataFile = `${root}/recursive-earth-state.json`;
let armCrash = false;
const store = new RecursiveEarthStore({
  dataFile,
  backupRoot: root,
  nativePersistenceFactory: (paths) => createNativeStoreTestDependencies(
    paths,
    (phase, index) => {
      if (!armCrash) return;
      if (mode === 'crash' && phase === 'after_target_published' && index === 0) process.exit(86);
      if (mode === 'crash-unlink' && phase === 'after_journal_unlinked_before_sync') process.exit(87);
    },
  ),
});

if (mode === 'crash' || mode === 'crash-unlink') {
  armCrash = true;
  store.authenticateUser('missing-recovery-fixture@example.invalid', 'not-a-password');
  store.close();
  process.exit(0);
}

const primary = fs.readFileSync(dataFile);
const lastGood = fs.readFileSync(`${dataFile}.last-good`);
if (!primary.equals(lastGood)) throw new Error('Fresh RecursiveEarthStore recovery left mismatched primary and .last-good files.');
JSON.parse(primary.toString('utf8'));
store.close();
process.stdout.write('fresh-store-recovery-ok');
