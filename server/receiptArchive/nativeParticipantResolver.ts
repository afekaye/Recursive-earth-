import {
  validateGlobalIntent,
  type GlobalIntent,
} from '../globalTransactionProtocol.ts';
import {
  requireNativeDirectoryIdentityV5,
  requireNativeMountIdentityV4,
  type NativeMountIdentityV4,
  type NativeReceiptDescriptorAddon,
  type NativeReceiptDirectoryCapability,
} from './nativeCapability.ts';
import { NativeParticipantJournalStore } from './nativeParticipantJournalStore.ts';

export interface AllowlistedParticipantRoot {
  participant_id: string;
  trusted_root: string;
  policy_sha256: string;
}

export interface ReopenedParticipant {
  store: NativeParticipantJournalStore;
  directory: NativeReceiptDirectoryCapability;
  mountIdentity: NativeMountIdentityV4;
  policy_sha256: string;
}

export interface ReopenedGlobalParticipants {
  participants: Map<string, NativeParticipantJournalStore>;
  mountIdentityByParticipant: Map<string, NativeMountIdentityV4>;
  policyDigestByParticipant: Map<string, string>;
  close(): void;
}

/**
 * Reopen only configured trusted roots named by the durable intent. ABI v5 is
 * compared with the persisted participant record; ABI v4 is freshly captured
 * and scoped only to this process/mount epoch.
 */
export function reopenGlobalParticipants(
  rawIntent: GlobalIntent,
  allowlist: ReadonlyMap<string, AllowlistedParticipantRoot>,
  addon: NativeReceiptDescriptorAddon,
  coordinatorDirectory: NativeReceiptDirectoryCapability,
): ReopenedGlobalParticipants {
  const intent = validateGlobalIntent(rawIntent);
  const participants = new Map<string, NativeParticipantJournalStore>();
  const mountIdentityByParticipant = new Map<string, NativeMountIdentityV4>();
  const policyDigestByParticipant = new Map<string, string>();
  const opened: NativeReceiptDirectoryCapability[] = [];

  try {
    for (const expected of intent.participants) {
      const configured = allowlist.get(expected.participant_id);
      if (!configured || configured.participant_id !== expected.participant_id ||
          typeof configured.trusted_root !== 'string' || !configured.trusted_root.startsWith('/') ||
          configured.trusted_root.includes('\0') ||
          !/^[a-f0-9]{64}$/.test(configured.policy_sha256)) {
        throw new Error('global_transaction_participant_not_allowlisted');
      }
      const directory = addon.openTrusted(configured.trusted_root);
      opened.push(directory);
      directory.assertPrivate();
      // Force both identities to be captured from the newly opened descriptor.
      requireNativeDirectoryIdentityV5(directory);
      const mountIdentity = requireNativeMountIdentityV4(directory);
      const store = new NativeParticipantJournalStore(directory, coordinatorDirectory);
      const record = store.readParticipant(configured.policy_sha256);
      if (!record || record.participant_id !== configured.participant_id ||
          record.trusted_root !== configured.trusted_root ||
          record.record_sha256 !== expected.participant_record_sha256) {
        throw new Error('global_transaction_reopened_participant_record_mismatch');
      }
      participants.set(expected.participant_id, store);
      mountIdentityByParticipant.set(expected.participant_id, mountIdentity);
      policyDigestByParticipant.set(expected.participant_id, configured.policy_sha256);
    }
    return {
      participants,
      mountIdentityByParticipant,
      policyDigestByParticipant,
      close() {
        const failures: string[] = [];
        for (const directory of [...opened].reverse()) {
          try { directory.close(); } catch (error) {
            failures.push(error instanceof Error ? error.message : String(error));
          }
        }
        if (failures.length) throw new Error(`global_transaction_participant_close_uncertain:${failures.join('|')}`);
      },
    };
  } catch (error) {
    for (const directory of [...opened].reverse()) {
      try { directory.close(); } catch { /* preserve original recovery failure and all on-disk evidence */ }
    }
    throw error;
  }
}
