import { sign as createSignature, verify as verifySignature, type KeyObject } from 'node:crypto';
import { types as utilTypes } from 'node:util';

export interface TrustedOfflineReceiptEnvelope {
  schema_version: 1;
  issuer_id: string;
  key_id: string;
  audience: string;
  receipt_id: string;
  owner_user_id: string;
  transaction_id: string;
  request_fingerprint: string;
  operation: string;
  endpoint: string;
  method: 'POST' | 'PATCH' | 'DELETE';
  status: 'committed';
  commit_revision: number;
  committed_at: string;
  signature: string;
}

export type TrustedOfflineReceiptPayload = Omit<TrustedOfflineReceiptEnvelope, 'signature'>;

export interface TrustedOfflineReceiptKey {
  issuer_id: string;
  public_key: KeyObject;
  revoked?: boolean;
}

export interface TrustedOfflineReceiptContext {
  actor_id: string;
  transaction_id: string;
  request_fingerprint: string;
  operation: string;
  endpoint: string;
  method: 'POST' | 'PATCH' | 'DELETE';
  audience: string;
}

export type TrustedOfflineReceiptVerification =
  | { ok: true; receipt: TrustedOfflineReceiptEnvelope }
  | {
      ok: false;
      reason:
        | 'malformed_receipt'
        | 'unknown_issuer_or_key'
        | 'receipt_not_found'
        | 'receipt_store_unavailable'
        | 'authoritative_record_mismatch'
        | 'request_binding_mismatch'
        | 'invalid_signature';
    };

const RECEIPT_KEYS = [
  'schema_version', 'issuer_id', 'key_id', 'audience', 'receipt_id',
  'owner_user_id', 'transaction_id', 'request_fingerprint', 'operation',
  'endpoint', 'method', 'status', 'commit_revision', 'committed_at', 'signature',
] as const;

/**
 * Deterministic binary signing input. A fixed ordered array avoids JSON object-key
 * ordering ambiguity; the algorithm is fixed to Ed25519 by the verifier.
 */
export function serializeOfflineReceiptForSignature(receipt: TrustedOfflineReceiptPayload): Buffer {
  return Buffer.from(JSON.stringify([
    receipt.schema_version,
    receipt.issuer_id,
    receipt.key_id,
    receipt.audience,
    receipt.receipt_id,
    receipt.owner_user_id,
    receipt.transaction_id,
    receipt.request_fingerprint,
    receipt.operation,
    receipt.endpoint,
    receipt.method,
    receipt.status,
    receipt.commit_revision,
    receipt.committed_at,
  ]), 'utf8');
}

function isPlainDataRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || utilTypes.isProxy(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== 'string')) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return keys.every((key) => {
    const descriptor = descriptors[key as string];
    return Boolean(descriptor && 'value' in descriptor && descriptor.enumerable);
  });
}

function isBoundedString(value: unknown, max = 256): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value;
}

function isValidEnvelope(value: unknown): value is TrustedOfflineReceiptEnvelope {
  try {
    if (!isPlainDataRecord(value)) return false;
    const keys = Reflect.ownKeys(value);
    if (keys.length !== RECEIPT_KEYS.length || RECEIPT_KEYS.some((key) => !Object.prototype.hasOwnProperty.call(value, key))) {
      return false;
    }
    if (
      value.schema_version !== 1 ||
      !isBoundedString(value.issuer_id, 128) ||
      !isBoundedString(value.key_id, 128) ||
      !isBoundedString(value.audience, 256) ||
      !isBoundedString(value.receipt_id, 200) ||
      !isBoundedString(value.owner_user_id, 200) ||
      !isBoundedString(value.transaction_id, 200) ||
      typeof value.request_fingerprint !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.request_fingerprint) ||
      typeof value.operation !== 'string' ||
      !/^[a-z][a-z0-9_.-]{0,63}$/.test(value.operation) ||
      typeof value.endpoint !== 'string' ||
      !/^\/api\/[a-zA-Z0-9/_-]{1,180}$/.test(value.endpoint) ||
      !['POST', 'PATCH', 'DELETE'].includes(String(value.method)) ||
      value.status !== 'committed' ||
      !Number.isSafeInteger(value.commit_revision) ||
      (value.commit_revision as number) < 0 ||
      typeof value.committed_at !== 'string' ||
      !Number.isFinite(Date.parse(value.committed_at)) ||
      new Date(value.committed_at).toISOString() !== value.committed_at ||
      typeof value.signature !== 'string' ||
      !/^[A-Za-z0-9_-]{86}$/.test(value.signature)
    ) return false;
    return true;
  } catch {
    return false;
  }
}

function payloadOf(receipt: TrustedOfflineReceiptEnvelope): TrustedOfflineReceiptPayload {
  return {
    schema_version: receipt.schema_version,
    issuer_id: receipt.issuer_id,
    key_id: receipt.key_id,
    audience: receipt.audience,
    receipt_id: receipt.receipt_id,
    owner_user_id: receipt.owner_user_id,
    transaction_id: receipt.transaction_id,
    request_fingerprint: receipt.request_fingerprint,
    operation: receipt.operation,
    endpoint: receipt.endpoint,
    method: receipt.method,
    status: receipt.status,
    commit_revision: receipt.commit_revision,
    committed_at: receipt.committed_at,
  };
}

function sameAuthoritativeReceipt(
  supplied: TrustedOfflineReceiptEnvelope,
  stored: TrustedOfflineReceiptEnvelope,
): boolean {
  return supplied.signature === stored.signature &&
    serializeOfflineReceiptForSignature(payloadOf(supplied)).equals(
      serializeOfflineReceiptForSignature(payloadOf(stored)),
    );
}

