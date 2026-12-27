import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import test from 'node:test';
import { RecursiveEarthStore, type NativeStorePersistenceFactory } from '../server/store.ts';
import { NativeStoreTransactionCoordinator } from '../server/nativeStoreTransactionCoordinator.ts';
import { loadNativeReceiptDescriptorAddon, openNativeReceiptStoreDirectory } from '../server/receiptArchive/nativeAddonLoader.ts';
import type { OwnerProofSigner } from '../server/receiptArchive/ownerProofLifecycle.ts';
import type { OwnerSessionAuthorization } from '../server/receiptArchive/ownerSessionAdapter.ts';

const keyPair = generateKeyPairSync('ed25519');
const signer: OwnerProofSigner = {
  keyId: 'owner-store-integration-v1',
  sign: payload => sign(null, payload, keyPair.privateKey),
  verify: (payload, signature, keyId) => keyId === 'owner-store-integration-v1' && verify(null, payload, keyPair.publicKey, signature),
};

function authorization(): OwnerSessionAuthorization {
  return {
    ok: true,
    principalId: 'owner-test-principal',
    provider: 'local_hmac_session',
    sessionBindingSha256: 'a'.repeat(64),
    operation: 'owner_protected_local_effect',
    archiveId: 'target:owner-proof-protected-effect.json',
    generation: 1,
    manifestSha256: 'b'.repeat(64),
    targetIdentity: 'owner-proof-protected-effect.json',
    expectedPredecessorSha256: null,
    issuedAtMs: Date.now(),
    expiresAtMs: Date.now() + 60_000,
    nonce: 'store-integration-nonce-1',
    authorizationId: 'store-integration-auth-1',
  };
}

function persistenceFactory(): NativeStorePersistenceFactory {
  const addon = loadNativeReceiptDescriptorAddon();
  return paths => {
    for (const directory of [paths.storeDirectoryPath, paths.backupDirectoryPath, paths.quarantineDirectoryPath]) {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      fs.chmodSync(directory, 0o700);
    }
    return {
      storeDirectory: openNativeReceiptStoreDirectory(addon, paths.storeDirectoryPath),
      backupDirectory: openNativeReceiptStoreDirectory(addon, paths.backupDirectoryPath),
      quarantineDirectory: openNativeReceiptStoreDirectory(addon, paths.quarantineDirectoryPath),
    };
  };
}

test('RecursiveEarthStore injects its exact primary coordinator and retained descriptor into Owner proof ledger', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-store-integration-'));
  const dataFile = path.join(root, 'recursive-earth-state.json');
  const backupRoot = path.join(root, 'backups');
  let store: RecursiveEarthStore | undefined;
  let reopenedStore: RecursiveEarthStore | undefined;
  try {
    store = new RecursiveEarthStore({ dataFile, backupRoot, nativePersistenceFactory: persistenceFactory() });
    const ledger = store.getNativeOwnerProofLedger(signer);
    const internals = store as unknown as {
      nativeStoreDirectory: unknown;
      nativeStoreTransactions: NativeStoreTransactionCoordinator;
    };
    const ledgerInternals = ledger as unknown as {
      directory: unknown;
      transactionCoordinator: NativeStoreTransactionCoordinator;
    };
    assert.strictEqual(ledgerInternals.directory, internals.nativeStoreDirectory,
      'proof ledger must use the exact retained primary store directory capability');
    assert.strictEqual(ledgerInternals.transactionCoordinator, internals.nativeStoreTransactions,
      'proof ledger must use the exact store-owned primary transaction coordinator');

    const auth = authorization();
    const proof = await ledger.reserveAndIssue(auth, 1);
    assert.equal(await ledger.consume(proof, auth), 'consumed');
    const targetBytes = Buffer.from(JSON.stringify({ generation: 2, protected: true }));
    assert.equal(ledger.commitLocalEffectWithReceipt(auth.authorizationId, {
      effectId: 'store-local-effect-1',
      targetName: 'owner-proof-protected-effect.json',
      expectedCurrentSha256: null,
      bytes: targetBytes,
    }), 'recorded');
    assert.equal((await ledger.status(auth.authorizationId)).state, 'completed');
    assert.deepEqual(fs.readFileSync(path.join(root, 'owner-proof-protected-effect.json')), targetBytes);

    store.close();
    store = undefined;
    reopenedStore = new RecursiveEarthStore({ dataFile, backupRoot, nativePersistenceFactory: persistenceFactory() });
    const recoveredLedger = reopenedStore.getNativeOwnerProofLedger(signer);
    assert.equal((await recoveredLedger.status(auth.authorizationId)).state, 'completed',
      'proof receipt must remain readable after store close and fresh store construction');
    assert.deepEqual(fs.readFileSync(path.join(root, 'owner-proof-protected-effect.json')), targetBytes);
  } finally {
    try { store?.close(); } catch {}
    try { reopenedStore?.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('RecursiveEarthStore fails closed when retained native store authority is unavailable', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-no-native-'));
  const store = new RecursiveEarthStore({ dataFile: path.join(root, 'state.json'), backupRoot: path.join(root, 'backups') });
  try {
    assert.throws(() => store.getNativeOwnerProofLedger(signer), /native_owner_proof_storage_unavailable/);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
