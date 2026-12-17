import { loadNativeReceiptDescriptorAddon } from '../../server/receiptArchive/nativeAddonLoader.ts';
import {
  NativeStoreTransactionCoordinator,
  type NativeStoreTransactionPhase,
} from '../../server/nativeStoreTransactionCoordinator.ts';

const root = process.env.RE_STORE_TRANSACTION_CRASH_ROOT;
const crashPhase = process.env.RE_STORE_TRANSACTION_CRASH_PHASE as NativeStoreTransactionPhase | undefined;
const crashIndexValue = process.env.RE_STORE_TRANSACTION_CRASH_INDEX;
const crashIndex = crashIndexValue === undefined ? undefined : Number(crashIndexValue);
if (!root || !crashPhase || (crashIndex !== undefined && (!Number.isSafeInteger(crashIndex) || crashIndex < 0))) {
  throw new Error('Crash fixture requires an explicit root, phase and optional non-negative index.');
}

const directory = loadNativeReceiptDescriptorAddon().openTrusted(root);
const coordinator = new NativeStoreTransactionCoordinator(directory, (phase, index) => {
  if (phase === crashPhase && (crashIndex === undefined || index === crashIndex)) {
    // Deliberately bypass finally blocks to model abrupt process termination.
    process.exit(86);
  }
});
coordinator.commit([
  { name: 'recursive-earth-state.json', bytes: Buffer.from('{"generation":2,"verified":true}') },
  { name: 'recursive-earth-state.json.last-good', bytes: Buffer.from('{"generation":2,"verified":true}') },
]);
directory.close();
process.exit(0);
