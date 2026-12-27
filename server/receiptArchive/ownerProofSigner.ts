import { createHmac, timingSafeEqual } from 'node:crypto';
import type { OwnerProofSigner } from './ownerProofLifecycle.ts';

const SAFE_KEY_ID = /^[A-Za-z0-9._:-]{1,160}$/;
const MIN_KEY_BYTES = 32;

/**
 * Build an HMAC signer from a secret-backed environment keyring.
 *
 * RE_OWNER_PROOF_HMAC_KEYRING is a JSON object mapping immutable key IDs to
 * canonical base64-encoded keys. RE_OWNER_PROOF_ACTIVE_KEY_ID selects the key
 * used for new proofs. Retain old key IDs in the keyring during rotation so
 * already-issued proofs remain verifiable. Secret values are never logged or
 * returned by this module.
 */
export function createEnvironmentOwnerProofSigner(
  env: Record<string, string | undefined> = process.env,
): OwnerProofSigner {
  const rawKeyring = env.RE_OWNER_PROOF_HMAC_KEYRING;
  const activeKeyId = env.RE_OWNER_PROOF_ACTIVE_KEY_ID;
  if (typeof rawKeyring !== 'string' || rawKeyring.length === 0 ||
      typeof activeKeyId !== 'string' || !SAFE_KEY_ID.test(activeKeyId)) {
    throw new Error('owner_proof_keyring_unavailable');
  }

  let parsed: unknown;
  try { parsed = JSON.parse(rawKeyring); }
  catch { throw new Error('owner_proof_keyring_invalid'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      Object.getPrototypeOf(parsed) !== Object.prototype) {
    throw new Error('owner_proof_keyring_invalid');
  }

  const keys = new Map<string, Buffer>();
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length < 1 || entries.length > 8) throw new Error('owner_proof_keyring_invalid');
  for (const [keyId, encoded] of entries) {
    if (!SAFE_KEY_ID.test(keyId) || typeof encoded !== 'string' || encoded.length > 1024) {
      throw new Error('owner_proof_keyring_invalid');
    }
    const key = Buffer.from(encoded, 'base64');
    if (key.length < MIN_KEY_BYTES || key.toString('base64') !== encoded) {
      throw new Error('owner_proof_key_material_invalid');
    }
    keys.set(keyId, key);
  }
  const activeKey = keys.get(activeKeyId);
  if (!activeKey) throw new Error('owner_proof_active_key_missing');

  return Object.freeze({
    keyId: activeKeyId,
    sign(payload: Buffer): Buffer {
      return createHmac('sha256', activeKey).update(payload).digest();
    },
    verify(payload: Buffer, signature: Buffer, keyId: string): boolean {
      const key = keys.get(keyId);
      if (!key || !Buffer.isBuffer(signature) || signature.length !== 32) return false;
      const expected = createHmac('sha256', key).update(payload).digest();
      return timingSafeEqual(expected, signature);
    },
  });
}
