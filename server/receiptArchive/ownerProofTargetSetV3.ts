import { createHash } from 'node:crypto';
import type { NativeStoreTransactionCoordinator, NativeStoreTransactionEntry } from '../nativeStoreTransactionCoordinator.ts';
import { authorizeOwnerArchiveSession, type OwnerArchiveScope, type OwnerSessionAdapterDependencies, type OwnerSessionAuthorization, type TrustedOwnerSessionContext } from './ownerSessionAdapter.ts';
import type { OwnerProofSigner } from './ownerProofLifecycle.ts';
import type { NativeOwnerProofKeyRegistry } from './ownerProofKeyRegistry.ts';
import type { NativeOwnerProofTargetSetV3Ledger } from './ownerProofTargetSetV3Ledger.ts';
import {
  assertCanonicalOwnerProofTargetSetUnchanged,
  type CanonicalOwnerProofTargetSet,
} from './ownerProofTargetSet.ts';

const SAFE_SHA256 = /^[a-f0-9]{64}$/;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,160}$/;

export interface OwnerProofTargetSetPayloadV3 {
  readonly formatVersion: 3;
  readonly policyVersion: number;
  readonly authorizationId: string;
  readonly nonce: string;
  readonly principalId: string;
  readonly provider: OwnerSessionAuthorization['provider'];
  readonly sessionBindingSha256: string;
  readonly operation: string;
  readonly archiveId: string;
  readonly generation: number;
  readonly manifestSha256: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly targetSetIdentitySha256: string;
  readonly predecessorSetSha256: string;
  readonly resultSetSha256: string;
  readonly targetCount: number;
}

export interface OwnerProofTargetSetCapabilityV3 {
  readonly payload: OwnerProofTargetSetPayloadV3;
  readonly payloadSha256: string;
  readonly keyId: string;
  readonly signatureBase64: string;
}

export interface OwnerProofTargetSetCommitReceiptV3 {
  readonly formatVersion: 3;
  readonly authorizationId: string;
  readonly payloadSha256: string;
  readonly effectId: string;
  readonly targetSetIdentitySha256: string;
  readonly predecessorSetSha256: string;
  readonly resultSetSha256: string;
  readonly targetCount: number;
  readonly committedAtMs: number;
  readonly atomicCommit: true;
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function encode(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value), 'utf8');
}

function payloadFor(
  authorization: OwnerSessionAuthorization,
  policyVersion: number,
  canonical: CanonicalOwnerProofTargetSet,
): OwnerProofTargetSetPayloadV3 {
  if (authorization.ok !== true ||
      typeof authorization.authorizationId !== 'string' || !SAFE_ID.test(authorization.authorizationId) ||
      typeof authorization.nonce !== 'string' || !authorization.nonce ||
      typeof authorization.principalId !== 'string' || !authorization.principalId ||
      (authorization.provider !== 'local_hmac_session' && authorization.provider !== 'supabase_verified_session') ||
      typeof authorization.operation !== 'string' || !authorization.operation ||
      typeof authorization.archiveId !== 'string' || !authorization.archiveId ||
      !SAFE_SHA256.test(authorization.sessionBindingSha256) ||
      !SAFE_SHA256.test(authorization.manifestSha256) ||
      !Number.isSafeInteger(authorization.generation) || authorization.generation < 0 ||
      !Number.isSafeInteger(authorization.issuedAtMs) ||
      !Number.isSafeInteger(authorization.expiresAtMs) ||
      authorization.issuedAtMs >= authorization.expiresAtMs ||
      !Number.isSafeInteger(policyVersion) || policyVersion < 1) {
    throw new Error('owner_proof_v3_authorization_invalid');
  }
  assertCanonicalOwnerProofTargetSetUnchanged(canonical);
  return Object.freeze({
    formatVersion: 3,
    policyVersion,
    authorizationId: authorization.authorizationId,
    nonce: authorization.nonce,
    principalId: authorization.principalId,
    provider: authorization.provider,
    sessionBindingSha256: authorization.sessionBindingSha256,
    operation: authorization.operation,
    archiveId: authorization.archiveId,
    generation: authorization.generation,
    manifestSha256: authorization.manifestSha256.toLowerCase(),
    issuedAtMs: authorization.issuedAtMs,
    expiresAtMs: authorization.expiresAtMs,
    targetSetIdentitySha256: canonical.targetSetIdentitySha256,
    predecessorSetSha256: canonical.predecessorSetSha256,
    resultSetSha256: canonical.resultSetSha256,
    targetCount: canonical.entries.length,
  });
}

