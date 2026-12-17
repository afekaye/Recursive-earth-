import { RecursiveEarthStore } from '../../server/store.ts';

const dataFile = process.env.RE_STATE_FILE;
const backupRoot = process.env.RE_BACKUP_ROOT;
const owner = JSON.parse(process.env.RE_OWNER_JSON || 'null');
const mutation = JSON.parse(process.env.RE_MUTATION_JSON || 'null');
if (!dataFile || !backupRoot || !owner || !mutation) {
  process.exit(80);
}

const store = new RecursiveEarthStore({ dataFile, backupRoot });
const result = store.reconcileOfflineMutations([mutation], owner);
if (result.results[0]?.status !== 'applied') {
  process.exit(81);
}

// Signal only that the synchronous store call returned after its real primary
// file commit. The parent then SIGKILLs this process before it can deliver any
// reconciliation result to the simulated client.
if (!process.send) process.exit(82);
process.send({ type: 'primary-commit-returned' });
await new Promise(() => {});
