import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import test from 'node:test';
import { loadNativeReceiptDescriptorAddon, openNativeReceiptStoreDirectory } from '../server/receiptArchive/nativeAddonLoader.ts';
import { NativeOwnerProofLedger, type OwnerProofSigner } from '../server/receiptArchive/ownerProofLifecycle.ts';
import type { OwnerSessionAuthorization } from '../server/receiptArchive/ownerSessionAdapter.ts';

const keyPair = generateKeyPairSync('ed25519');
const signer: OwnerProofSigner = {
  keyId: 'owner-test-key-v1',
  sign: (payload) => sign(null, payload, keyPair.privateKey),
  verify: (payload, signature, keyId) => keyId === 'owner-test-key-v1' && verify(null, payload, keyPair.publicKey, signature),
};

function authorization(overrides: Partial<OwnerSessionAuthorization> = {}): OwnerSessionAuthorization {
  return {
    ok: true,
    principalId: 'owner-internal-1',
    provider: 'local_hmac_session',
    sessionBindingSha256: 'a'.repeat(64),
    operation: 'restore_archive',
    archiveId: 'archive-1',
    generation: 7,
    manifestSha256: 'b'.repeat(64),
    expiresAtMs: Date.now() + 30_000,
    nonce: 'nonce-unique-1',
    authorizationId: 'authz-unique-1',
    ...overrides,
  };
}