function assertPayloadMatches(
  payload: OwnerProofTargetSetPayloadV3,
  authorization: OwnerSessionAuthorization,
  canonical: CanonicalOwnerProofTargetSet,
): void {
  const expected = payloadFor(authorization, payload.policyVersion, canonical);
  if (!encode(expected).equals(encode(payload))) {
    throw new Error('owner_proof_v3_scope_mismatch');
  }
}

export async function issueOwnerProofTargetSetCapabilityV3(
  signer: OwnerProofSigner,
  authorization: OwnerSessionAuthorization,
  policyVersion: number,
  canonical: CanonicalOwnerProofTargetSet,
  keyRegistry: NativeOwnerProofKeyRegistry,
): Promise<OwnerProofTargetSetCapabilityV3> {
  keyRegistry.assertCanSign(signer.keyId);
  assertCanonicalOwnerProofTargetSetUnchanged(canonical);
  const payload = payloadFor(authorization, policyVersion, canonical);
  const payloadBytes = encode(payload);
  const payloadSha256 = sha256(payloadBytes);
  const signature = await signer.sign(payloadBytes);
  // Async signing may yield across rotation/revocation; recheck both the target snapshot and key state.
  keyRegistry.assertCanSign(signer.keyId);
  assertCanonicalOwnerProofTargetSetUnchanged(canonical);
  if (!Buffer.isBuffer(signature) || signature.length < 1 || signature.length > 4096 ||
      !SAFE_ID.test(signer.keyId)) {
    throw new Error('owner_proof_v3_signature_invalid');
  }
  return Object.freeze({
    payload,
    payloadSha256,
    keyId: signer.keyId,
    signatureBase64: signature.toString('base64'),
  });
}

export async function verifyOwnerProofTargetSetCapabilityV3(
  signer: OwnerProofSigner,
  capability: OwnerProofTargetSetCapabilityV3,
  authorization: OwnerSessionAuthorization,
  canonical: CanonicalOwnerProofTargetSet,
  keyRegistry: NativeOwnerProofKeyRegistry,
  now: () => number = Date.now,
): Promise<void> {
  if (!capability || !capability.payload || !SAFE_ID.test(capability.keyId) ||
      !SAFE_SHA256.test(capability.payloadSha256) ||
      typeof capability.signatureBase64 !== 'string') {
    throw new Error('owner_proof_v3_capability_invalid');
  }
  keyRegistry.assertCanVerify(capability.keyId);
  assertCanonicalOwnerProofTargetSetUnchanged(canonical);
  assertPayloadMatches(capability.payload, authorization, canonical);
  const payloadBytes = encode(capability.payload);
  if (sha256(payloadBytes) !== capability.payloadSha256 ||
      capability.payload.expiresAtMs <= now()) {
    throw new Error('owner_proof_v3_scope_or_expiry_mismatch');
  }
  const signature = Buffer.from(capability.signatureBase64, 'base64');
  if (signature.length < 1 || signature.length > 4096 ||
      signature.toString('base64') !== capability.signatureBase64 ||
      !(await signer.verify(payloadBytes, signature, capability.keyId))) {
    throw new Error('owner_proof_v3_signature_verification_failed');
  }
  keyRegistry.assertCanVerify(capability.keyId);
  assertCanonicalOwnerProofTargetSetUnchanged(canonical);
}

/**
 * Publish up to seven protected targets plus one immutable proof receipt under
 * the existing directory-inode coordinator. The caller must revalidate the
 * trusted session and provide a descriptor-relative readRecord implementation
 * and an assertion that this exact payload has a durable consumed marker.
 */