function matchesRequest(
  receipt: TrustedOfflineReceiptEnvelope,
  context: TrustedOfflineReceiptContext,
): boolean {
  return receipt.owner_user_id === context.actor_id &&
    receipt.transaction_id === context.transaction_id &&
    receipt.request_fingerprint === context.request_fingerprint &&
    receipt.operation === context.operation &&
    receipt.endpoint === context.endpoint &&
    receipt.method === context.method &&
    receipt.audience === context.audience;
}

/**
 * Verify a client-presented receipt against a server-controlled key allow-list and
 * an authoritative server lookup. This function never trusts receipt-provided keys
 * or URLs and does not perform settlement or mutate the receipt store.
 */
export async function verifyTrustedOfflineReceipt(
  value: unknown,
  context: TrustedOfflineReceiptContext,
  trustedKeys: ReadonlyMap<string, TrustedOfflineReceiptKey>,
  lookup: (receiptId: string) => Promise<unknown>,
): Promise<TrustedOfflineReceiptVerification> {
  try {
    if (!isValidEnvelope(value)) return { ok: false, reason: 'malformed_receipt' };
    const receipt = value;
    const key = trustedKeys.get(receipt.key_id);
    if (!key || key.revoked || key.issuer_id !== receipt.issuer_id ||
        key.public_key.type !== 'public' || key.public_key.asymmetricKeyType !== 'ed25519') {
      return { ok: false, reason: 'unknown_issuer_or_key' };
    }
    if (!matchesRequest(receipt, context)) {
      return { ok: false, reason: 'request_binding_mismatch' };
    }

    let authoritative: unknown;
    try {
      authoritative = await lookup(receipt.receipt_id);
    } catch {
      return { ok: false, reason: 'receipt_store_unavailable' };
    }
    if (authoritative === null || authoritative === undefined) {
      return { ok: false, reason: 'receipt_not_found' };
    }
    if (!isValidEnvelope(authoritative) || !sameAuthoritativeReceipt(receipt, authoritative)) {
      return { ok: false, reason: 'authoritative_record_mismatch' };
    }

    const signature = Buffer.from(receipt.signature, 'base64url');
    if (signature.length !== 64 || signature.toString('base64url') !== receipt.signature) {
      return { ok: false, reason: 'malformed_receipt' };
    }
    const valid = verifySignature(
      null,
      serializeOfflineReceiptForSignature(payloadOf(receipt)),
      key.public_key,
      signature,
    );
    if (!valid) return { ok: false, reason: 'invalid_signature' };
    return { ok: true, receipt };
  } catch {
    return { ok: false, reason: 'invalid_signature' };
  }
}


/**
 * Server-only signing helper. Callers must supply a private Ed25519 key from an
 * explicitly configured secret provider; this module never loads, creates or stores keys.
 */
export function signTrustedOfflineReceipt(
  payload: TrustedOfflineReceiptPayload,
  issuer: { issuer_id: string; key_id: string; private_key: KeyObject },
): TrustedOfflineReceiptEnvelope {
  if (
    !issuer || !isBoundedString(issuer.issuer_id, 128) ||
    !isBoundedString(issuer.key_id, 128) ||
    !issuer.private_key ||
    issuer.private_key.type !== 'private' ||
    issuer.private_key.asymmetricKeyType !== 'ed25519'
  ) throw new Error('trusted_receipt_signing_key_invalid');

  if (!isPlainDataRecord(payload)) throw new Error('trusted_receipt_payload_invalid');
  const payloadKeys = Reflect.ownKeys(payload);
  const expectedPayloadKeys = RECEIPT_KEYS.filter(key => key !== 'signature');
  if (
    payloadKeys.length !== expectedPayloadKeys.length ||
    payloadKeys.some(key => typeof key !== 'string' || !expectedPayloadKeys.includes(key as typeof expectedPayloadKeys[number]))
  ) throw new Error('trusted_receipt_payload_invalid');
  const payloadDescriptors = Object.getOwnPropertyDescriptors(payload);
  if (expectedPayloadKeys.some(key => {
    const descriptor = payloadDescriptors[key];
    return !descriptor || !descriptor.enumerable || !Object.prototype.hasOwnProperty.call(descriptor, 'value');
  })) throw new Error('trusted_receipt_payload_invalid');

  const unsigned = {
    schema_version: payloadDescriptors.schema_version.value,
    issuer_id: issuer.issuer_id,
    key_id: issuer.key_id,
    audience: payloadDescriptors.audience.value,
    receipt_id: payloadDescriptors.receipt_id.value,
    owner_user_id: payloadDescriptors.owner_user_id.value,
    transaction_id: payloadDescriptors.transaction_id.value,
    request_fingerprint: payloadDescriptors.request_fingerprint.value,
    operation: payloadDescriptors.operation.value,
    endpoint: payloadDescriptors.endpoint.value,
    method: payloadDescriptors.method.value,
    status: payloadDescriptors.status.value,
    commit_revision: payloadDescriptors.commit_revision.value,
    committed_at: payloadDescriptors.committed_at.value,
  } as unknown as TrustedOfflineReceiptPayload;
  const candidate = {
    ...unsigned,
    signature: 'A'.repeat(86),
  };
  if (!isValidEnvelope(candidate)) throw new Error('trusted_receipt_payload_invalid');

  const signature = createSignature(
    null,
    serializeOfflineReceiptForSignature(unsigned),
    issuer.private_key,
  ).toString('base64url');
  const envelope = { ...unsigned, signature };
  if (!isValidEnvelope(envelope)) throw new Error('trusted_receipt_signature_invalid');
  return envelope;
}
