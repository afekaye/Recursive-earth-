import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import test from 'node:test';
import { loadNativeReceiptDescriptorAddon, openNativeReceiptStoreDirectory } from '../server/receiptArchive/nativeAddonLoader.ts';
import { NativeOwnerProofLedger, type OwnerProofSigner } from '../server/receiptArchive/ownerProofLifecycle.ts';
import { assertCanonicalOwnerProofTargetSetUnchanged, canonicalizeOwnerProofTargetSet } from '../server/receiptArchive/ownerProofTargetSet.ts';
import { commitOwnerProofTargetSetV3, issueOwnerProofTargetSetCapabilityV3 } from '../server/receiptArchive/ownerProofTargetSetV3.ts';
import { NativeOwnerProofKeyRegistry } from '../server/receiptArchive/ownerProofKeyRegistry.ts';
import { NativeOwnerProofTargetSetV3Ledger } from '../server/receiptArchive/ownerProofTargetSetV3Ledger.ts';
import { NativeStoreTransactionCoordinator } from '../server/nativeStoreTransactionCoordinator.ts';
import { authorizeOwnerArchiveSession, type OwnerSessionAuthorization } from '../server/receiptArchive/ownerSessionAdapter.ts';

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
    targetIdentity: 'store-generation-8',
    expectedPredecessorSha256: null,
    issuedAtMs: Date.now(),
    expiresAtMs: Date.now() + 30_000,
    nonce: 'nonce-unique-1',
    authorizationId: 'authz-unique-1',
    ...overrides,
  };
}

async function administerTestKey(
  registry: NativeOwnerProofKeyRegistry,
  action: 'provision' | 'rotate' | 'revoke',
  keyId: string,
  expectedGeneration: number,
  nextKeyId?: string,
) {
  const activeHeadSha256 = registry.activeKeyHeadSha256();
  const expectedPredecessorSha256 = expectedGeneration > 0
    ? registry.transactionPrecondition(keyId).expectedSha256
    : null;
  const manifestSha256 = createHash('sha256').update(JSON.stringify({
    action, keyId, nextKeyId: nextKeyId ?? null, expectedGeneration, expectedActiveHeadSha256: activeHeadSha256,
  })).digest('hex');
  const now = 1_900_000_000_000;
  const authorization = await authorizeOwnerArchiveSession({
    provider: 'local_hmac_session', internalUserId: 'owner-test', sessionId: 'owner-test-session',
  }, {
    operation: `owner_proof_key_${action}`,
    archiveId: `owner-proof-key:${keyId}`,
    generation: expectedGeneration,
    manifestSha256,
    targetIdentity: `owner-proof-key-${action}-${keyId}`,
    expectedPredecessorSha256,
    expiresAtMs: now + 30_000,
    nonce: randomUUID(),
    authorizationId: randomUUID(),
  }, {
    getCurrentUser: id => ({ id, role: 'owner' }),
    isSessionRevoked: () => false,
    now: () => now,
  });
  assert.equal(authorization.ok, true);
  if (authorization.ok !== true) throw new Error('test_owner_authorization_failed');
  return registry.commitAuthorizedLifecycle({
    action, keyId, expectedGeneration, nextKeyId, expectedActiveHeadSha256: activeHeadSha256, authorization,
  });
}