export async function commitOwnerProofTargetSetV3(input: {
  signer: OwnerProofSigner;
  coordinator: NativeStoreTransactionCoordinator;
  capability: OwnerProofTargetSetCapabilityV3;
  authorization: OwnerSessionAuthorization;
  canonical: CanonicalOwnerProofTargetSet;
  keyRegistry: NativeOwnerProofKeyRegistry;
  effectId: string;
  ledger: NativeOwnerProofTargetSetV3Ledger;
  readRecord: (name: string) => Buffer | null;
  now?: () => number;
}): Promise<'recorded' | 'already_recorded'> {
  const now = input.now ?? Date.now;
  if (!SAFE_ID.test(input.effectId)) throw new Error('owner_proof_v3_effect_id_invalid');
  await verifyOwnerProofTargetSetCapabilityV3(
    input.signer, input.capability, input.authorization, input.canonical, input.keyRegistry, now,
  );
  input.ledger.assertConsumed(input.capability.payloadSha256, input.capability.payload.authorizationId);
  // The final mutation-sensitive check is immediately adjacent to coordinator.commit.
  assertCanonicalOwnerProofTargetSetUnchanged(input.canonical);

  const payload = input.capability.payload;
  const receiptName = `.owner-proof-${sha256(payload.authorizationId)}.receipt`;
  const receipt: OwnerProofTargetSetCommitReceiptV3 = {
    formatVersion: 3,
    authorizationId: payload.authorizationId,
    payloadSha256: input.capability.payloadSha256,
    effectId: input.effectId,
    targetSetIdentitySha256: payload.targetSetIdentitySha256,
    predecessorSetSha256: payload.predecessorSetSha256,
    resultSetSha256: payload.resultSetSha256,
    targetCount: payload.targetCount,
    committedAtMs: now(),
    atomicCommit: true,
  };
  const receiptBytes = encode(receipt);
  const existingReceipt = input.readRecord(receiptName);
  if (existingReceipt) {
    let prior: OwnerProofTargetSetCommitReceiptV3;
    try { prior = JSON.parse(existingReceipt.toString('utf8')) as OwnerProofTargetSetCommitReceiptV3; }
    catch { throw new Error('owner_proof_v3_receipt_corrupt'); }
    if (prior.formatVersion !== 3 || prior.authorizationId !== payload.authorizationId ||
        prior.payloadSha256 !== input.capability.payloadSha256 || prior.effectId !== input.effectId ||
        prior.targetSetIdentitySha256 !== payload.targetSetIdentitySha256 ||
        prior.predecessorSetSha256 !== payload.predecessorSetSha256 ||
        prior.resultSetSha256 !== payload.resultSetSha256 || prior.targetCount !== payload.targetCount ||
        prior.atomicCommit !== true || !Number.isSafeInteger(prior.committedAtMs)) {
      throw new Error('owner_proof_v3_receipt_conflict');
    }
    for (const entry of input.canonical.entries) {
      const current = input.readRecord(entry.name);
      if (!current || !current.equals(entry.bytes)) {
        throw new Error('owner_proof_v3_receipt_target_mismatch');
      }
    }
    return 'already_recorded';
  }

  const coordinatorEntries: NativeStoreTransactionEntry[] = input.canonical.entries.map((entry) => {
    const current = input.readRecord(entry.name);
    if (current?.equals(entry.bytes)) {
      throw new Error('owner_proof_v3_effect_pending_unknown');
    }
    return {
      name: entry.name,
      bytes: Buffer.from(entry.bytes),
      expectedCurrentSha256: entry.expectedCurrentSha256,
    };
  });
  coordinatorEntries.push({
    name: receiptName,
    bytes: receiptBytes,
    expectedCurrentSha256: null,
  });
  input.keyRegistry.assertCanVerify(input.capability.keyId);
  assertCanonicalOwnerProofTargetSetUnchanged(input.canonical);
  try {
    input.coordinator.commit(coordinatorEntries, [
      input.keyRegistry.transactionPrecondition(input.capability.keyId),
      input.ledger.transactionPrecondition(input.capability.payloadSha256, input.capability.payload.authorizationId),
    ]);
    return 'recorded';
  } catch (error) {
    if ((error as { code?: unknown })?.code !== 'CONFLICT') throw error;
    const winner = input.readRecord(receiptName);
    if (!winner) throw error;
    let prior: OwnerProofTargetSetCommitReceiptV3;
    try { prior = JSON.parse(winner.toString('utf8')) as OwnerProofTargetSetCommitReceiptV3; }
    catch { throw error; }
    if (prior.payloadSha256 !== input.capability.payloadSha256 ||
        prior.effectId !== input.effectId || prior.atomicCommit !== true) throw error;
    for (const entry of input.canonical.entries) {
      const current = input.readRecord(entry.name);
      if (!current || !current.equals(entry.bytes)) throw error;
    }
    return 'already_recorded';
  }
}


