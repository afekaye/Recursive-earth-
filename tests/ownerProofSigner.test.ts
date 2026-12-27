import assert from 'node:assert/strict';
import test from 'node:test';
import { createEnvironmentOwnerProofSigner } from '../server/receiptArchive/ownerProofSigner.ts';

const oldKey = Buffer.alloc(32, 0x31).toString('base64');
const activeKey = Buffer.alloc(32, 0x72).toString('base64');

test('Owner proof signer signs with active key and verifies retained rotation keys', async () => {
  const signer = createEnvironmentOwnerProofSigner({
    RE_OWNER_PROOF_HMAC_KEYRING: JSON.stringify({
      'owner-proof-2026-01': oldKey,
      'owner-proof-2026-12': activeKey,
    }),
    RE_OWNER_PROOF_ACTIVE_KEY_ID: 'owner-proof-2026-12',
  });
  const payload = Buffer.from('restore authorization payload');
  const signature = await signer.sign(payload);
  assert.equal(signer.keyId, 'owner-proof-2026-12');
  assert.equal(signer.verify(payload, signature, signer.keyId), true);

  const oldSigner = createEnvironmentOwnerProofSigner({
    RE_OWNER_PROOF_HMAC_KEYRING: JSON.stringify({ 'owner-proof-2026-01': oldKey }),
    RE_OWNER_PROOF_ACTIVE_KEY_ID: 'owner-proof-2026-01',
  });
  const oldSignature = await oldSigner.sign(payload);
  assert.equal(signer.verify(payload, oldSignature, 'owner-proof-2026-01'), true);
  assert.equal(signer.verify(Buffer.from('different payload'), signature, signer.keyId), false);
  assert.equal(signer.verify(payload, signature, 'unknown-key'), false);
});

test('Owner proof signer fails closed on missing, malformed, weak or incomplete keyrings', () => {
  assert.throws(() => createEnvironmentOwnerProofSigner({}), /owner_proof_keyring_unavailable/);
  assert.throws(() => createEnvironmentOwnerProofSigner({
    RE_OWNER_PROOF_HMAC_KEYRING: '{',
    RE_OWNER_PROOF_ACTIVE_KEY_ID: 'owner-proof-2026-12',
  }), /owner_proof_keyring_invalid/);
  assert.throws(() => createEnvironmentOwnerProofSigner({
    RE_OWNER_PROOF_HMAC_KEYRING: JSON.stringify({ 'owner-proof-2026-12': Buffer.alloc(16, 1).toString('base64') }),
    RE_OWNER_PROOF_ACTIVE_KEY_ID: 'owner-proof-2026-12',
  }), /owner_proof_key_material_invalid/);
  assert.throws(() => createEnvironmentOwnerProofSigner({
    RE_OWNER_PROOF_HMAC_KEYRING: JSON.stringify({ 'owner-proof-2026-12': activeKey }),
    RE_OWNER_PROOF_ACTIVE_KEY_ID: 'missing-key',
  }), /owner_proof_active_key_missing/);
});