test('Owner proof lifecycle durably reserves nonce, issues, consumes once and receipts the effect', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-ledger-'));
  const addon = loadNativeReceiptDescriptorAddon();
  const directoryA = openNativeReceiptStoreDirectory(addon, root);
  const directoryB = openNativeReceiptStoreDirectory(addon, root);
  let reopened: ReturnType<typeof openNativeReceiptStoreDirectory> | undefined;
  try {
    const sharedCoordinator = new NativeStoreTransactionCoordinator(directoryA);
    const ledgerA = new NativeOwnerProofLedger(directoryA, signer, Date.now, sharedCoordinator);
    const ledgerB = new NativeOwnerProofLedger(directoryB, signer, Date.now, sharedCoordinator);
    const auth = authorization();
    const capability = await ledgerA.reserveAndIssue(auth, 3);
    assert.equal((await ledgerA.status(auth.authorizationId)).state, 'issued');

    const outcomes = await Promise.all([
      ledgerA.consume(capability, auth),
      ledgerB.consume(capability, auth),
    ]);
    assert.deepEqual(outcomes.sort(), ['already_consumed', 'consumed']);
    assert.equal((await ledgerA.status(auth.authorizationId)).state, 'pending_unknown',
      'a consumed proof without a durable effect receipt must remain unknown');

    const receipt = {
      effectId: 'restore-effect-1',
      targetIdentity: 'store-generation-8',
      expectedPredecessorSha256: null,
      resultDigest: 'c'.repeat(64),
      completedAtMs: Date.now(),
      outcome: 'committed' as const,
    };
    assert.equal(ledgerB.recordEffectReceipt(auth.authorizationId, receipt), 'recorded');
    assert.equal(ledgerA.recordEffectReceipt(auth.authorizationId, receipt), 'already_recorded');
    assert.equal((await ledgerA.status(auth.authorizationId)).state, 'pending_unknown',
      'an independently appended receipt is not evidence of an atomic protected effect');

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
      /owner_proof_nonce_reservation_conflict/,
      'the same nonce cannot be reserved for a second authorization ID',
    );

    directoryA.close();
    directoryB.close();
    reopened = openNativeReceiptStoreDirectory(addon, root);
    const restartCoordinator = new NativeStoreTransactionCoordinator(reopened);
    const restartedLedger = new NativeOwnerProofLedger(reopened, signer, Date.now, restartCoordinator);
    assert.equal((await restartedLedger.status(auth.authorizationId)).state, 'pending_unknown',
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
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    const ledger = new NativeOwnerProofLedger(directory, signer, () => now, coordinator);
    const auth = authorization({ expiresAtMs: now + 1_000, authorizationId: 'authz-expiring', nonce: 'nonce-expiring' });
    const capability = await ledger.reserveAndIssue(auth, 1);
    now += 1_001;
    await assert.rejects(ledger.consume(capability, auth), /owner_proof_scope_or_expiry_mismatch/);
    assert.equal((await ledger.status(auth.authorizationId)).state, 'issued');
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
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    const oldLedger = new NativeOwnerProofLedger(directory, signer, () => now, coordinator);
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
        if (keyId === 'owner-test-key-v1') return verify(null, payload, keyPair.publicKey, signature);
        if (keyId === 'owner-test-key-v2') return verify(null, payload, nextKeyPair.publicKey, signature);
        return false;
      },
    };
    now += 10;
    const rotatedLedger = new NativeOwnerProofLedger(directory, rotatingSigner, () => now, coordinator);
    const retried = await rotatedLedger.reserveAndIssue(auth, 4);
    assert.equal(retried.keyId, 'owner-test-key-v1');
    assert.equal(retried.signatureBase64, original.signatureBase64);
    assert.equal(await rotatedLedger.consume(retried, auth), 'consumed');
    now += 25;
    assert.equal(await rotatedLedger.consume(retried, auth), 'already_consumed');
    assert.equal((await rotatedLedger.status(auth.authorizationId)).state, 'pending_unknown');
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
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    const ledger = new NativeOwnerProofLedger(directory, signer, () => now, coordinator);
    const auth = authorization({
      authorizationId: 'authz-effect-retry',
      nonce: 'nonce-effect-retry',
      targetIdentity: 'store-generation-12',
      expectedPredecessorSha256: null,
      expiresAtMs: now + 30_000,
    });
    const capability = await ledger.reserveAndIssue(auth, 5);
    assert.equal(await ledger.consume(capability, auth), 'consumed');

    const receipt = {
      effectId: 'restore-effect-retry',
      targetIdentity: 'store-generation-12',
      expectedPredecessorSha256: null,
      resultDigest: 'e'.repeat(64),
      completedAtMs: now + 1,
      outcome: 'committed' as const,
    };
    assert.equal(ledger.recordEffectReceipt(auth.authorizationId, receipt), 'recorded');
    now += 50;
    assert.equal(ledger.recordEffectReceipt(auth.authorizationId, {
      ...receipt,
      completedAtMs: now,
    }), 'already_recorded');
    assert.throws(() => ledger.recordEffectReceipt(auth.authorizationId, {
      ...receipt,
      resultDigest: 'f'.repeat(64),
      completedAtMs: now,
    }), /owner_proof_effect_receipt_conflict/);
    assert.equal((await ledger.status(auth.authorizationId)).state, 'pending_unknown');
  } finally {
    try { directory.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('local protected effect and Owner receipt commit under one journal with compare-and-swap', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-local-effect-'));
  const addon = loadNativeReceiptDescriptorAddon();
  const directory = openNativeReceiptStoreDirectory(addon, root);
  try {
    const initialCoordinator = new NativeStoreTransactionCoordinator(directory);
    const ledger = new NativeOwnerProofLedger(directory, signer, Date.now, initialCoordinator);
    const oldBytes = Buffer.from('generation-1');
    const nextBytes = Buffer.from('generation-2-protected');
    fs.writeFileSync(path.join(root, 'protected-state.json'), oldBytes);
    const expected = createHash('sha256').update(oldBytes).digest('hex');
    const auth = authorization({
      authorizationId: 'authz-local-effect',
      nonce: 'nonce-local-effect',
      targetIdentity: 'protected-state.json',
      expectedPredecessorSha256: expected,
      expiresAtMs: Date.now() + 30_000,
    });
    const proof = await ledger.reserveAndIssue(auth, 6);
    assert.equal(await ledger.consume(proof, auth), 'consumed');
    assert.throws(() => ledger.commitLocalEffectWithReceipt(auth.authorizationId, {
      effectId: 'effect-local-wrong-target',
      targetName: 'different-protected-state.json',
      expectedCurrentSha256: expected,
      bytes: nextBytes,
    }), /owner_proof_effect_scope_mismatch/);
    assert.equal(ledger.commitLocalEffectWithReceipt(auth.authorizationId, {
      effectId: 'effect-local-1',
      targetName: 'protected-state.json',
      expectedCurrentSha256: expected,
      bytes: nextBytes,
    }), 'recorded');
    assert.deepEqual(fs.readFileSync(path.join(root, 'protected-state.json')), nextBytes);
    assert.equal((await ledger.status(auth.authorizationId)).state, 'completed');
    assert.equal(ledger.commitLocalEffectWithReceipt(auth.authorizationId, {
      effectId: 'effect-local-1',
      targetName: 'protected-state.json',
      expectedCurrentSha256: expected,
      bytes: nextBytes,
    }), 'already_recorded');
    assert.throws(() => ledger.commitLocalEffectWithReceipt(auth.authorizationId, {
      effectId: 'effect-local-1',
      targetName: 'protected-state.json',
      expectedCurrentSha256: expected,
      bytes: Buffer.from('different-result'),
    }), /owner_proof_effect_receipt_conflict/);
  } finally {
    try { directory.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an already-present desired target without its atomic receipt remains pending unknown', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-preexisting-target-'));
  const addon = loadNativeReceiptDescriptorAddon();
  const directory = openNativeReceiptStoreDirectory(addon, root);
  try {
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    const ledger = new NativeOwnerProofLedger(directory, signer, Date.now, coordinator);
    const desired = Buffer.from('already-present-target');
    fs.writeFileSync(path.join(root, 'protected-state.json'), desired);
    const auth = authorization({
      authorizationId: 'authz-preexisting-target',
      nonce: 'nonce-preexisting-target',
      targetIdentity: 'protected-state.json',
      expectedPredecessorSha256: null,
      expiresAtMs: Date.now() + 30_000,
    });
    const proof = await ledger.reserveAndIssue(auth, 8);
    assert.equal(await ledger.consume(proof, auth), 'consumed');
    assert.throws(() => ledger.commitLocalEffectWithReceipt(auth.authorizationId, {
      effectId: 'effect-preexisting-target',
      targetName: 'protected-state.json',
      expectedCurrentSha256: null,
      bytes: desired,
    }), /owner_proof_effect_receipt_pending_unknown/);
    assert.equal((await ledger.status(auth.authorizationId)).state, 'pending_unknown');
  } finally {
    try { directory.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('fresh-process recovery completes a local protected effect and its receipt together', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-effect-crash-'));
  const addon = loadNativeReceiptDescriptorAddon();
  const directory = openNativeReceiptStoreDirectory(addon, root);
  let reopened: ReturnType<typeof openNativeReceiptStoreDirectory> | undefined;
  try {
    const oldBytes = Buffer.from('state-before');
    const nextBytes = Buffer.from('state-after');
    fs.writeFileSync(path.join(root, 'protected-state.json'), oldBytes);
    const expected = createHash('sha256').update(oldBytes).digest('hex');
    const auth = authorization({
      authorizationId: 'authz-local-effect-crash',
      nonce: 'nonce-local-effect-crash',
      targetIdentity: 'protected-state.json',
      expectedPredecessorSha256: expected,
      expiresAtMs: Date.now() + 30_000,
    });
    const initialCoordinator = new NativeStoreTransactionCoordinator(directory);
    const ledger = new NativeOwnerProofLedger(directory, signer, Date.now, initialCoordinator);
    const proof = await ledger.reserveAndIssue(auth, 7);
    assert.equal(await ledger.consume(proof, auth), 'consumed');

    const crashingCoordinator = new NativeStoreTransactionCoordinator(directory, phase => {
      if (phase === 'after_target_published') throw new Error('simulated process termination after effect publication');
    });
    const crashingLedger = new NativeOwnerProofLedger(directory, signer, Date.now, crashingCoordinator);
    assert.throws(() => crashingLedger.commitLocalEffectWithReceipt(auth.authorizationId, {
      effectId: 'effect-local-crash',
      targetName: 'protected-state.json',
      expectedCurrentSha256: expected,
      bytes: nextBytes,
    }), /simulated process termination/);
    directory.close();

    reopened = openNativeReceiptStoreDirectory(addon, root);
    const recoveryCoordinator = new NativeStoreTransactionCoordinator(reopened);
    recoveryCoordinator.recover();
    const recoveredLedger = new NativeOwnerProofLedger(reopened, signer, Date.now, recoveryCoordinator);
    assert.deepEqual(fs.readFileSync(path.join(root, 'protected-state.json')), nextBytes);
    assert.equal((await recoveredLedger.status(auth.authorizationId)).state, 'completed');
    assert.equal(recoveredLedger.commitLocalEffectWithReceipt(auth.authorizationId, {
      effectId: 'effect-local-crash',
      targetName: 'protected-state.json',
      expectedCurrentSha256: expected,
      bytes: nextBytes,
    }), 'already_recorded');
  } finally {
    try { directory.close(); } catch {}
    try { reopened?.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('Owner proof reservation, issue and consume transitions recover through the shared store journal', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-state-journal-crash-'));
  const addon = loadNativeReceiptDescriptorAddon();
  let directory = openNativeReceiptStoreDirectory(addon, root);
  let reopened: ReturnType<typeof openNativeReceiptStoreDirectory> | undefined;
  let shouldCrash = false;
  const crashAfterTarget = (phase: string) => {
    if (shouldCrash && phase === 'after_target_published') {
      throw new Error('simulated process termination during proof-state transaction');
    }
  };
  try {
    const coordinator = new NativeStoreTransactionCoordinator(directory, crashAfterTarget);
    const ledger = new NativeOwnerProofLedger(directory, signer, Date.now, coordinator);
    const auth = authorization({
      authorizationId: 'authz-journaled-state',
      nonce: 'nonce-journaled-state',
      expiresAtMs: Date.now() + 5 * 60_000,
    });

    // The nonce reservation and authorization reservation are one journaled
    // transaction. A crash after its first target publication must roll forward
    // to the complete reservation pair, never leave a half-reservation.
    shouldCrash = true;
    await assert.rejects(
      ledger.reserveAndIssue(auth, 9),
      /simulated process termination during proof-state transaction/,
    );
    directory.close();

    reopened = openNativeReceiptStoreDirectory(addon, root);
    shouldCrash = false;
    const reservationRecoveryCoordinator = new NativeStoreTransactionCoordinator(reopened, crashAfterTarget);
    reservationRecoveryCoordinator.recover();
    const reservationRecoveredLedger = new NativeOwnerProofLedger(
      reopened, signer, Date.now, reservationRecoveryCoordinator,
    );
    assert.equal((await reservationRecoveredLedger.status(auth.authorizationId)).state, 'reserved',
      'fresh descriptor recovery must roll forward both nonce and authorization reservation');

    // Issue publication is journaled too. The caller must not receive a
    // capability from an uncertain post-intent write before recovery.
    shouldCrash = true;
    await assert.rejects(
      reservationRecoveredLedger.reserveAndIssue(auth, 9),
      /simulated process termination during proof-state transaction/,
    );
    reopened.close();
    reopened = undefined;

    reopened = openNativeReceiptStoreDirectory(addon, root);
    shouldCrash = false;
    const issueRecoveryCoordinator = new NativeStoreTransactionCoordinator(reopened, crashAfterTarget);
    issueRecoveryCoordinator.recover();
    const issueRecoveredLedger = new NativeOwnerProofLedger(reopened, signer, Date.now, issueRecoveryCoordinator);
    assert.equal((await issueRecoveredLedger.status(auth.authorizationId)).state, 'issued');
    const capability = await issueRecoveredLedger.reserveAndIssue(auth, 9);

    // Consume is also a coordinator-journaled immutable transition. An
    // uncertain post-intent outcome is reconciled only after reopening.
    shouldCrash = true;
    await assert.rejects(
      issueRecoveredLedger.consume(capability, auth),
      /simulated process termination during proof-state transaction/,
    );
    reopened.close();
    reopened = undefined;

    reopened = openNativeReceiptStoreDirectory(addon, root);
    shouldCrash = false;
    const finalCoordinator = new NativeStoreTransactionCoordinator(reopened);
    finalCoordinator.recover();
    const finalLedger = new NativeOwnerProofLedger(reopened, signer, Date.now, finalCoordinator);
    assert.equal((await finalLedger.status(auth.authorizationId)).state, 'pending_unknown');
    assert.equal(await finalLedger.consume(capability, auth), 'already_consumed',
      'recovery must preserve the one-time consume marker without replaying the protected effect');
    assert.equal((await finalLedger.status(auth.authorizationId)).state, 'pending_unknown');
  } finally {
    try { directory.close(); } catch {}
    try { reopened?.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('uncertain commit after receipt publication is not reported complete before recovery', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-receipt-publish-crash-'));
  const addon = loadNativeReceiptDescriptorAddon();
  let directory = openNativeReceiptStoreDirectory(addon, root);
  let reopened: ReturnType<typeof openNativeReceiptStoreDirectory> | undefined;
  try {
    const oldBytes = Buffer.from('before-receipt-publication-crash');
    const nextBytes = Buffer.from('after-receipt-publication-crash');
    fs.writeFileSync(path.join(root, 'protected-state.json'), oldBytes);
    const expected = createHash('sha256').update(oldBytes).digest('hex');
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    const ledger = new NativeOwnerProofLedger(directory, signer, Date.now, coordinator);
    const auth = authorization({
      authorizationId: 'authz-receipt-publish-crash',
      nonce: 'nonce-receipt-publish-crash',
      targetIdentity: 'protected-state.json',
      expectedPredecessorSha256: expected,
      expiresAtMs: Date.now() + 5 * 60_000,
    });
    const capability = await ledger.reserveAndIssue(auth, 10);
    assert.equal(await ledger.consume(capability, auth), 'consumed');

    // The coordinator invokes this after publishing entry 1, the immutable
    // receipt. The journal is still present, so the call must remain uncertain.
    const crashingCoordinator = new NativeStoreTransactionCoordinator(directory, (phase, index) => {
      if (phase === 'after_target_published' && index === 1) {
        throw new Error('simulated process termination after receipt publication');
      }
    });
    const crashingLedger = new NativeOwnerProofLedger(directory, signer, Date.now, crashingCoordinator);
    assert.throws(() => crashingLedger.commitLocalEffectWithReceipt(auth.authorizationId, {
      effectId: 'effect-receipt-publish-crash',
      targetName: 'protected-state.json',
      expectedCurrentSha256: expected,
      bytes: nextBytes,
    }), /simulated process termination after receipt publication/);
    directory.close();

    reopened = openNativeReceiptStoreDirectory(addon, root);
    const recoveryCoordinator = new NativeStoreTransactionCoordinator(reopened);
    recoveryCoordinator.recover();
    const recoveredLedger = new NativeOwnerProofLedger(reopened, signer, Date.now, recoveryCoordinator);
    assert.deepEqual(fs.readFileSync(path.join(root, 'protected-state.json')), nextBytes);
    assert.equal((await recoveredLedger.status(auth.authorizationId)).state, 'completed');
    assert.equal(recoveredLedger.commitLocalEffectWithReceipt(auth.authorizationId, {
      effectId: 'effect-receipt-publish-crash',
      targetName: 'protected-state.json',
      expectedCurrentSha256: expected,
      bytes: nextBytes,
    }), 'already_recorded');
  } finally {
    try { directory.close(); } catch {}
    try { reopened?.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('proof reservation, issue, consume and effect receipt recover after real child-process termination', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-child-crash-'));
  const addon = loadNativeReceiptDescriptorAddon();
  let directory = openNativeReceiptStoreDirectory(addon, root);
  const oldBytes = Buffer.from('child-process-state-before');
  const nextBytes = Buffer.from('child-process-state-after');
  fs.writeFileSync(path.join(root, 'protected-state.json'), oldBytes);
  const expected = createHash('sha256').update(oldBytes).digest('hex');
  const auth = authorization({
    authorizationId: 'authz-child-process-crash',
    nonce: 'nonce-child-process-crash',
    targetIdentity: 'protected-state.json',
    expectedPredecessorSha256: expected,
    expiresAtMs: Date.now() + 5 * 60_000,
  });
  const privateKeyPem = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const publicKeyPem = keyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const nativeLoaderUrl = pathToFileURL(path.resolve(process.cwd(), 'server/receiptArchive/nativeAddonLoader.ts')).href;
  const lifecycleUrl = pathToFileURL(path.resolve(process.cwd(), 'server/receiptArchive/ownerProofLifecycle.ts')).href;
  const coordinatorUrl = pathToFileURL(path.resolve(process.cwd(), 'server/nativeStoreTransactionCoordinator.ts')).href;

  const runCrashedChild = (action: 'reservation' | 'issue' | 'consume' | 'effect', capability?: unknown) => {
    const source = `
      import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
      import { loadNativeReceiptDescriptorAddon, openNativeReceiptStoreDirectory } from ${JSON.stringify(nativeLoaderUrl)};
      import { NativeOwnerProofLedger } from ${JSON.stringify(lifecycleUrl)};
      import { NativeStoreTransactionCoordinator } from ${JSON.stringify(coordinatorUrl)};
      const action = process.env.RE_OWNER_CHILD_ACTION;
      const root = process.env.RE_OWNER_CHILD_ROOT;
      const authorization = JSON.parse(process.env.RE_OWNER_CHILD_AUTH);
      const privateKey = createPrivateKey(process.env.RE_OWNER_CHILD_PRIVATE_KEY);
      const publicKey = createPublicKey(process.env.RE_OWNER_CHILD_PUBLIC_KEY);
      const signer = {
        keyId: 'owner-test-key-v1',
        sign: payload => sign(null, payload, privateKey),
        verify: (payload, signature, keyId) =>
          keyId === 'owner-test-key-v1' && verify(null, payload, publicKey, signature),
      };
      const directory = openNativeReceiptStoreDirectory(loadNativeReceiptDescriptorAddon(), root);
      const targetIndex = action === 'effect' ? 1 : 0;
      const coordinator = new NativeStoreTransactionCoordinator(directory, (phase, index) => {
        if (phase === 'after_target_published' && index === targetIndex) {
          process.kill(process.pid, 'SIGKILL');
        }
      });
      const ledger = new NativeOwnerProofLedger(directory, signer, Date.now, coordinator);
      if (action === 'reservation' || action === 'issue') {
        await ledger.reserveAndIssue(authorization, 11);
      } else if (action === 'consume') {
        await ledger.consume(JSON.parse(process.env.RE_OWNER_CHILD_CAPABILITY), authorization);
      } else if (action === 'effect') {
        ledger.commitLocalEffectWithReceipt(authorization.authorizationId, {
          effectId: 'child-process-effect-1',
          targetName: 'protected-state.json',
          expectedCurrentSha256: process.env.RE_OWNER_CHILD_EXPECTED_SHA256,
          bytes: Buffer.from(process.env.RE_OWNER_CHILD_NEXT_BYTES, 'base64'),
        });
      } else {
        throw new Error('unknown child action');
      }
      directory.close();
      process.exit(0);
    `;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', source], {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
      env: {
        ...process.env,
        RE_OWNER_CHILD_ACTION: action,
        RE_OWNER_CHILD_ROOT: root,
        RE_OWNER_CHILD_AUTH: JSON.stringify(auth),
        RE_OWNER_CHILD_PRIVATE_KEY: privateKeyPem,
        RE_OWNER_CHILD_PUBLIC_KEY: publicKeyPem,
        RE_OWNER_CHILD_CAPABILITY: capability === undefined ? '' : JSON.stringify(capability),
        RE_OWNER_CHILD_EXPECTED_SHA256: expected,
        RE_OWNER_CHILD_NEXT_BYTES: nextBytes.toString('base64'),
      },
    });
    assert.equal(child.signal, 'SIGKILL',
      `child must be terminated at the selected durable journal boundary; status=${child.status}, signal=${child.signal}, error=${child.error}, stderr=${child.stderr}, stdout=${child.stdout}`);
  };

  const reopenLedger = () => {
    directory = openNativeReceiptStoreDirectory(addon, root);
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    coordinator.recover();
    return new NativeOwnerProofLedger(directory, signer, Date.now, coordinator);
  };

  try {
    // Crash after the first of the two reservation targets is published.
    directory.close();
    runCrashedChild('reservation');
    let ledger = reopenLedger();
    assert.equal((await ledger.status(auth.authorizationId)).state, 'reserved',
      'process restart must roll forward the nonce and authorization reservation pair');

    // Crash after the signed issue record is published.
    directory.close();
    runCrashedChild('issue');
    ledger = reopenLedger();
    assert.equal((await ledger.status(auth.authorizationId)).state, 'issued');
    const capability = await ledger.reserveAndIssue(auth, 11);

    // Crash after the one-time consume marker is published.
    directory.close();
    runCrashedChild('consume', capability);
    ledger = reopenLedger();
    assert.equal((await ledger.status(auth.authorizationId)).state, 'pending_unknown');
    assert.equal(await ledger.consume(capability, auth), 'already_consumed',
      'a recovered consume marker cannot replay the protected effect');

    // Crash after the effect receipt is published but before journal cleanup.
    directory.close();
    runCrashedChild('effect');
    ledger = reopenLedger();
    assert.equal((await ledger.status(auth.authorizationId)).state, 'completed');
    assert.deepEqual(fs.readFileSync(path.join(root, 'protected-state.json')), nextBytes);
    assert.equal(ledger.commitLocalEffectWithReceipt(auth.authorizationId, {
      effectId: 'child-process-effect-1',
      targetName: 'protected-state.json',
      expectedCurrentSha256: expected,
      bytes: nextBytes,
    }), 'already_recorded');
  } finally {
    try { directory.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('Owner proof status verifies the issued signature and strict atomic receipt schema', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-status-integrity-'));
  const addon = loadNativeReceiptDescriptorAddon();
  const directory = openNativeReceiptStoreDirectory(addon, root);
  try {
    const oldBytes = Buffer.from('status-integrity-before');
    const nextBytes = Buffer.from('status-integrity-after');
    fs.writeFileSync(path.join(root, 'protected-state.json'), oldBytes);
    const expected = createHash('sha256').update(oldBytes).digest('hex');
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    const ledger = new NativeOwnerProofLedger(directory, signer, Date.now, coordinator);
    const auth = authorization({
      authorizationId: 'authz-status-integrity',
      nonce: 'nonce-status-integrity',
      targetIdentity: 'protected-state.json',
      expectedPredecessorSha256: expected,
      expiresAtMs: Date.now() + 5 * 60_000,
    });
    const capability = await ledger.reserveAndIssue(auth, 12);
    assert.equal((await ledger.status(auth.authorizationId)).state, 'issued');

    const prefix = `.owner-proof-${createHash('sha256').update(auth.authorizationId).digest('hex')}`;
    const issuePath = path.join(root, `${prefix}.issued`);
    const originalIssueBytes = fs.readFileSync(issuePath);
    const tamperedIssue = JSON.parse(originalIssueBytes.toString('utf8')) as { signatureBase64: string };
    tamperedIssue.signatureBase64 = Buffer.alloc(64, 0x5a).toString('base64');
    fs.writeFileSync(issuePath, JSON.stringify(tamperedIssue));
    assert.equal((await ledger.status(auth.authorizationId)).state, 'corrupt',
      'status must verify the cryptographic signature rather than trusting a structurally present issue record');
    fs.writeFileSync(issuePath, originalIssueBytes);

    assert.equal(await ledger.consume(capability, auth), 'consumed');
    assert.equal(ledger.commitLocalEffectWithReceipt(auth.authorizationId, {
      effectId: 'effect-status-integrity',
      targetName: 'protected-state.json',
      expectedCurrentSha256: expected,
      bytes: nextBytes,
    }), 'recorded');
    assert.equal((await ledger.status(auth.authorizationId)).state, 'completed');

    const receiptPath = path.join(root, `${prefix}.receipt`);
    const malformedReceipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as { atomicCommit: boolean };
    (malformedReceipt as { atomicCommit: unknown }).atomicCommit = 'true';
    fs.writeFileSync(receiptPath, JSON.stringify(malformedReceipt));
    assert.equal((await ledger.status(auth.authorizationId)).state, 'corrupt',
      'a string-valued atomicCommit flag must not be interpreted as a valid atomic completion receipt');
  } finally {
    try { directory.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('multi-target Owner proof scope uses stable domain-separated canonical digests', () => {
  const alpha = Buffer.from('alpha');
  const beta = Buffer.from('beta');
  const oldDigest = createHash('sha256').update('old').digest('hex');
  const first = canonicalizeOwnerProofTargetSet([
    { name: 'beta.json', expectedCurrentSha256: oldDigest, bytes: beta },
    { name: 'alpha.json', expectedCurrentSha256: null, bytes: alpha },
  ]);
  const reordered = canonicalizeOwnerProofTargetSet([
    { name: 'alpha.json', expectedCurrentSha256: null, bytes: alpha },
    { name: 'beta.json', expectedCurrentSha256: oldDigest, bytes: beta },
  ]);

  assert.deepEqual(first.descriptors, reordered.descriptors);
  assert.equal(first.targetSetIdentitySha256, reordered.targetSetIdentitySha256);
  assert.equal(first.predecessorSetSha256, reordered.predecessorSetSha256);
  assert.equal(first.resultSetSha256, reordered.resultSetSha256);
  assert.deepEqual(first.descriptors.map(entry => entry.name), ['alpha.json', 'beta.json']);

  // Independent fixed vector: the canonical payload is reproducible outside this module.
  assert.equal(first.targetSetIdentitySha256, '92ad3da066aba69c8cb5e91269e1f2bbd736e0a3263c4cfb60e3afc7963b2918');
  assert.equal(first.predecessorSetSha256, '0851e83b7057756a72fd6f5c858d1e8673d9a87655dd5f236d90c4a339e75363');
  assert.equal(first.resultSetSha256, '554abbddff16d99d8a3bf569e4a9f3c4f1ece2eedd46396cc89fa8c39d803257');
});

test('multi-target Owner proof scope rejects duplicate, unsafe, reserved and malformed targets', () => {
  const bytes = Buffer.from('x');
  assert.throws(() => canonicalizeOwnerProofTargetSet([]), /owner_proof_target_set_count_invalid/);
  assert.throws(() => canonicalizeOwnerProofTargetSet([
    { name: 'same.json', expectedCurrentSha256: null, bytes },
    { name: 'same.json', expectedCurrentSha256: null, bytes },
  ]), /owner_proof_target_set_entry_invalid/);
  for (const name of ['../escape', '.', '..', 're-store-transaction.json', '.owner-proof-secret.receipt', '.re-store-stage-1']) {
    assert.throws(() => canonicalizeOwnerProofTargetSet([
      { name, expectedCurrentSha256: null, bytes },
    ]), /owner_proof_target_set_entry_invalid/);
  }
  assert.throws(() => canonicalizeOwnerProofTargetSet([
    { name: 'target.json', expectedCurrentSha256: 'A'.repeat(64), bytes },
  ]), /owner_proof_target_set_entry_invalid/);
});

test('multi-target Owner proof scope enforces the coordinator operation bound', () => {
  const entries = Array.from({ length: 8 }, (_, index) => ({
    name: `target-${index}.json`,
    expectedCurrentSha256: null,
    bytes: Buffer.from(String(index)),
  }));
  assert.throws(() => canonicalizeOwnerProofTargetSet(entries), /owner_proof_target_set_count_invalid/);
});


test('multi-target Owner proof snapshot detaches caller buffers and detects post-sign mutation', () => {
  const callerBytes = Buffer.from('original');
  const canonical = canonicalizeOwnerProofTargetSet([
    { name: 'state.json', expectedCurrentSha256: null, bytes: callerBytes },
  ]);
  callerBytes.fill(0x78);
  assert.equal(canonical.entries[0].bytes.toString(), 'original');
  assertCanonicalOwnerProofTargetSetUnchanged(canonical);
  canonical.entries[0].bytes.fill(0x79);
  assert.throws(
    () => assertCanonicalOwnerProofTargetSetUnchanged(canonical),
    /owner_proof_target_set_snapshot_changed/,
  );
});

test('multi-target Owner proof scope reserves every coordinator journal namespace', () => {
  const bytes = Buffer.from('x');
  for (const name of [
    '.re-store-v2-stage-secret',
    '.re-tombstone-v2-secret',
    '.re-store-v2-receipt-secret',
    're-store-transaction-v2.json',
  ]) {
    assert.throws(() => canonicalizeOwnerProofTargetSet([
      { name, expectedCurrentSha256: null, bytes },
    ]), /owner_proof_target_set_entry_invalid/);
  }
});


test('v3 Owner proof binds the complete target and predecessor sets and atomically receipts all targets', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-v3-'));
  const addon = loadNativeReceiptDescriptorAddon();
  const directory = openNativeReceiptStoreDirectory(addon, root);
  try {
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    const keyRegistry = new NativeOwnerProofKeyRegistry(directory, coordinator);
    await administerTestKey(keyRegistry, 'provision', signer.keyId, 0);
    const auth = authorization({ authorizationId: 'authz-v3-atomic', nonce: 'nonce-v3-atomic' });
    const canonical = canonicalizeOwnerProofTargetSet([
      { name: 'beta.json', expectedCurrentSha256: null, bytes: Buffer.from('beta-v3') },
      { name: 'alpha.json', expectedCurrentSha256: null, bytes: Buffer.from('alpha-v3') },
    ]);
    const capability = await issueOwnerProofTargetSetCapabilityV3(signer, auth, 3, canonical, keyRegistry);
    const now = () => auth.issuedAtMs + 1;
    const ledger = new NativeOwnerProofTargetSetV3Ledger(directory, coordinator, signer, keyRegistry, now);
    assert.equal(await ledger.reserveAndIssue(capability), 'recorded');
    assert.equal(await ledger.consume(capability, auth), 'consumed');
    assert.equal(await ledger.consume(capability, auth), 'already_consumed');
    assert.doesNotThrow(() => ledger.assertConsumed(capability.payloadSha256, auth.authorizationId));
    const nonceReplayAuth = authorization({ authorizationId: 'authz-v3-replayed-nonce', nonce: auth.nonce });
    const nonceReplayCapability = await issueOwnerProofTargetSetCapabilityV3(
      signer, nonceReplayAuth, 3, canonical, keyRegistry,
    );
    await assert.rejects(ledger.reserveAndIssue(nonceReplayCapability), (error: unknown) =>
      (error as { code?: unknown }).code === 'CONFLICT',
      'a nonce reservation cannot be rebound to a second authorization/payload');
    assert.equal(capability.payload.formatVersion, 3);
    assert.equal(capability.payload.targetSetIdentitySha256, canonical.targetSetIdentitySha256);
    assert.equal(capability.payload.predecessorSetSha256, canonical.predecessorSetSha256);
    assert.equal(capability.payload.resultSetSha256, canonical.resultSetSha256);
    assert.equal(capability.payload.targetCount, 2);

    const readRecord = (name: string): Buffer | null => {
      const metadata = directory.listEntries().find((entry) => entry.name === name);
      if (!metadata) return null;
      assert.equal(metadata.type, 'file');
      const file = directory.openReadArchive(name, metadata);
      try {
        const chunks: Buffer[] = [];
        for (;;) {
          const chunk = file.read(16 * 1024);
          if (chunk.length === 0) break;
          chunks.push(chunk);
        }
        directory.assertArchiveEntryIdentity(name, file);
        file.assertUnchanged();
        return Buffer.concat(chunks);
      } finally { file.close(); }
    };
    const input = {
      signer, coordinator, capability, authorization: auth, canonical, keyRegistry,
      effectId: 'restore-v3-multi-target',
      ledger,
      readRecord, now,
    };
    assert.equal(await commitOwnerProofTargetSetV3(input), 'recorded');
    assert.equal(readRecord('alpha.json')?.toString(), 'alpha-v3');
    assert.equal(readRecord('beta.json')?.toString(), 'beta-v3');
    const receiptName = `.owner-proof-${createHash('sha256').update(auth.authorizationId).digest('hex')}.receipt`;
    const receipt = JSON.parse(readRecord(receiptName)!.toString('utf8')) as { atomicCommit?: boolean; targetCount?: number };
    assert.equal(receipt.atomicCommit, true);
    assert.equal(receipt.targetCount, 2);
    assert.equal(await commitOwnerProofTargetSetV3(input), 'already_recorded');
  } finally {
    directory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('Owner proof key lifecycle is durable, monotonic and fail-closed across reopen', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-key-registry-'));
  const addon = loadNativeReceiptDescriptorAddon();
  const directory = openNativeReceiptStoreDirectory(addon, root);
  let reopened: ReturnType<typeof openNativeReceiptStoreDirectory> | undefined;
  try {
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    const registry = new NativeOwnerProofKeyRegistry(directory, coordinator, () => 1_900_000_000_000);
    assert.equal(registry.state('unknown-key'), 'unknown');
    assert.throws(() => registry.assertCanSign('unknown-key'), /owner_proof_signing_key_not_active/);
    assert.throws(() => registry.assertCanVerify('unknown-key'), /owner_proof_verification_key_not_trusted/);

    const active = await administerTestKey(registry, 'provision', 'owner-lifecycle-test-key', 0);
    assert.equal(active.state, 'active');
    assert.equal(active.generation, 1);
    registry.assertCanSign('owner-lifecycle-test-key');
    registry.assertCanVerify('owner-lifecycle-test-key');

    const rotated = await administerTestKey(
      registry, 'rotate', 'owner-lifecycle-test-key', 1, 'owner-lifecycle-test-key-next',
    );
    assert.equal(rotated.state, 'active');
    assert.equal(registry.state('owner-lifecycle-test-key'), 'retired');
    assert.throws(() => registry.assertCanSign('owner-lifecycle-test-key'), /owner_proof_signing_key_not_active/);
    registry.assertCanVerify('owner-lifecycle-test-key');

    const revoked = await administerTestKey(registry, 'revoke', 'owner-lifecycle-test-key', 2);
    assert.equal(revoked.state, 'revoked');
    assert.throws(() => registry.assertCanVerify('owner-lifecycle-test-key'), /owner_proof_verification_key_not_trusted/);
    await assert.rejects(
      administerTestKey(registry, 'revoke', 'owner-lifecycle-test-key', 3),
      /owner_proof_key_state_generation_conflict/,
    );
    await assert.rejects(
      administerTestKey(registry, 'provision', 'owner-lifecycle-test-key', 0),
      /owner_proof_key_provision_precondition_conflict/,
    );
    const finalRevoked = await administerTestKey(registry, 'revoke', 'owner-lifecycle-test-key-next', 1);
    assert.equal(finalRevoked.state, 'revoked');

    directory.close();
    reopened = openNativeReceiptStoreDirectory(addon, root);
    const restarted = new NativeOwnerProofKeyRegistry(
      reopened, new NativeStoreTransactionCoordinator(reopened), () => 1_900_000_000_100,
    );
    assert.equal(restarted.state('owner-lifecycle-test-key'), 'revoked');
    assert.equal(restarted.state('owner-lifecycle-test-key-next'), 'revoked');
    assert.throws(() => restarted.assertCanVerify('owner-lifecycle-test-key'), /owner_proof_verification_key_not_trusted/);
    assert.equal(reopened.list().some((name) => name.includes('private-key')), false);
  } finally {
    try { directory.close(); } catch {}
    try { reopened?.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('Owner-proof key revocation invalidates a previously captured effect precondition under the transaction lock', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-key-precondition-'));
  const addon = loadNativeReceiptDescriptorAddon();
  const directory = openNativeReceiptStoreDirectory(addon, root);
  try {
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    const registry = new NativeOwnerProofKeyRegistry(directory, coordinator, () => 1_900_000_000_000);
    await administerTestKey(registry, 'provision', 'owner-precondition-key', 0);
    const stale = registry.transactionPrecondition('owner-precondition-key');
    await administerTestKey(registry, 'revoke', 'owner-precondition-key', 1);
    assert.throws(() => coordinator.commit([{
      name: 'protected-effect.json',
      bytes: Buffer.from('must-not-publish'),
      expectedCurrentSha256: null,
    }], [stale]), /Transaction assertion precondition failed/);
    assert.equal(directory.list().includes('protected-effect.json'), false,
      'a stale active-key snapshot must not publish an effect after revocation');
    assert.throws(() => registry.assertCanVerify('owner-precondition-key'),
      /owner_proof_verification_key_not_trusted/);
  } finally {
    directory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('v3 Owner-proof reservation, issuance and consumption survive a fresh descriptor reopen', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-v3-ledger-reopen-'));
  const addon = loadNativeReceiptDescriptorAddon();
  const directory = openNativeReceiptStoreDirectory(addon, root);
  let reopened: ReturnType<typeof openNativeReceiptStoreDirectory> | undefined;
  try {
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    const registry = new NativeOwnerProofKeyRegistry(directory, coordinator);
    await administerTestKey(registry, 'provision', signer.keyId, 0);
    const auth = authorization({
      authorizationId: 'authz-v3-reopen',
      nonce: 'nonce-v3-reopen',
      issuedAtMs: Date.now(),
      expiresAtMs: Date.now() + 30_000,
    });
    const canonical = canonicalizeOwnerProofTargetSet([
      { name: 'reopen-target.json', expectedCurrentSha256: null, bytes: Buffer.from('reopen-result') },
    ]);
    const capability = await issueOwnerProofTargetSetCapabilityV3(signer, auth, 3, canonical, registry);
    const ledger = new NativeOwnerProofTargetSetV3Ledger(
      directory, coordinator, signer, registry, () => auth.issuedAtMs + 1,
    );
    assert.equal(await ledger.reserveAndIssue(capability), 'recorded');
    assert.equal(await ledger.consume(capability, auth), 'consumed');
    directory.close();

    reopened = openNativeReceiptStoreDirectory(addon, root);
    const restartedCoordinator = new NativeStoreTransactionCoordinator(reopened);
    const restartedRegistry = new NativeOwnerProofKeyRegistry(reopened, restartedCoordinator);
    const restartedLedger = new NativeOwnerProofTargetSetV3Ledger(
      reopened, restartedCoordinator, signer, restartedRegistry, () => auth.issuedAtMs + 2,
    );
    assert.doesNotThrow(() => restartedLedger.assertConsumed(capability.payloadSha256, auth.authorizationId));
    assert.equal(await restartedLedger.consume(capability, auth), 'already_consumed');
  } finally {
    try { directory.close(); } catch {}
    try { reopened?.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('v3 Owner-proof ledger recovers reservation and consumption after durable-intent crash boundaries', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-proof-v3-crash-recovery-'));
  const addon = loadNativeReceiptDescriptorAddon();
  let directory = openNativeReceiptStoreDirectory(addon, root);
  try {
    const setupCoordinator = new NativeStoreTransactionCoordinator(directory);
    const setupRegistry = new NativeOwnerProofKeyRegistry(directory, setupCoordinator);
    await administerTestKey(setupRegistry, 'provision', signer.keyId, 0);
    const auth = authorization({
      authorizationId: 'authz-v3-crash',
      nonce: 'nonce-v3-crash',
      issuedAtMs: Date.now(),
      expiresAtMs: Date.now() + 60_000,
    });
    const canonical = canonicalizeOwnerProofTargetSet([
      { name: 'crash-target.json', expectedCurrentSha256: null, bytes: Buffer.from('crash-result') },
    ]);
    const capability = await issueOwnerProofTargetSetCapabilityV3(
      signer, auth, 3, canonical, setupRegistry,
    );

    const reservationCrashCoordinator = new NativeStoreTransactionCoordinator(
      directory,
      (phase) => { if (phase === 'after_intent_durable') throw new Error('simulated-reservation-process-crash'); },
    );
    const reservationCrashRegistry = new NativeOwnerProofKeyRegistry(directory, reservationCrashCoordinator);
    const reservationCrashLedger = new NativeOwnerProofTargetSetV3Ledger(
      directory, reservationCrashCoordinator, signer, reservationCrashRegistry, () => auth.issuedAtMs + 1,
    );
    await assert.rejects(reservationCrashLedger.reserveAndIssue(capability), /simulated-reservation-process-crash/);

    directory.close();
    directory = openNativeReceiptStoreDirectory(addon, root);
    const recoveredCoordinator = new NativeStoreTransactionCoordinator(directory);
    const recoveredRegistry = new NativeOwnerProofKeyRegistry(directory, recoveredCoordinator);
    const recoveredLedger = new NativeOwnerProofTargetSetV3Ledger(
      directory, recoveredCoordinator, signer, recoveredRegistry, () => auth.issuedAtMs + 2,
    );
    assert.equal(await recoveredLedger.reserveAndIssue(capability), 'already_recorded');

    const consumeCrashCoordinator = new NativeStoreTransactionCoordinator(
      directory,
      (phase) => { if (phase === 'after_target_published') throw new Error('simulated-consume-process-crash'); },
    );
    const consumeCrashRegistry = new NativeOwnerProofKeyRegistry(directory, consumeCrashCoordinator);
    const consumeCrashLedger = new NativeOwnerProofTargetSetV3Ledger(
      directory, consumeCrashCoordinator, signer, consumeCrashRegistry, () => auth.issuedAtMs + 3,
    );
    await assert.rejects(consumeCrashLedger.consume(capability, auth), /simulated-consume-process-crash/);

    directory.close();
    directory = openNativeReceiptStoreDirectory(addon, root);
    const finalCoordinator = new NativeStoreTransactionCoordinator(directory);
    const finalRegistry = new NativeOwnerProofKeyRegistry(directory, finalCoordinator);
    const finalLedger = new NativeOwnerProofTargetSetV3Ledger(
      directory, finalCoordinator, signer, finalRegistry, () => auth.issuedAtMs + 4,
    );
    assert.equal(await finalLedger.consume(capability, auth), 'already_consumed');
    assert.doesNotThrow(() => finalLedger.assertConsumed(capability.payloadSha256, auth.authorizationId));
  } finally {
    try { directory.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('v3 protected target and atomic receipt recover across every coordinator crash boundary', async () => {
  const boundaries: Array<{ phase: string; index?: number }> = [
    { phase: 'after_intent_durable' },
    { phase: 'after_target_published', index: 0 },
    { phase: 'after_targets_synced' },
    { phase: 'after_journal_unlinked_before_sync' },
    { phase: 'after_journal_removed' },
  ];

  for (const [caseIndex, boundary] of boundaries.entries()) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `re-owner-proof-v3-effect-boundary-${caseIndex}-`));
    const addon = loadNativeReceiptDescriptorAddon();
    let directory = openNativeReceiptStoreDirectory(addon, root);
    try {
      const setupCoordinator = new NativeStoreTransactionCoordinator(directory);
      const registry = new NativeOwnerProofKeyRegistry(directory, setupCoordinator);
      await administerTestKey(registry, 'provision', signer.keyId, 0);
      const auth = authorization({
        authorizationId: `authz-v3-boundary-${caseIndex}`,
        nonce: `nonce-v3-boundary-${caseIndex}`,
        issuedAtMs: Date.now(),
        expiresAtMs: Date.now() + 60_000,
      });
      const canonical = canonicalizeOwnerProofTargetSet([
        {
          name: 'protected-target.json',
          expectedCurrentSha256: null,
          bytes: Buffer.from(`protected-result-${caseIndex}`),
        },
      ]);
      const capability = await issueOwnerProofTargetSetCapabilityV3(
        signer, auth, 3, canonical, registry,
      );
      const ledger = new NativeOwnerProofTargetSetV3Ledger(
        directory, setupCoordinator, signer, registry, () => auth.issuedAtMs + 1,
      );
      assert.equal(await ledger.reserveAndIssue(capability), 'recorded');
      assert.equal(await ledger.consume(capability, auth), 'consumed');

      const crashingCoordinator = new NativeStoreTransactionCoordinator(directory, (phase, index) => {
        if (phase === boundary.phase &&
            (boundary.index === undefined || index === boundary.index)) {
          throw new Error(`simulated-v3-effect-crash:${boundary.phase}:${caseIndex}`);
        }
      });
      const readRecord = (name: string): Buffer | null => {
        const metadata = directory.listEntries().find((entry) => entry.name === name);
        if (!metadata) return null;
        if (metadata.type !== 'file') throw new Error('test_record_type_mismatch');
        const file = directory.openReadArchive(name, metadata);
        try {
          const chunks: Buffer[] = [];
          for (;;) {
            const chunk = file.read(8192);
            if (!chunk.length) break;
            chunks.push(chunk);
          }
          directory.assertArchiveEntryIdentity(name, file);
          file.assertUnchanged();
          return Buffer.concat(chunks);
        } finally {
          file.close();
        }
      };

      await assert.rejects(
        commitOwnerProofTargetSetV3({
          signer,
          coordinator: crashingCoordinator,
          capability,
          authorization: auth,
          canonical,
          keyRegistry: registry,
          effectId: `effect-v3-boundary-${caseIndex}`,
          ledger,
          readRecord,
          now: () => auth.issuedAtMs + 2,
        }),
        new RegExp(`simulated-v3-effect-crash:${boundary.phase}:${caseIndex}`),
      );

      directory.close();
      directory = openNativeReceiptStoreDirectory(addon, root);
      const recoveryCoordinator = new NativeStoreTransactionCoordinator(directory);
      recoveryCoordinator.recover();

      const target = fs.readFileSync(path.join(root, 'protected-target.json'));
      assert.deepEqual(target, Buffer.from(`protected-result-${caseIndex}`),
        `recovery must preserve the complete target for ${boundary.phase}`);
      const receiptName = `.owner-proof-${createHash('sha256').update(auth.authorizationId).digest('hex')}.receipt`;
      assert.equal(directory.list().includes(receiptName), true,
        `recovery must preserve the atomic proof receipt for ${boundary.phase}`);
    } finally {
      try { directory.close(); } catch {}
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});