test('Owner proof lifecycle durably reserves nonce, issues, consumes once and receipts the effect', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-ledger-'));
  const addon = loadNativeReceiptDescriptorAddon();
  const directoryA = openNativeReceiptStoreDirectory(addon, root);
  const directoryB = openNativeReceiptStoreDirectory(addon, root);
  let reopened: ReturnType<typeof openNativeReceiptStoreDirectory> | undefined;
  try {
    const ledgerA = new NativeOwnerProofLedger(directoryA, signer);
    const ledgerB = new NativeOwnerProofLedger(directoryB, signer);
    const auth = authorization();
    const capability = await ledgerA.reserveAndIssue(auth, 3);
    assert.equal(ledgerA.status(auth.authorizationId).state, 'issued');

    const outcomes = await Promise.all([
      ledgerA.consume(capability, auth),
      ledgerB.consume(capability, auth),
    ]);
    assert.deepEqual(outcomes.sort(), ['already_consumed', 'consumed']);
    assert.equal(ledgerA.status(auth.authorizationId).state, 'pending_unknown',
      'a consumed proof without a durable effect receipt must remain unknown');

    const receipt = {
      effectId: 'restore-effect-1',
      targetIdentity: 'store-generation-8',
      resultDigest: 'c'.repeat(64),
      completedAtMs: Date.now(),
      outcome: 'committed' as const,
    };
    assert.equal(ledgerB.recordEffectReceipt(auth.authorizationId, receipt), 'recorded');
    assert.equal(ledgerA.recordEffectReceipt(auth.authorizationId, receipt), 'already_recorded');
    assert.equal(ledgerA.status(auth.authorizationId).state, 'completed');

    await assert.rejects(
      ledgerA.consume({ ...capability, signatureBase64: Buffer.from('tampered').toString('base64') }, auth),
      /owner_proof_issue_record_mismatch/,
    );
    await assert.rejects(
      ledgerA.consume(capability, authorization({ manifestSha256: 'd'.repeat(64) })),
      /owner_proof_scope_or_expiry_mismatch/,
    );
    await assert.rejects(
      ledgerA.reserveAndIssue(authorization({ authorizationId: 'authz-duplicate-nonce' }), 3),
      /owner_proof_immutable_record_conflict/,
      'the same nonce cannot be reserved for a second authorization ID',
    );

    directoryA.close();
    directoryB.close();
    reopened = openNativeReceiptStoreDirectory(addon, root);
    const restartedLedger = new NativeOwnerProofLedger(reopened, signer);
    assert.equal(restartedLedger.status(auth.authorizationId).state, 'completed',
      'the receipt state must survive a fresh descriptor/process-style reopen');
    assert.equal(reopened.list().some((name) => name.includes('private-key')), false,
      'the signing private key is never stored in the proof directory');
  } finally {
    try { directoryA.close(); } catch {}
    try { directoryB.close(); } catch {}
    try { reopened?.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Owner proof expiry is checked again at consume time', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-expiry-'));
  const addon = loadNativeReceiptDescriptorAddon();
  const directory = openNativeReceiptStoreDirectory(addon, root);
  let now = 1_900_000_000_000;
  try {
    const ledger = new NativeOwnerProofLedger(directory, signer, () => now);
    const auth = authorization({ expiresAtMs: now + 1_000, authorizationId: 'authz-expiring', nonce: 'nonce-expiring' });
    const capability = await ledger.reserveAndIssue(auth, 1);
    now += 1_001;
    await assert.rejects(ledger.consume(capability, auth), /owner_proof_scope_or_expiry_mismatch/);
    assert.equal(ledger.status(auth.authorizationId).state, 'issued');
  } finally {
    try { directory.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('Owner proof issue retry survives clock changes and signing-key rotation; consume retry is idempotent', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-rotation-'));
  const addon = loadNativeReceiptDescriptorAddon();
  const directory = openNativeReceiptStoreDirectory(addon, root);
  let now = 1_900_000_000_000;
  try {
    const oldLedger = new NativeOwnerProofLedger(directory, signer, () => now);
    const auth = authorization({
      authorizationId: 'authz-key-rotation',
      nonce: 'nonce-key-rotation',
      expiresAtMs: now + 30_000,
    });
    const original = await oldLedger.reserveAndIssue(auth, 4);

    const nextKeyPair = generateKeyPairSync('ed25519');
    const rotatingSigner: OwnerProofSigner = {
      keyId: 'owner-test-key-v2',
      sign: (payload) => sign(null, payload, nextKeyPair.privateKey),
      verify: (payload, signature, keyId) => {
        if (keyId === 'owner-test-key-v1') {
          return verify(null, payload, keyPair.publicKey, signature);
        }
        if (keyId === 'owner-test-key-v2') {
          return verify(null, payload, nextKeyPair.publicKey, signature);
        }
        return false;
      },
    };

    now += 10;
    const rotatedLedger = new NativeOwnerProofLedger(directory, rotatingSigner, () => now);
    const retried = await rotatedLedger.reserveAndIssue(auth, 4);
    assert.equal(retried.keyId, 'owner-test-key-v1',
      'an immutable proof issued under the prior key must remain retrievable while its key is retained for verification');
    assert.equal(retried.signatureBase64, original.signatureBase64);

    assert.equal(await rotatedLedger.consume(retried, auth), 'consumed');
    now += 25;
    assert.equal(await rotatedLedger.consume(retried, auth), 'already_consumed',
      'a later retry must recognize the existing consume marker even when consumedAtMs differs');
    assert.equal(rotatedLedger.status(auth.authorizationId).state, 'pending_unknown');
  } finally {
    try { directory.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('Owner effect receipt retry preserves the first durable completion record', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-receipt-retry-'));
  const addon = loadNativeReceiptDescriptorAddon();
  const directory = openNativeReceiptStoreDirectory(addon, root);
  let now = 1_900_000_000_000;
  try {
    const ledger = new NativeOwnerProofLedger(directory, signer, () => now);
    const auth = authorization({
      authorizationId: 'authz-effect-retry',
      nonce: 'nonce-effect-retry',
      expiresAtMs: now + 30_000,
    });
    const capability = await ledger.reserveAndIssue(auth, 5);
    assert.equal(await ledger.consume(capability, auth), 'consumed');
    const receipt = {
      effectId: 'restore-effect-retry',
      targetIdentity: 'store-generation-12',
      resultDigest: 'e'.repeat(64),
      completedAtMs: now + 1,
      outcome: 'committed' as const,
    };
    assert.equal(ledger.recordEffectReceipt(auth.authorizationId, receipt), 'recorded');
    now += 50;
    assert.equal(ledger.recordEffectReceipt(auth.authorizationId, {
      ...receipt,
      completedAtMs: now,
    }), 'already_recorded',
    'retry time must not make an identical durable effect receipt conflict');
    assert.throws(() => ledger.recordEffectReceipt(auth.authorizationId, {
      ...receipt,
      resultDigest: 'f'.repeat(64),
      completedAtMs: now,
    }), /owner_proof_effect_receipt_conflict/,
    'the same effect ID cannot be rebound to different result bytes');
    assert.equal(ledger.status(auth.authorizationId).state, 'completed');
  } finally {
    try { directory.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});
