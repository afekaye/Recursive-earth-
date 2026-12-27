import { createHash, randomUUID } from 'node:crypto';
import { NativeStoreTransactionCoordinator } from '../nativeStoreTransactionCoordinator.ts';
import type { NativeReceiptDirectoryCapability, NativeReceiptFileCapability } from './nativeCapability.ts';
import { authorizeOwnerArchiveSession, type OwnerArchiveScope, type OwnerSessionAdapterDependencies, type OwnerSessionAuthorization, type TrustedOwnerSessionContext } from './ownerSessionAdapter.ts';

export interface OwnerProofSigner {
  /** Key material is supplied by a secret-backed provider and is never serialized. */
  readonly keyId: string;
  sign(payload: Buffer): Buffer | Promise<Buffer>;
  /** Implementations must retain verification support for issued key IDs during rotation. */
  verify(payload: Buffer, signature: Buffer, keyId: string): boolean | Promise<boolean>;
}

export interface OwnerProofPayload {
  readonly formatVersion: 2;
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
  readonly targetIdentity: string;
  readonly expectedPredecessorSha256: string | null;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
}

export interface OwnerProofCapability {
  readonly payload: OwnerProofPayload;
  readonly payloadSha256: string;
  readonly keyId: string;
  readonly signatureBase64: string;
}

export interface OwnerProofEffectReceipt {
  readonly effectId: string;
  readonly targetIdentity: string;
  readonly expectedPredecessorSha256: string | null;
  readonly resultDigest: string;
  readonly completedAtMs: number;
  readonly outcome: 'committed' | 'replayed';
}

export type OwnerProofStatus =
  | { readonly state: 'absent' | 'reserved' | 'issued' | 'pending_unknown' | 'completed' | 'corrupt' };

const MAX_PROOF_RECORD_BYTES = 64 * 1024;
const SAFE_SHA256 = /^[a-f0-9]{64}$/;
const SAFE_KEY_ID = /^[A-Za-z0-9._:-]{1,160}$/;
const SAFE_TARGET_ID = /^[A-Za-z0-9._:-]{1,160}$/;

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalPayload(
  authorization: OwnerSessionAuthorization,
  policyVersion: number,
): OwnerProofPayload {
  if (
    authorization.ok !== true ||
    typeof authorization.authorizationId !== 'string' || !authorization.authorizationId.trim() ||
    typeof authorization.nonce !== 'string' || !authorization.nonce.trim() ||
    typeof authorization.principalId !== 'string' || !authorization.principalId.trim() ||
    (authorization.provider !== 'local_hmac_session' && authorization.provider !== 'supabase_verified_session') ||
    typeof authorization.operation !== 'string' || !authorization.operation.trim() ||
    typeof authorization.archiveId !== 'string' || !authorization.archiveId.trim() ||
    !SAFE_TARGET_ID.test(authorization.targetIdentity) ||
    (authorization.expectedPredecessorSha256 !== null && !SAFE_SHA256.test(authorization.expectedPredecessorSha256)) ||
    !Number.isSafeInteger(policyVersion) || policyVersion < 1 ||
    !Number.isSafeInteger(authorization.generation) || authorization.generation < 0 ||
    !Number.isSafeInteger(authorization.issuedAtMs) ||
    !Number.isSafeInteger(authorization.expiresAtMs) ||
    authorization.issuedAtMs >= authorization.expiresAtMs ||
    !SAFE_SHA256.test(authorization.sessionBindingSha256) ||
    !SAFE_SHA256.test(authorization.manifestSha256)
  ) throw new Error('owner_proof_authorization_invalid');
  return {
    formatVersion: 2,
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
    targetIdentity: authorization.targetIdentity,
    expectedPredecessorSha256: authorization.expectedPredecessorSha256,
    issuedAtMs: authorization.issuedAtMs,
    expiresAtMs: authorization.expiresAtMs,
  };
}

function encode(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value), 'utf8');
}

