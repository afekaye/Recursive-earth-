import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import {
  SecretBackedOwnerProofSigner,
  type OwnerProofSecretProvider,
} from '../server/receiptArchive/secretBackedOwnerProofSigner.ts';

test('secret-backed OwnerProofSigner signs and verifies with Ed25519 secrets resolved by reference', async () => {
  const pair = generateKeyPairSync('ed25519');
  const secrets = new Map<string, string>([
    ['owner.sign.private.v1', pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()],
    ['owner.sign.public.v1', pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()],
  ]);
  const provider: OwnerProofSecretProvider = { getSecret: (ref) => secrets.get(ref) ?? null };
  const signer = new SecretBackedOwnerProofSigner('owner-key-v1', [{
    keyId: 'owner-key-v1',
    privateKeySecretRef: 'owner.sign.private.v1',
    publicKeySecretRef: 'owner.sign.public.v1',
  }], provider);
  const payload = Buffer.from('owner-authorized-payload');
  const signature = await signer.sign(payload);
  assert.equal(await signer.verify(payload, signature, signer.keyId), true);
  assert.equal(await signer.verify(Buffer.from('different-payload'), signature, signer.keyId), false);
  await assert.doesNotReject(() => signer.assertActiveKeyPairMatches());
});

test('secret-backed signer fails closed for missing, malformed, mismatched and unsupported key material', async () => {
  const pair = generateKeyPairSync('ed25519');
  const other = generateKeyPairSync('ed25519');
  const values = new Map<string, string>([
    ['private', pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()],
    ['public', other.publicKey.export({ type: 'spki', format: 'pem' }).toString()],
    ['bad', 'not-a-private-key'],
  ]);
  const provider: OwnerProofSecretProvider = { getSecret: (ref) => values.get(ref) ?? null };
  const signer = new SecretBackedOwnerProofSigner('owner-key-v1', [{
    keyId: 'owner-key-v1', privateKeySecretRef: 'private', publicKeySecretRef: 'public',
  }], provider);
  const signature = await signer.sign(Buffer.from('payload'));
  await assert.rejects(signer.assertActiveKeyPairMatches(), /owner_proof_active_key_pair_mismatch/);
  await assert.rejects(signer.verify(Buffer.from('payload'), signature, 'unknown-key'), /never/);
  const missing = new SecretBackedOwnerProofSigner('owner-key-v2', [{
    keyId: 'owner-key-v2', privateKeySecretRef: 'missing', publicKeySecretRef: 'public',
  }], provider);
  await assert.rejects(missing.sign(Buffer.from('payload')), /owner_proof_private_key_secret_unavailable/);
  const malformed = new SecretBackedOwnerProofSigner('owner-key-v3', [{
    keyId: 'owner-key-v3', privateKeySecretRef: 'bad', publicKeySecretRef: 'public',
  }], provider);
  await assert.rejects(malformed.sign(Buffer.from('payload')), /owner_proof_private_key_invalid/);
});

test('secret-backed signer rejects unsafe references and duplicate key identifiers', () => {
  const provider: OwnerProofSecretProvider = { getSecret: () => null };
  assert.throws(() => new SecretBackedOwnerProofSigner('owner-key-v1', [{
    keyId: 'owner-key-v1', privateKeySecretRef: '../private', publicKeySecretRef: 'public',
  }], provider), /owner_proof_signer_key_reference_invalid/);
  assert.throws(() => new SecretBackedOwnerProofSigner('owner-key-v1', [
    { keyId: 'owner-key-v1', privateKeySecretRef: 'private', publicKeySecretRef: 'public' },
    { keyId: 'owner-key-v1', publicKeySecretRef: 'public-old' },
  ], provider), /owner_proof_signer_key_reference_invalid/);
});
