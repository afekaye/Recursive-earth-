import crypto from 'node:crypto';

export interface AppStateEncryptedEnvelope {
  version: 1;
  algorithm: 'A256GCM';
  key_id: string;
  nonce: string;
  ciphertext: string;
  tag: string;
}

export interface EncryptedAppState {
  envelope: AppStateEncryptedEnvelope;
  sha256: string;
}

export const MAX_APP_STATE_PLAINTEXT_BYTES = 5 * 1024 * 1024;
export const MAX_APP_STATE_ENVELOPE_BYTES = 8 * 1024 * 1024;

export interface AppStateEncryptionConfig {
  key: Buffer;
  keyId: string;
}

export function loadAppStateEncryptionConfig(
  env: NodeJS.ProcessEnv = process.env
): AppStateEncryptionConfig {
  const rawKey = env.APP_STATE_ENCRYPTION_KEY_HEX?.trim();
  const keyId = env.APP_STATE_ENCRYPTION_KEY_ID?.trim();
  if (!rawKey || !keyId) {
    throw new Error('APP_STATE_ENCRYPTION_KEY_HEX and APP_STATE_ENCRYPTION_KEY_ID are required.');
  }
  if (!/^[0-9a-fA-F]{64}$/.test(rawKey)) {
    throw new Error('APP_STATE_ENCRYPTION_KEY_HEX must contain exactly 64 hexadecimal characters.');
  }
  assertKeyId(keyId);
  return { key: Buffer.from(rawKey, 'hex'), keyId };
}

const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;

function assertKey(key: Buffer): void {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error('Application-state encryption key must be exactly 32 bytes.');
  }
}

function assertKeyId(keyId: string): void {
  if (!KEY_ID_PATTERN.test(keyId)) {
    throw new Error('Application-state encryption key ID is invalid.');
  }
}

function canonicalEnvelopeJson(envelope: AppStateEncryptedEnvelope): string {
  return JSON.stringify({
    version: envelope.version,
    algorithm: envelope.algorithm,
    key_id: envelope.key_id,
    nonce: envelope.nonce,
    ciphertext: envelope.ciphertext,
    tag: envelope.tag,
  });
}

export function hashAppStateEnvelope(envelope: AppStateEncryptedEnvelope): string {
  return crypto.createHash('sha256').update(canonicalEnvelopeJson(envelope), 'utf8').digest('hex');
}

export function encryptAppState(
  plaintext: Buffer,
  key: Buffer,
  keyId: string
): EncryptedAppState {
  assertKey(key);
  assertKeyId(keyId);
  if (!Buffer.isBuffer(plaintext) || plaintext.length === 0 ||
      plaintext.length > MAX_APP_STATE_PLAINTEXT_BYTES) {
    throw new Error('Application-state plaintext size is outside the permitted range.');
  }

  const nonce = crypto.randomBytes(12);
  const aad = Buffer.from(`recursive-earth-app-state:v1:${keyId}`, 'utf8');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const envelope: AppStateEncryptedEnvelope = {
    version: 1,
    algorithm: 'A256GCM',
    key_id: keyId,
    nonce: nonce.toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
  };

  if (Buffer.byteLength(canonicalEnvelopeJson(envelope), 'utf8') > MAX_APP_STATE_ENVELOPE_BYTES) {
    throw new Error('Application-state encrypted envelope exceeds the storage limit.');
  }
  return { envelope, sha256: hashAppStateEnvelope(envelope) };
}

function decodeBase64Url(value: unknown, field: string, maxBytes: number): Buffer {
  if (typeof value !== 'string' || !BASE64URL_PATTERN.test(value) ||
      value.length > Math.ceil(maxBytes * 4 / 3) + 4) {
    throw new Error(`Application-state envelope ${field} is invalid.`);
  }
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length > maxBytes || decoded.toString('base64url') !== value) {
    throw new Error(`Application-state envelope ${field} is invalid.`);
  }
  return decoded;
}

function parseEnvelope(value: unknown): AppStateEncryptedEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Application-state envelope must be an object.');
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.version !== 1 || candidate.algorithm !== 'A256GCM' ||
      typeof candidate.key_id !== 'string' || !KEY_ID_PATTERN.test(candidate.key_id)) {
    throw new Error('Application-state envelope metadata is invalid.');
  }
  const nonce = decodeBase64Url(candidate.nonce, 'nonce', 12);
  const ciphertext = decodeBase64Url(candidate.ciphertext, 'ciphertext', MAX_APP_STATE_PLAINTEXT_BYTES);
  const tag = decodeBase64Url(candidate.tag, 'tag', 16);
  if (nonce.length !== 12 || tag.length !== 16 || ciphertext.length === 0) {
    throw new Error('Application-state envelope cryptographic fields are invalid.');
  }
  const envelope: AppStateEncryptedEnvelope = {
    version: 1,
    algorithm: 'A256GCM',
    key_id: candidate.key_id,
    nonce: nonce.toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
    tag: tag.toString('base64url'),
  };
  if (Buffer.byteLength(canonicalEnvelopeJson(envelope), 'utf8') > MAX_APP_STATE_ENVELOPE_BYTES) {
    throw new Error('Application-state encrypted envelope exceeds the storage limit.');
  }
  return envelope;
}

export function decryptAppState(
  value: unknown,
  key: Buffer,
  expectedSha256: string
): Buffer {
  assertKey(key);
  const envelope = parseEnvelope(value);
  if (!SHA256_PATTERN.test(expectedSha256)) {
    throw new Error('Application-state envelope digest is invalid.');
  }

  const actualDigest = Buffer.from(hashAppStateEnvelope(envelope), 'hex');
  const expectedDigest = Buffer.from(expectedSha256, 'hex');
  if (!crypto.timingSafeEqual(actualDigest, expectedDigest)) {
    throw new Error('Application-state envelope integrity check failed.');
  }

  const nonce = Buffer.from(envelope.nonce, 'base64url');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64url');
  const tag = Buffer.from(envelope.tag, 'base64url');
  const aad = Buffer.from(`recursive-earth-app-state:v1:${envelope.key_id}`, 'utf8');
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (plaintext.length === 0 || plaintext.length > MAX_APP_STATE_PLAINTEXT_BYTES) {
      throw new Error('Application-state plaintext size is outside the permitted range.');
    }
    return plaintext;
  } catch {
    throw new Error('Application-state decryption or authentication failed.');
  }
}
