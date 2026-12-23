import {
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from 'node:crypto';
import type { OwnerProofSigner } from './ownerProofLifecycle.ts';

const SAFE_KEY_ID = /^[A-Za-z0-9._:-]{1,160}$/;
const MAX_KEY_MATERIAL_CHARS = 64 * 1024;

function assertEd25519PublicKey(key: KeyObject, label: string): KeyObject {
  if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519') {
    throw new Error(`owner_proof_${label}_must_be_ed25519`);
  }
  return key;
}

/**
 * Load an Ed25519 signer from process secrets. Private material is never
 * returned, logged, serialized, or stored in the proof ledger. Historical
 * public keys remain available for verification across key rotation.
 *
 * Missing configuration returns null so callers can fail closed with a
 * service-unavailable response instead of silently falling back to unsigned
 * proofs. Partial or malformed configuration is a startup/configuration error.
 */
export function loadOwnerProofSignerFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): OwnerProofSigner | null {
  const keyId = env.RE_OWNER_PROOF_KEY_ID?.trim() || '';
  const privatePem = env.RE_OWNER_PROOF_PRIVATE_KEY_PEM || '';
  const publicKeysJson = env.RE_OWNER_PROOF_PUBLIC_KEYS_JSON || '';

  if (!keyId && !privatePem && !publicKeysJson) return null;
  if (!SAFE_KEY_ID.test(keyId) || !privatePem.trim()) {
    throw new Error('owner_proof_signer_configuration_incomplete');
  }
  if (privatePem.length > MAX_KEY_MATERIAL_CHARS || publicKeysJson.length > MAX_KEY_MATERIAL_CHARS) {
    throw new Error('owner_proof_signer_key_material_too_large');
  }

  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey(privatePem);
  } catch {
    throw new Error('owner_proof_private_key_invalid');
  }
  if (privateKey.type !== 'private' || privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('owner_proof_private_key_must_be_ed25519');
  }

  const currentPublicKey = createPublicKey(privateKey);
  const verificationKeys = new Map<string, KeyObject>();
  if (publicKeysJson.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(publicKeysJson);
    } catch {
      throw new Error('owner_proof_public_key_set_invalid_json');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('owner_proof_public_key_set_invalid');
    }
    for (const [id, pem] of Object.entries(parsed as Record<string, unknown>)) {
      if (!SAFE_KEY_ID.test(id) || typeof pem !== 'string' || !pem.trim()) {
        throw new Error('owner_proof_public_key_entry_invalid');
      }
      let key: KeyObject;
      try {
        key = assertEd25519PublicKey(createPublicKey(pem), 'verification_key');
      } catch {
        throw new Error('owner_proof_public_key_entry_invalid');
      }
      verificationKeys.set(id, key);
    }
  }

  const existingCurrent = verificationKeys.get(keyId);
  if (existingCurrent) {
    const configuredDer = existingCurrent.export({ type: 'spki', format: 'der' });
    const derivedDer = currentPublicKey.export({ type: 'spki', format: 'der' });
    if (!configuredDer.equals(derivedDer)) {
      throw new Error('owner_proof_current_public_key_does_not_match_private_key');
    }
  }
  verificationKeys.set(keyId, currentPublicKey);

  return Object.freeze({
    keyId,
    sign(payload: Buffer): Buffer {
      if (!Buffer.isBuffer(payload) || payload.length === 0) {
        throw new Error('owner_proof_signing_payload_invalid');
      }
      return cryptoSign(null, payload, privateKey);
    },
    verify(payload: Buffer, signature: Buffer, issuedKeyId: string): boolean {
      if (!Buffer.isBuffer(payload) || !Buffer.isBuffer(signature) ||
          signature.length === 0 || !SAFE_KEY_ID.test(issuedKeyId)) return false;
      const publicKey = verificationKeys.get(issuedKeyId);
      if (!publicKey) return false;
      try {
        return cryptoVerify(null, payload, publicKey, signature);
      } catch {
        return false;
      }
    },
  });
}
