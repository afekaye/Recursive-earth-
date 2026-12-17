import { loadNativeReceiptDescriptorAddon } from '../../server/receiptArchive/nativeAddonLoader.ts';
import {
  NativeStoreTransactionCoordinator,
  type NativeStoreTransactionPhase,
} from '../../server/nativeStoreTransactionCoordinator.ts';

const rootPath = process.env.RE_CROSS_DIRECTORY_TRANSACTION_ROOT;
const crashPhase = process.env.RE_CROSS_DIRECTORY_TRANSACTION_CRASH_PHASE as NativeStoreTransactionPhase | undefined;
if (!rootPath || !crashPhase) throw new Error('Cross-directory crash fixture requires an explicit root and phase.');

const addon = loadNativeReceiptDescriptorAddon();
const root = addon.openTrusted(rootPath);
const audit = root.openChild('audit');
const displaced = root.openChild('displaced');
const coordinator = new NativeStoreTransactionCoordinator(root, (phase, index) => {
  if (phase === crashPhase && (phase !== 'after_target_published' || index === 0)) {
    // Abrupt exit deliberately bypasses descriptor cleanup and exercises kernel lock release.
    process.exit(86);
  }
}, { audit, displaced });
coordinator.commit([
  { directory: 'audit', name: 'audit_chunk_recovered.json', bytes: Buffer.from('{"entries":[{"id":"audit-1"}]}') },
  { directory: 'displaced', name: 'dcp_recovered.manifest.json', bytes: Buffer.from('{"id":"dcp_recovered"}') },
  { directory: 'audit', name: 'audit-index.json', bytes: Buffer.from('{"chunks":["audit_chunk_recovered.json"]}') },
  { directory: 'store', name: 'recursive-earth-state.json', bytes: Buffer.from('{"generation":2,"verified":true}') },
]);
audit.close();
displaced.close();
root.close();
process.exit(0);