function readAll(file: NativeReceiptFileCapability): Buffer {
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const chunk = file.read(Math.min(16 * 1024, MAX_PROOF_RECORD_BYTES + 1 - total));
    if (chunk.length === 0) break;
    total += chunk.length;
    if (total > MAX_PROOF_RECORD_BYTES) throw new Error('owner_proof_record_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

/**
 * Durable, append-only Owner proof lifecycle. Each state transition is a
 * no-replace publication inside a private descriptor capability:
 * nonce reservation -> authorization reservation -> signed issue -> consume
 * marker -> effect receipt. A consumed proof without a receipt is UNKNOWN and
 * must never be blindly replayed. This ledger does not itself perform the
 * protected effect; the effect adapter must durably receipt the effectId.
 */
export class NativeOwnerProofLedger {
  constructor(
    private readonly directory: NativeReceiptDirectoryCapability,
    private readonly signer: OwnerProofSigner,
    private readonly now: () => number = Date.now,
    private readonly transactionCoordinator: NativeStoreTransactionCoordinator,
  ) {
    if (!SAFE_KEY_ID.test(signer.keyId)) throw new Error('owner_proof_signing_key_id_invalid');
    directory.assertPrivate();
    // Reconcile the exact store-owned journal before reading or interpreting
    // any proof-state record. This coordinator is injected by RecursiveEarthStore.
    this.transactionCoordinator.recover();
    this.recoverStagingArtifacts();
  }

  private artifactPrefix(authorizationId: string): string {
    return `.owner-proof-${sha256(authorizationId)}`;
  }

  private readRecord(name: string): Buffer | null {
    const metadata = this.directory.listEntries().find((entry) => entry.name === name);
    if (!metadata) return null;
    if (metadata.type !== 'file') throw new Error('owner_proof_artifact_type_conflict');
    const file = this.directory.openReadArchive(name, metadata);
    try {
      const bytes = readAll(file);
      this.directory.assertArchiveEntryIdentity(name, file);
      file.assertUnchanged();
      return bytes;
    } finally {
      file.close();
    }
  }

  private writeImmutableBatch(
    entries: Array<{
      name: string;
      bytes: Buffer;
      acceptExisting?: (existing: Buffer) => boolean;
    }>,
  ): boolean {
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > 8) {
      throw new Error('owner_proof_immutable_batch_invalid');
    }
    const names = new Set<string>();
    const missing: typeof entries = [];
    for (const entry of entries) {
      if (!entry || typeof entry.name !== 'string' || !Buffer.isBuffer(entry.bytes) ||
          entry.bytes.length > MAX_PROOF_RECORD_BYTES || names.has(entry.name)) {
        throw new Error('owner_proof_immutable_record_invalid');
      }
      names.add(entry.name);
      const existing = this.readRecord(entry.name);
      if (existing) {
        if (existing.equals(entry.bytes) || entry.acceptExisting?.(existing) === true) continue;
        throw new Error('owner_proof_immutable_record_conflict');
      }
      missing.push(entry);
    }
    if (missing.length === 0) return false;

    try {
      // Every proof-state publication goes through the exact coordinator
      // injected by RecursiveEarthStore. expectedCurrentSha256:null is the
      // no-replace/CAS guard; multi-record reservations are one journal entry.
      this.transactionCoordinator.commit(missing.map((entry) => ({
        name: entry.name,
        bytes: entry.bytes,
        expectedCurrentSha256: null,
      })));
      return true;
    } catch (error) {
      // Only a proven CAS conflict may be reconciled by inspecting the winner.
      // An uncertain journal outcome must retain its recovery fence and bubble.
      if ((error as { code?: unknown })?.code !== 'CONFLICT') throw error;
      const allAccepted = entries.every((entry) => {
        const winner = this.readRecord(entry.name);
        return !!winner && (winner.equals(entry.bytes) || entry.acceptExisting?.(winner) === true);
      });
      if (allAccepted) return false;
      throw error;
    }
  }

  private writeImmutable(
    name: string,
    bytes: Buffer,
    acceptExisting?: (existing: Buffer) => boolean,
  ): boolean {
    return this.writeImmutableBatch([{ name, bytes, acceptExisting }]);
  }

  private async readIssuedCapability(
    prefix: string,
    payload: OwnerProofPayload,
    payloadBytes: Buffer,
    payloadSha256: string,
  ): Promise<OwnerProofCapability | null> {
    const existing = this.readRecord(`${prefix}.issued`);
    if (!existing) return null;
    let record: {
      payload?: OwnerProofPayload;
      payloadSha256?: string;
      keyId?: string;
      signatureBase64?: string;
    };
    try {
      record = JSON.parse(existing.toString('utf8')) as typeof record;
    } catch {
      throw new Error('owner_proof_issue_record_conflict');
    }
    const keyId = record.keyId;
    const signatureBase64 = record.signatureBase64;
    if (record.payloadSha256 !== payloadSha256 || !record.payload ||
        !encode(record.payload).equals(payloadBytes) || typeof keyId !== 'string' ||
        !SAFE_KEY_ID.test(keyId) || typeof signatureBase64 !== 'string') {
      throw new Error('owner_proof_issue_record_conflict');
    }
    const signature = Buffer.from(signatureBase64, 'base64');
    if (signature.length === 0 || signature.length > 4096 ||
        signature.toString('base64') !== signatureBase64 ||
        !(await this.signer.verify(payloadBytes, signature, keyId))) {
      throw new Error('owner_proof_issue_record_conflict');
    }
    return { payload, payloadSha256, keyId, signatureBase64 };
  }

  /** Remove only stale internal stage files while holding the same namespace flock. */
  private recoverStagingArtifacts(): void {
    this.directory.lockExclusive();
    try {
      for (const entry of this.directory.listEntries()) {
        if (!entry.name.startsWith('.owner-proof-stage-')) continue;
        if (entry.type !== 'file') throw new Error('owner_proof_stage_artifact_type_conflict');
        const pinned = this.directory.openReadArchive(entry.name, entry);
        try {
          const outcome = this.directory.unlinkPinned(entry.name, pinned);
          if (outcome !== 'removed' && outcome !== 'absent') throw new Error(`Owner proof recovery cleanup outcome: ${outcome}`);
        } finally { pinned.close(); }
      }
      this.directory.sync();
    } finally {
      this.directory.unlock();
    }
  }

  async reserveAndIssue(
    authorization: OwnerSessionAuthorization,
    policyVersion: number,
  ): Promise<OwnerProofCapability> {
    const payload = canonicalPayload(authorization, policyVersion);
    if (payload.expiresAtMs <= this.now()) throw new Error('owner_proof_expired');
    const payloadBytes = encode(payload);
    const payloadSha256 = sha256(payloadBytes);
    const prefix = this.artifactPrefix(payload.authorizationId);
    const nonceName = `.owner-proof-nonce-${sha256(payload.nonce)}.reserved`;
    const reservedName = `${prefix}.reserved`;
    const priorReservation = this.readRecord(reservedName);
    const priorNonce = this.readRecord(nonceName);
    if (priorReservation && !priorNonce) throw new Error('owner_proof_nonce_reservation_missing');
    const reservation = encode({
      formatVersion: 1,
      authorizationId: payload.authorizationId,
      payloadSha256,
      reservedAtMs: this.now(),
      reservationId: randomUUID(),
    });
    this.writeImmutableBatch([
      {
        name: nonceName,
        bytes: reservation,
        acceptExisting: (existingBytes) => {
          let existingReservation: {
            formatVersion?: number;
            authorizationId?: string;
            payloadSha256?: string;
            reservedAtMs?: number;
            reservationId?: string;
          };
          try {
            existingReservation = JSON.parse(existingBytes.toString('utf8')) as typeof existingReservation;
          } catch {
            throw new Error('owner_proof_nonce_reservation_conflict');
          }
          if (existingReservation.formatVersion !== 1 ||
              existingReservation.authorizationId !== payload.authorizationId ||
              existingReservation.payloadSha256 !== payloadSha256 ||
              !Number.isSafeInteger(existingReservation.reservedAtMs) ||
              (existingReservation.reservationId !== undefined &&
                !/^[0-9a-f-]{36}$/.test(existingReservation.reservationId))) {
            throw new Error('owner_proof_nonce_reservation_conflict');
          }
          return true;
        },
      },
      { name: reservedName, bytes: encode({ payload, payloadSha256 }) },
    ]);

    const existingCapability = await this.readIssuedCapability(prefix, payload, payloadBytes, payloadSha256);
    if (existingCapability) return existingCapability;

    const signature = await this.signer.sign(payloadBytes);
    if (!Buffer.isBuffer(signature) || signature.length === 0 || signature.length > 4096) {
      throw new Error('owner_proof_signature_invalid');
    }
    const signatureBase64 = signature.toString('base64');
    const candidate: OwnerProofCapability = {
      payload, payloadSha256, keyId: this.signer.keyId, signatureBase64,
    };
    try {
      this.writeImmutable(`${prefix}.issued`, encode({
        payload, payloadSha256, keyId: this.signer.keyId, signatureBase64,
        issuedAtMs: this.now(), issueId: randomUUID(),
      }));
      return candidate;
    } catch (error) {
      // A proven no-replace conflict may mean another exact issuance won.
      // Never inspect or return a partially published target after an
      // uncertain journal outcome; that requires coordinator recovery first.
      if ((error as { code?: unknown })?.code !== 'CONFLICT') throw error;
      const persisted = await this.readIssuedCapability(prefix, payload, payloadBytes, payloadSha256);
      if (persisted) return persisted;
      throw error;
    }
  }

  async consume(
    capability: OwnerProofCapability,
    currentAuthorization: OwnerSessionAuthorization,
  ): Promise<'consumed' | 'already_consumed'> {
    if (!capability || !capability.payload || typeof capability.signatureBase64 !== 'string' ||
        !SAFE_KEY_ID.test(capability.keyId) || !SAFE_SHA256.test(capability.payloadSha256)) {
      throw new Error('owner_proof_capability_invalid');
    }
    const payload = canonicalPayload(currentAuthorization, capability.payload.policyVersion);
    const payloadBytes = encode(payload);
    const payloadSha256 = sha256(payloadBytes);
    if (payloadSha256 !== capability.payloadSha256 ||
        !encode(capability.payload).equals(payloadBytes) ||
        payload.expiresAtMs <= this.now()) {
      throw new Error('owner_proof_scope_or_expiry_mismatch');
    }
    const prefix = this.artifactPrefix(payload.authorizationId);
    const reservedBytes = this.readRecord(`${prefix}.reserved`);
    if (!reservedBytes) throw new Error('owner_proof_not_reserved');
    const reserved = JSON.parse(reservedBytes.toString('utf8')) as {
      payload?: OwnerProofPayload; payloadSha256?: string;
    };
    if (reserved.payloadSha256 !== payloadSha256 ||
        !reserved.payload || !encode(reserved.payload).equals(payloadBytes)) {
      throw new Error('owner_proof_reservation_mismatch');
    }
    const nonceBytes = this.readRecord(`.owner-proof-nonce-${sha256(payload.nonce)}.reserved`);
    if (!nonceBytes) throw new Error('owner_proof_nonce_reservation_missing');
    const nonceReservation = JSON.parse(nonceBytes.toString('utf8')) as {
      authorizationId?: string; payloadSha256?: string;
    };
    if (nonceReservation.authorizationId !== payload.authorizationId ||
        nonceReservation.payloadSha256 !== payloadSha256) {
      throw new Error('owner_proof_nonce_reservation_conflict');
    }
    const issuedBytes = this.readRecord(`${prefix}.issued`);
    if (!issuedBytes) throw new Error('owner_proof_not_issued');
    const issued = JSON.parse(issuedBytes.toString('utf8')) as {
      payload?: OwnerProofPayload; payloadSha256?: string; keyId?: string; signatureBase64?: string;
    };
    if (issued.payloadSha256 !== payloadSha256 || issued.keyId !== capability.keyId ||
        issued.signatureBase64 !== capability.signatureBase64 || !issued.payload ||
        !encode(issued.payload).equals(payloadBytes)) {
      throw new Error('owner_proof_issue_record_mismatch');
    }
    const signature = Buffer.from(capability.signatureBase64, 'base64');
    if (!(await this.signer.verify(payloadBytes, signature, capability.keyId))) {
      throw new Error('owner_proof_signature_verification_failed');
    }
    const consumedName = `${prefix}.consumed`;
    const consumed = encode({
      payloadSha256,
      consumedAtMs: this.now(),
      consumeId: randomUUID(),
    });
    const created = this.writeImmutable(consumedName, consumed, (existingBytes) => {
      let existing: { payloadSha256?: string; consumedAtMs?: number; consumeId?: string };
      try {
        existing = JSON.parse(existingBytes.toString('utf8')) as typeof existing;
      } catch {
        throw new Error('owner_proof_consumption_corrupt');
      }
      if (existing.payloadSha256 !== payloadSha256 ||
          !Number.isSafeInteger(existing.consumedAtMs) ||
          (existing.consumeId !== undefined && !/^[0-9a-f-]{36}$/.test(existing.consumeId))) {
        throw new Error('owner_proof_consumption_conflict');
      }
      return true;
    });
    return created ? 'consumed' : 'already_consumed';
  }

  recordEffectReceipt(
    authorizationId: string,
    receipt: OwnerProofEffectReceipt,
  ): 'recorded' | 'already_recorded' {
    if (!receipt || !receipt.effectId || !SAFE_TARGET_ID.test(receipt.targetIdentity) ||
        (receipt.expectedPredecessorSha256 !== null && !SAFE_SHA256.test(receipt.expectedPredecessorSha256)) ||
        !SAFE_SHA256.test(receipt.resultDigest) || !Number.isSafeInteger(receipt.completedAtMs) ||
        (receipt.outcome !== 'committed' && receipt.outcome !== 'replayed')) {
      throw new Error('owner_proof_effect_receipt_invalid');
    }
    const prefix = this.artifactPrefix(authorizationId);
    const consumedBytes = this.readRecord(`${prefix}.consumed`);
    if (!consumedBytes) throw new Error('owner_proof_not_consumed');
    const consumed = JSON.parse(consumedBytes.toString('utf8')) as { payloadSha256?: string; consumedAtMs?: number };
    if (!SAFE_SHA256.test(consumed.payloadSha256 || '') ||
        typeof consumed.consumedAtMs !== 'number' || !Number.isSafeInteger(consumed.consumedAtMs) || receipt.completedAtMs < consumed.consumedAtMs) {
      throw new Error('owner_proof_consumption_corrupt');
    }
    const reservedBytes = this.readRecord(`${prefix}.reserved`);
    if (!reservedBytes) throw new Error('owner_proof_reservation_missing');
    const reservation = JSON.parse(reservedBytes.toString('utf8')) as {
      payload?: OwnerProofPayload; payloadSha256?: string;
    };
    if (!reservation.payload || reservation.payloadSha256 !== consumed.payloadSha256 ||
        sha256(encode(reservation.payload)) !== consumed.payloadSha256 ||
        reservation.payload.authorizationId !== authorizationId ||
        reservation.payload.targetIdentity !== receipt.targetIdentity ||
        reservation.payload.expectedPredecessorSha256 !== receipt.expectedPredecessorSha256) {
      throw new Error('owner_proof_effect_scope_mismatch');
    }
    const record = encode({ authorizationId, payloadSha256: consumed.payloadSha256, receipt, atomicCommit: false });
    const created = this.writeImmutable(`${prefix}.receipt`, record, (existingBytes) => {
      let existing: {
        authorizationId?: string;
        payloadSha256?: string;
        receipt?: OwnerProofEffectReceipt;
        atomicCommit?: boolean;
      };
      try {
        existing = JSON.parse(existingBytes.toString('utf8')) as typeof existing;
      } catch {
        throw new Error('owner_proof_effect_receipt_corrupt');
      }
      const prior = existing.receipt;
      if (existing.authorizationId !== authorizationId ||
          existing.payloadSha256 !== consumed.payloadSha256 ||
          existing.atomicCommit !== false ||
          !prior ||
          prior.effectId !== receipt.effectId ||
          prior.targetIdentity !== receipt.targetIdentity ||
          prior.expectedPredecessorSha256 !== receipt.expectedPredecessorSha256 ||
          prior.resultDigest !== receipt.resultDigest ||
          prior.outcome !== receipt.outcome ||
          !Number.isSafeInteger(prior.completedAtMs) ||
          prior.completedAtMs < consumed.consumedAtMs!) {
        throw new Error('owner_proof_effect_receipt_conflict');
      }
      return true;
    });
    return created ? 'recorded' : 'already_recorded';
  }

  /**
   * Commit a local protected effect and its durable proof receipt in the same
   * directory journal/lock authority. The caller supplies an expected current
   * content digest (null means absent); a retry accepts only the exact already
   * published target generation and matching immutable receipt.
   */
  commitLocalEffectWithReceipt(
    authorizationId: string,
    effect: {
      effectId: string;
      targetName: string;
      expectedCurrentSha256: string | null;
      bytes: Buffer;
    },
  ): 'recorded' | 'already_recorded' {
    if (!/^[A-Za-z0-9._:-]{1,160}$/.test(authorizationId) ||
        !effect || !/^[A-Za-z0-9._:-]{1,160}$/.test(effect.effectId) ||
        typeof effect.targetName !== 'string' ||
        !/^[A-Za-z0-9._-]{1,180}$/.test(effect.targetName) ||
        effect.targetName === '.' || effect.targetName === '..' ||
        effect.targetName === 're-store-transaction.json' ||
        effect.targetName.startsWith('.owner-proof-') ||
        effect.targetName.startsWith('.re-store-stage-') ||
        (effect.expectedCurrentSha256 !== null && !SAFE_SHA256.test(effect.expectedCurrentSha256)) ||
        !Buffer.isBuffer(effect.bytes) || effect.bytes.length > 128 * 1024 * 1024) {
      throw new Error('owner_proof_local_effect_invalid');
    }
    const coordinator = this.transactionCoordinator;
    // Reconcile any earlier effect/receipt journal before deciding whether this
    // authorization is a new effect or an already-committed retry.
    coordinator.recover();
    const prefix = this.artifactPrefix(authorizationId);
    const consumedBytes = this.readRecord(`${prefix}.consumed`);
    if (!consumedBytes) throw new Error('owner_proof_not_consumed');
    const consumed = JSON.parse(consumedBytes.toString('utf8')) as {
      payloadSha256?: string;
      consumedAtMs?: number;
    };
    if (!SAFE_SHA256.test(consumed.payloadSha256 || '') ||
        !Number.isSafeInteger(consumed.consumedAtMs)) {
      throw new Error('owner_proof_consumption_corrupt');
    }
    const reservedBytes = this.readRecord(`${prefix}.reserved`);
    if (!reservedBytes) throw new Error('owner_proof_reservation_missing');
    const reservation = JSON.parse(reservedBytes.toString('utf8')) as {
      payload?: OwnerProofPayload; payloadSha256?: string;
    };
    if (!reservation.payload || reservation.payloadSha256 !== consumed.payloadSha256 ||
        sha256(encode(reservation.payload)) !== consumed.payloadSha256 ||
        reservation.payload.authorizationId !== authorizationId ||
        reservation.payload.targetIdentity !== effect.targetName ||
        reservation.payload.expectedPredecessorSha256 !== effect.expectedCurrentSha256) {
      throw new Error('owner_proof_effect_scope_mismatch');
    }

    const resultDigest = sha256(effect.bytes);
    const targetIdentity = effect.targetName;
    const receipt: OwnerProofEffectReceipt = {
      effectId: effect.effectId,
      targetIdentity,
      expectedPredecessorSha256: effect.expectedCurrentSha256,
      resultDigest,
      completedAtMs: this.now(),
      outcome: 'committed',
    };
    const receiptName = `${prefix}.receipt`;
    const receiptBytes = encode({ authorizationId, payloadSha256: consumed.payloadSha256, receipt, atomicCommit: true });
    const existingReceipt = this.readRecord(receiptName);
    if (existingReceipt) {
      let existing: { authorizationId?: string; payloadSha256?: string; receipt?: OwnerProofEffectReceipt; atomicCommit?: boolean };
      try { existing = JSON.parse(existingReceipt.toString('utf8')) as typeof existing; }
      catch { throw new Error('owner_proof_effect_receipt_corrupt'); }
      const prior = existing.receipt;
      if (existing.authorizationId !== authorizationId ||
          existing.payloadSha256 !== consumed.payloadSha256 ||
          existing.atomicCommit !== true ||
          !prior || prior.effectId !== effect.effectId ||
          prior.targetIdentity !== targetIdentity ||
          prior.expectedPredecessorSha256 !== effect.expectedCurrentSha256 ||
          prior.resultDigest !== resultDigest ||
          prior.outcome !== 'committed' || !Number.isSafeInteger(prior.completedAtMs) ||
          prior.completedAtMs < consumed.consumedAtMs!) {
        throw new Error('owner_proof_effect_receipt_conflict');
      }
      return 'already_recorded';
    }

    // A target that already equals the requested result but has no matching
    // atomic receipt is ambiguous: it may predate this proof or belong to an
    // unrelated writer. Never manufacture a receipt around an observed value.
    const currentTarget = this.readRecord(effect.targetName);
    if (currentTarget && sha256(currentTarget) === resultDigest) {
      throw new Error('owner_proof_effect_receipt_pending_unknown');
    }

    try {
      coordinator.commit([
        {
          name: effect.targetName,
          bytes: effect.bytes,
          expectedCurrentSha256: effect.expectedCurrentSha256,
        },
        {
          name: receiptName,
          bytes: receiptBytes,
          expectedCurrentSha256: null,
        },
      ]);
      return 'recorded';
    } catch (error) {
      // A receipt visible after an uncertain journal failure is not proof that
      // recovery completed. Reconcile only a pre-intent CAS conflict; all other
      // failures retain the coordinator's recovery fence and must propagate.
      if ((error as { code?: unknown })?.code !== 'CONFLICT') throw error;
      const winner = this.readRecord(receiptName);
      if (winner) {
        let existing: { authorizationId?: string; payloadSha256?: string; receipt?: OwnerProofEffectReceipt; atomicCommit?: boolean };
        try { existing = JSON.parse(winner.toString('utf8')) as typeof existing; }
        catch { throw error; }
        const prior = existing.receipt;
        if (existing.authorizationId === authorizationId &&
            existing.payloadSha256 === consumed.payloadSha256 &&
            existing.atomicCommit === true &&
            prior?.effectId === effect.effectId &&
            prior.targetIdentity === targetIdentity &&
            prior.expectedPredecessorSha256 === effect.expectedCurrentSha256 &&
            prior.resultDigest === resultDigest &&
            prior.outcome === 'committed' &&
            Number.isSafeInteger(prior.completedAtMs) &&
            prior.completedAtMs >= consumed.consumedAtMs!) return 'already_recorded';
      }
      throw error;
    }
  }

  async status(authorizationId: string): Promise<OwnerProofStatus> {
    const prefix = this.artifactPrefix(authorizationId);
    try {
      // Do not interpret a receipt while this coordinator has an unresolved
      // journal or a retained recovery fence.
      this.transactionCoordinator.recover();
      const reservedBytes = this.readRecord(`${prefix}.reserved`);
      if (!reservedBytes) return { state: 'absent' };
      const reserved = JSON.parse(reservedBytes.toString('utf8')) as {
        payload?: OwnerProofPayload; payloadSha256?: string;
      };
      if (!reserved.payload || reserved.payload.formatVersion !== 2 ||
          !SAFE_SHA256.test(reserved.payloadSha256 || '') ||
          sha256(encode(reserved.payload)) !== reserved.payloadSha256 ||
          reserved.payload.authorizationId !== authorizationId) return { state: 'corrupt' };
      const canonical = canonicalPayload({
        ok: true,
        ...reserved.payload,
      } as OwnerSessionAuthorization, reserved.payload.policyVersion);
      if (!encode(canonical).equals(encode(reserved.payload))) return { state: 'corrupt' };

      const nonceBytes = this.readRecord(`.owner-proof-nonce-${sha256(reserved.payload.nonce)}.reserved`);
      if (!nonceBytes) return { state: 'corrupt' };
      const nonce = JSON.parse(nonceBytes.toString('utf8')) as {
        formatVersion?: number;
        authorizationId?: string;
        payloadSha256?: string;
        reservedAtMs?: number;
        reservationId?: string;
      };
      if (nonce.formatVersion !== 1 || nonce.authorizationId !== authorizationId ||
          nonce.payloadSha256 !== reserved.payloadSha256 || !Number.isSafeInteger(nonce.reservedAtMs) ||
          (nonce.reservationId !== undefined && !/^[0-9a-f-]{36}$/.test(nonce.reservationId))) {
        return { state: 'corrupt' };
      }

      const consumedBytes = this.readRecord(`${prefix}.consumed`);
      const issuedBytes = this.readRecord(`${prefix}.issued`);
      // A consume marker without its signed issue record is an impossible chain.
      if (!issuedBytes) return consumedBytes ? { state: 'corrupt' } : { state: 'reserved' };
      const issued = JSON.parse(issuedBytes.toString('utf8')) as {
        payload?: OwnerProofPayload;
        payloadSha256?: string;
        keyId?: string;
        signatureBase64?: string;
        issuedAtMs?: number;
        issueId?: string;
      };
      if (!issued.payload || issued.payloadSha256 !== reserved.payloadSha256 ||
          !SAFE_KEY_ID.test(issued.keyId || '') || typeof issued.signatureBase64 !== 'string' ||
          !Number.isSafeInteger(issued.issuedAtMs) ||
          issued.issuedAtMs! < reserved.payload.issuedAtMs ||
          issued.issuedAtMs! > reserved.payload.expiresAtMs ||
          (issued.issueId !== undefined && !/^[0-9a-f-]{36}$/.test(issued.issueId)) ||
          !encode(issued.payload).equals(encode(reserved.payload))) return { state: 'corrupt' };
      const signature = Buffer.from(issued.signatureBase64, 'base64');
      if (signature.length === 0 || signature.length > 4096 ||
          signature.toString('base64') !== issued.signatureBase64 ||
          !(await this.signer.verify(encode(reserved.payload), signature, issued.keyId!))) {
        return { state: 'corrupt' };
      }
      if (!consumedBytes) return { state: 'issued' };

      const consumed = JSON.parse(consumedBytes.toString('utf8')) as {
        payloadSha256?: string;
        consumedAtMs?: number;
        consumeId?: string;
      };
      if (consumed.payloadSha256 !== reserved.payloadSha256 ||
          !Number.isSafeInteger(consumed.consumedAtMs) ||
          consumed.consumedAtMs! < issued.issuedAtMs! ||
          consumed.consumedAtMs! > reserved.payload.expiresAtMs ||
          (consumed.consumeId !== undefined && !/^[0-9a-f-]{36}$/.test(consumed.consumeId))) {
        return { state: 'corrupt' };
      }

      const receiptBytes = this.readRecord(`${prefix}.receipt`);
      if (!receiptBytes) return { state: 'pending_unknown' };
      const receipt = JSON.parse(receiptBytes.toString('utf8')) as {
        authorizationId?: string;
        payloadSha256?: string;
        receipt?: OwnerProofEffectReceipt;
        atomicCommit?: boolean;
      };
      const effectReceipt = receipt.receipt;
      if (receipt.authorizationId !== authorizationId ||
          receipt.payloadSha256 !== reserved.payloadSha256 ||
          typeof receipt.atomicCommit !== 'boolean' ||
          !effectReceipt || !SAFE_TARGET_ID.test(effectReceipt.effectId) ||
          !SAFE_SHA256.test(effectReceipt.resultDigest) ||
          effectReceipt.targetIdentity !== reserved.payload.targetIdentity ||
          effectReceipt.expectedPredecessorSha256 !== reserved.payload.expectedPredecessorSha256 ||
          !Number.isSafeInteger(effectReceipt.completedAtMs) ||
          effectReceipt.completedAtMs < consumed.consumedAtMs! ||
          (effectReceipt.outcome !== 'committed' && effectReceipt.outcome !== 'replayed')) {
        return { state: 'corrupt' };
      }
      // A separately appended receipt does not prove that the protected effect
      // and receipt committed atomically under the store coordinator.
      return receipt.atomicCommit ? { state: 'completed' } : { state: 'pending_unknown' };
    } catch {
      return { state: 'corrupt' };
    }
  }
}

/** Revalidate the trusted session before reserving and issuing a durable proof. */
export async function authorizeAndIssueOwnerProof(
  context: TrustedOwnerSessionContext,
  scope: OwnerArchiveScope,
  sessionDependencies: OwnerSessionAdapterDependencies,
  ledger: NativeOwnerProofLedger,
  policyVersion: number,
): Promise<OwnerProofCapability> {
  const authorization = await authorizeOwnerArchiveSession(context, scope, sessionDependencies);
  if (!authorization.ok) throw new Error(`owner_proof_authorization_denied:${authorization.reason}`);
  return ledger.reserveAndIssue(authorization, policyVersion);
}

/** Revalidate current role, provider identity, revocation and scope before one-time consume. */
export async function revalidateAndConsumeOwnerProof(
  capability: OwnerProofCapability,
  context: TrustedOwnerSessionContext,
  scope: OwnerArchiveScope,
  sessionDependencies: OwnerSessionAdapterDependencies,
  ledger: NativeOwnerProofLedger,
): Promise<'consumed' | 'already_consumed'> {
  const authorization = await authorizeOwnerArchiveSession(context, scope, sessionDependencies);
  if (!authorization.ok) throw new Error(`owner_proof_revalidation_denied:${authorization.reason}`);
  return ledger.consume(capability, {
    ...authorization,
    // Preserve the original signed issuance instant while revalidating all
    // current actor, provider, session, role, revocation and scope facts.
    issuedAtMs: capability.payload.issuedAtMs,
  });
}
