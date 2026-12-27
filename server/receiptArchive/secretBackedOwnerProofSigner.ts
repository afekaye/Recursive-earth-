import { createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify, type KeyObject } from 'node:crypto';
import type { OwnerProofSigner } from './ownerProofLifecycle.ts';

const SAFE_KEY_ID = /^[A-Za-z0-9._:-]{1,160}$/;
const SAFE_SECRET_REF = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;

export interface OwnerProofSecretProvider {
  /** Resolve a secret by reference. Implementations must never log or persist returned values. */
  getSecret(reference: string): string | null | Promise<string | null>;
}

export interface OwnerProofKeySecretReferences {
  readonly keyId: string;
  /** Private signing material reference; required only for the configured active key. */
  readonly privateKeySecretRef?: string;
  /** Public verification material reference; retained for active and retired keys. */
  readonly publicKeySecretRef: string;
}

/** Environment-backed secret adapter. The reference is an environment-variable NAME, never a key value. */
export class EnvironmentOwnerProofSecretProvider implements OwnerProofSecretProvider {
  constructor(private readonly environment: Readonly<Record<string, string | undefined>> = process.env) {}

  getSecret(reference: string): string | null {
    if (typeof reference !== 'string' || !/^[A-Z][A-Z0-9_]{2,127}$/.test(reference)) {
      throw new Error('owner_proof_secret_reference_invalid');
    }
    const value = this.environment[reference];
    return typeof value === 'string' && value.length > 0 ? value : null;
  }
}

/**
 * Ed25519 OwnerProofSigner backed by an injected secret provider.
 * Private keys are fetched only for signing and are never written to disk,
 * returned from this object, or included in diagnostics. Public verification
 * keys are resolved by key ID so retired keys can verify existing proofs.
 *
 * This adapter does not provision, register, rotate, or activate keys. Those
 * actions require the separate Owner-authorized durable lifecycle.
 */
export class SecretBackedOwnerProofSigner implements OwnerProofSigner {
  readonly keyId: string;
  private readonly references: ReadonlyMap<string, OwnerProofKeySecretReferences>;

  constructor(
    activeKeyId: string,
    references: readonly OwnerProofKeySecretReferences[],
    private readonly secrets: OwnerProofSecretProvider,
  ) {
    if (typeof activeKeyId !== 'string' || !SAFE_KEY_ID.test(activeKeyId) || !Array.isArray(references) || references.length === 0) {
      throw new Error('owner_proof_signer_configuration_invalid');
    }
    const map = new Map<string, OwnerProofKeySecretReferences>();
    for (const entry of references) {
      if (!entry || typeof entry.keyId !== 'string' || !SAFE_KEY_ID.test(entry.keyId) ||
          typeof entry.publicKeySecretRef !== 'string' || !SAFE_SECRET_REF.test(entry.publicKeySecretRef) ||
          (entry.privateKeySecretRef !== undefined &&
            (typeof entry.privateKeySecretRef !== 'string' || !SAFE_SECRET_REF.test(entry.privateKeySecretRef))) ||
          map.has(entry.keyId)) {
        throw new Error('owner_proof_signer_key_reference_invalid');
      }
      map.set(entry.keyId, Object.freeze({ ...entry }));
    }
    const active = map.get(activeKeyId);
    if (!active?.privateKeySecretRef) {
      throw new Error('owner_proof_active_private_key_reference_missing');
    }
    this.keyId = activeKeyId;
    this.references = map;
  }

  private async resolveSecret(reference: string, kind: 'private' | 'public'): Promise<string> {
    let value: string | null;
    try { value = await this.secrets.getSecret(reference); }
    catch { throw new Error(`owner_proof_${kind}_key_secret_unavailable`); }
    if (typeof value !== 'string' || value.length === 0) {
      throw new Error(`owner_proof_${kind}_key_secret_unavailable`);
    }
    return value;
  }

  async sign(payload: Buffer): Promise<Buffer> {
    if (!Buffer.isBuffer(payload)) throw new Error('owner_proof_signing_payload_invalid');
    const reference = this.references.get(this.keyId)?.privateKeySecretRef;
    if (!reference) throw new Error('owner_proof_active_private_key_reference_missing');
    const pem = await this.resolveSecret(reference, 'private');
    let key: KeyObject;
    try { key = createPrivateKey(pem); }
    catch { throw new Error('owner_proof_private_key_invalid'); }
    if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519') {
      throw new Error('owner_proof_private_key_algorithm_unsupported');
    }
    return cryptoSign(null, payload, key);
  }

  async verify(payload: Buffer, signature: Buffer, keyId: string): Promise<boolean> {
    if (!Buffer.isBuffer(payload) || !Buffer.isBuffer(signature) || signature.length < 1 || signature.length > 4096 ||
        typeof keyId !== 'string' || !SAFE_KEY_ID.test(keyId)) return false;
    const reference = this.references.get(keyId)?.publicKeySecretRef;
    if (!reference) return false;
    const pem = await this.resolveSecret(reference, 'public');
    let key: KeyObject;
    try { key = createPublicKey(pem); }
    catch { throw new Error('owner_proof_public_key_invalid'); }
    if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519') {
      throw new Error('owner_proof_public_key_algorithm_unsupported');
    }
    return cryptoVerify(null, payload, key, signature);
  }

  /** Validate that the configured private/public secrets form the same Ed25519 key pair. */
  async assertActiveKeyPairMatches(): Promise<void> {
    const challenge = Buffer.from('recursive-earth:owner-proof-key-pair-check:v1', 'utf8');
    const signature = await this.sign(challenge);
    if (!(await this.verify(challenge, signature, this.keyId))) {
      throw new Error('owner_proof_active_key_pair_mismatch');
    }
  }
}