/** Revalidate a trusted middleware-created Owner session before v3 reservation and signing. */
export async function authorizeAndIssueOwnerProofTargetSetV3(
  context: TrustedOwnerSessionContext,
  scope: OwnerArchiveScope,
  sessionDependencies: OwnerSessionAdapterDependencies,
  signer: OwnerProofSigner,
  policyVersion: number,
  canonical: CanonicalOwnerProofTargetSet,
  keyRegistry: NativeOwnerProofKeyRegistry,
  ledger: NativeOwnerProofTargetSetV3Ledger,
): Promise<OwnerProofTargetSetCapabilityV3> {
  const authorization = await authorizeOwnerArchiveSession(context, scope, sessionDependencies);
  if (!authorization.ok) throw new Error(`owner_proof_v3_authorization_denied:${authorization.reason}`);
  const capability = await issueOwnerProofTargetSetCapabilityV3(
    signer, authorization, policyVersion, canonical, keyRegistry,
  );
  await ledger.reserveAndIssue(capability);
  return capability;
}

/** Revalidate current role, identity mapping, session revocation and scope before one-time consumption. */
export async function revalidateAndConsumeOwnerProofTargetSetV3(
  capability: OwnerProofTargetSetCapabilityV3,
  context: TrustedOwnerSessionContext,
  scope: OwnerArchiveScope,
  sessionDependencies: OwnerSessionAdapterDependencies,
  signer: OwnerProofSigner,
  canonical: CanonicalOwnerProofTargetSet,
  keyRegistry: NativeOwnerProofKeyRegistry,
  ledger: NativeOwnerProofTargetSetV3Ledger,
): Promise<'consumed' | 'already_consumed'> {
  const authorization = await authorizeOwnerArchiveSession(context, scope, sessionDependencies);
  if (!authorization.ok) throw new Error(`owner_proof_v3_revalidation_denied:${authorization.reason}`);
  const currentAuthorization = { ...authorization, issuedAtMs: capability.payload.issuedAtMs };
  await verifyOwnerProofTargetSetCapabilityV3(
    signer, capability, currentAuthorization, canonical, keyRegistry,
    sessionDependencies.now ?? Date.now,
  );
  return ledger.consume(capability, currentAuthorization);
}

/**
 * Preferred protected-effect entry point. It obtains a fresh trusted Owner
 * authorization immediately before the v3 adapter, rather than accepting a
 * caller-created authorization object as proof of current session state.
 */
export async function revalidateAndCommitOwnerProofTargetSetV3(
  input: Omit<Parameters<typeof commitOwnerProofTargetSetV3>[0], 'authorization'> & {
    context: TrustedOwnerSessionContext;
    scope: OwnerArchiveScope;
    sessionDependencies: OwnerSessionAdapterDependencies;
  },
): Promise<'recorded' | 'already_recorded'> {
  const authorization = await authorizeOwnerArchiveSession(
    input.context, input.scope, input.sessionDependencies,
  );
  if (!authorization.ok) throw new Error(`owner_proof_v3_effect_authorization_denied:${authorization.reason}`);
  return commitOwnerProofTargetSetV3({
    ...input,
    authorization: { ...authorization, issuedAtMs: input.capability.payload.issuedAtMs },
  });
}
