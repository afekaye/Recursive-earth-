import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import type { OwnerProofSigner } from './ownerProofLifecycle.ts';

const SAFE_KEY_ID = /^[A-Za-z0-9._:-]{1,160}$/;
const PEM_PRIVATE = /-----BEGIN PRIVATE KEY-----[\\s\\S]+-----END PRIVATE KEY-----/;
const PEM_PUBLIC = /-----BEGIN PUBLIC KEY-----[\\s\\S]+-----END PUBLIC KEY-----/;

export interface OwnerProofSecretProvider {
  /** Returns the currently authorized signing key ID; it never provisions or registers it. */
  getActiveKeyId(): Promise<string | null>;
  /** Reads private key material from a secret manager. Null means unavailable. */
  getPrivateKeyPem(keyId: string): Promise<string | null>;
  /** Reads retained public verification material, including retired keys. */
  getPublicKeyPem(keyId: string): Promise<string | null>;
}

/**
 * Secret-manager adapter backed by deployment-injected environment secrets.
 * No key is generated, enrolled, or registered by this class.
 *
 * Required variables:
 * - RE_OWNER_PROOF_ACTIVE_KEY_ID
 * - RE_OWNER_PROOF_PRIVATE_KEYS_JSON (keyId -> PKCS#8 PEM; secret)
 * - RE_OWNER_PROOF_PUBLIC_KEYS_JSON (keyId -> SPKI PEM; public verification material)
 *
 * The private-key map must be supplied by the deployment's secret manager.
 * Never commit these values or expose them to browser code/logs.
 */
export class EnvironmentOwnerProofSecretProvider implements OwnerProofSecretProvider {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  async getActiveKeyId(): Promise<string | null> {
    const id = this.env.RE_OWNER_PROOF_ACTIVE_KEY_ID?.trim();
    return id && SAFE_KEY_ID.test(id) ? id : null;
  }

  private parseMap(name: string): Record<string, string> {
    const raw = this.env[name];
    if (!raw) return {};
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { throw new Error('owner_proof_secret_map_invalid'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('owner_proof_secret_map_invalid');
    }
    const result: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const [key, value] of Object.entries(parsed)) {
      if (!SAFE_KEY_ID.test(key) || typeof value !== 'string' || !value.trim()) {
        throw new Error('owner_proof_secret_map_invalid');
      }
      result[key] = value;
    }
    return result;
  }

  async getPrivateKeyPem(keyId: string): Promise<string | null> {
    if (!SAFE_KEY_ID.test(keyId)) return null;
    return this.parseMap('RE_OWNER_PROOF_PRIVATE_KEYS_JSON')[keyId] ?? null;
  }

  async getPublicKeyPem(keyId: string): Promise<string | null> {
    if (!SAFE_KEY_ID.test(keyId)) return null;
    return this.parseMap('RE_OWNER_PROOF_PUBLIC_KEYS_JSON')[keyId] ?? null;
  }
}

function requireEd25519Private(pem: string): KeyObject {
  if (!PEM_PRIVATE.test(pem)) throw new Error('owner_proof_private_key_unavailable_or_invalid');
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('owner_proof_signing_key_algorithm_invalid');
  return key;
}

function requireEd25519Public(pem: string): KeyObject {
  if (!PEM_PUBLIC.test(pem)) throw new Error('owner_proof_public_key_unavailable_or_invalid');
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('owner_proof_verification_key_algorithm_invalid');
  return key;
}

/**
 * Production OwnerProofSigner backed exclusively by a secret provider.
 * The configured active ID is pinned at construction and rechecked on every
 * signature. Verification accepts only public keys retained by the provider.
 */
export class SecretBackedOwnerProofSigner implements OwnerProofSigner {
  readonly keyId: string;

  private constructor(keyId: string, private readonly secrets: OwnerProofSecretProvider) {
    this.keyId = keyId;
  }

  static async loadActive(secrets: OwnerProofSecretProvider): Promise<SecretBackedOwnerProofSigner> {
    const keyId = await secrets.getActiveKeyId();
    if (!keyId || !SAFE_KEY_ID.test(keyId)) throw new Error('owner_proof_active_key_not_configured');
    const privatePem = await secrets.getPrivateKeyPem(keyId);
    const publicPem = await secrets.getPublicKeyPem(keyId);
    if (!privatePem || !publicPem) throw new Error('owner_proof_active_key_material_incomplete');
    const privateKey = requireEd25519Private(privatePem);
    const publicKey = requireEd25519Public(publicPem);
    const derived = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
    const configured = publicKey.export({ type: 'spki', format: 'der' });
    if (!derived.equals(configured)) throw new Error('owner_proof_active_key_pair_mismatch');
    return new SecretBackedOwnerProofSigner(keyId, secrets);
  }

  async sign(payload: Buffer): Promise<Buffer> {
    const active = await this.secrets.getActiveKeyId();
    if (active !== this.keyId) throw new Error('owner_proof_active_key_rotated');
    const pem = await this.secrets.getPrivateKeyPem(this.keyId);
    if (!pem) throw new Error('owner_proof_private_key_unavailable');
    const key = requireEd25519Private(pem);
    if (await this.secrets.getActiveKeyId() !== this.keyId) {
      throw new Error('owner_proof_active_key_rotated');
    }
    return sign(null, payload, key);
  }

  async verify(payload: Buffer, signature: Buffer, keyId: string): Promise<boolean> {
    if (!SAFE_KEY_ID.test(keyId) || !Buffer.isBuffer(signature) || signature.length !== 64) return false;
    const pem = await this.secrets.getPublicKeyPem(keyId);
    if (!pem) return false;
    try { return verify(null, payload, requireEd25519Public(pem), signature); }
    catch { return false; }
  }
}
