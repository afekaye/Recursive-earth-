import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { loadOwnerProofSignerFromEnvironment } from '../server/receiptArchive/ownerProofSigner.ts';

function envFor(
  keyId: string,
  privateKey: string,
  publicKeys: Record<string, string> = {},
): NodeJS.ProcessEnv {
  return {
    RE_OWNER_PROOF_KEY_ID: keyId,
    RE_OWNER_PROOF_PRIVATE_KEY_PEM: privateKey,
    RE_OWNER_PROOF_PUBLIC_KEYS_JSON: JSON.stringify(publicKeys),
  };
}

test('production Owner proof signer uses Ed25519 and verifies its current key', async () => {
  const pair = generateKeyPairSync('ed25519');
  const privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const signer = loadOwnerProofSignerFromEnvironment(envFor('owner-key-v1', privatePem, {
    'owner-key-v1': publicPem,
  }));
  assert.ok(signer);
  const payload = Buffer.from('recursive-earth-owner-proof-v1');
  const signature = await signer.sign(payload);
  assert.equal(signer.verify(payload, signature, 'owner-key-v1'), true);
  assert.equal(signer.verify(Buffer.from('different'), signature, 'owner-key-v1'), false);
  assert.equal(signer.verify(payload, signature, 'unknown-key'), false);
});

test('production Owner proof signer retains historical public keys across rotation', async () => {
  const oldPair = generateKeyPairSync('ed25519');
  const nextPair = generateKeyPairSync('ed25519');
  const oldPrivate = oldPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const oldPublic = oldPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const nextPrivate = nextPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const oldPayload = Buffer.from('issued-under-old-key');
  const oldSignature = await loadOwnerProofSignerFromEnvironment(envFor('owner-key-v1', oldPrivate))!.sign(oldPayload);

  const rotated = loadOwnerProofSignerFromEnvironment(envFor('owner-key-v2', nextPrivate, {
    'owner-key-v1': oldPublic,
  }));
  assert.ok(rotated);
  assert.equal(rotated.verify(oldPayload, oldSignature, 'owner-key-v1'), true);
  const newSignature = await rotated.sign(Buffer.from('issued-under-new-key'));
  assert.equal(rotated.verify(Buffer.from('issued-under-new-key'), newSignature, 'owner-key-v2'), true);
});

test('production Owner proof signer fails closed on incomplete or mismatched key configuration', () => {
  assert.equal(loadOwnerProofSignerFromEnvironment({}), null);
  assert.throws(() => loadOwnerProofSignerFromEnvironment({
    RE_OWNER_PROOF_KEY_ID: 'owner-key-v1',
  }), /owner_proof_signer_configuration_incomplete/);

  const privatePair = generateKeyPairSync('ed25519');
  const differentPair = generateKeyPairSync('ed25519');
  assert.throws(() => loadOwnerProofSignerFromEnvironment(envFor(
    'owner-key-v1',
    privatePair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    {
      'owner-key-v1': differentPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    },
  )), /owner_proof_current_public_key_does_not_match_private_key/);
});
