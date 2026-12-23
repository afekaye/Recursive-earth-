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
  readonly formatVersion: 1;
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
  readonly resultDigest: string;
  readonly completedAtMs: number;
  /** Present for a client-verified archive delivery acknowledgement. */
  readonly acknowledgedBytes?: number;
  readonly outcome: 'committed' | 'replayed';
}

export type OwnerProofStatus =
  | { readonly state: 'absent' | 'reserved' | 'issued' | 'pending_unknown' | 'completed' | 'corrupt' };

const MAX_PROOF_RECORD_BYTES = 64 * 1024;
const SAFE_SHA256 = /^[a-f0-9]{64}$/;
const SAFE_KEY_ID = /^[A-Za-z0-9._:-]{1,160}$/;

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
    !Number.isSafeInteger(policyVersion) || policyVersion < 1 ||
    !Number.isSafeInteger(authorization.generation) || authorization.generation < 0 ||
    !Number.isSafeInteger(authorization.expiresAtMs) ||
    !SAFE_SHA256.test(authorization.sessionBindingSha256) ||
    !SAFE_SHA256.test(authorization.manifestSha256)
  ) throw new Error('owner_proof_authorization_invalid');
  return {
    formatVersion: 1,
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
    private readonly transactionCoordinator?: NativeStoreTransactionCoordinator,
  ) {
    if (!SAFE_KEY_ID.test(signer.keyId)) throw new Error('owner_proof_signing_key_id_invalid');
    directory.assertPrivate();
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

  private writeImmutable(
    name: string,
    bytes: Buffer,
    acceptExisting?: (existing: Buffer) => boolean,
  ): boolean {
    if (bytes.length > MAX_PROOF_RECORD_BYTES) throw new Error('owner_proof_record_too_large');
    this.directory.lockExclusive();
    try {
      const existing = this.readRecord(name);
      if (existing) {
        if (existing.equals(bytes) || acceptExisting?.(existing) === true) return false;
        throw new Error('owner_proof_immutable_record_conflict');
      }

      const stagedName = `.owner-proof-stage-${randomUUID()}`;
      let stagedFile: NativeReceiptFileCapability | undefined;
      try {
        stagedFile = this.directory.createExclusive(stagedName, 0o600);
        let offset = 0;
        while (offset < bytes.length) {
          const written = stagedFile.write(bytes.subarray(offset));
          if (!Number.isSafeInteger(written) || written <= 0 || written > bytes.length - offset) {
            throw new Error('owner_proof_stage_write_no_progress');
          }
          offset += written;
        }
        stagedFile.sync();
        stagedFile.close();
        stagedFile = undefined;
        this.directory.publish(stagedName, name, true);
        this.directory.sync();
        return true;
      } catch (error) {
        try { stagedFile?.close(); } catch { /* preserve primary error */ }
        // If publication did not consume the stage, clean only the exact staged inode.
        try {
          const metadata = this.directory.listEntries().find((entry) => entry.name === stagedName);
          if (metadata?.type === 'file') {
            const pinned = this.directory.openReadArchive(stagedName, metadata);
            try {
              const outcome = this.directory.unlinkPinned(stagedName, pinned);
              if (outcome !== 'removed' && outcome !== 'absent') throw new Error(`Owner proof stage cleanup outcome: ${outcome}`);
            } finally { pinned.close(); }
            this.directory.sync();
          }
        } catch { /* retain ambiguous stage evidence for explicit reconciliation */ }
        throw error;
      }
    } finally {
      this.directory.unlock();
    }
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
    const reservation = encode({
      formatVersion: 1,
      authorizationId: payload.authorizationId,
      payloadSha256,
      reservedAtMs: this.now(),
    });
    this.writeImmutable(nonceName, reservation, (existingBytes) => {
      let existingReservation: {
        formatVersion?: number;
        authorizationId?: string;
        payloadSha256?: string;
        reservedAtMs?: number;
      };
      try {
        existingReservation = JSON.parse(existingBytes.toString('utf8')) as typeof existingReservation;
      } catch {
        throw new Error('owner_proof_nonce_reservation_conflict');
      }
      if (existingReservation.formatVersion !== 1 ||
          existingReservation.authorizationId !== payload.authorizationId ||
          existingReservation.payloadSha256 !== payloadSha256 ||
          !Number.isSafeInteger(existingReservation.reservedAtMs)) {
        throw new Error('owner_proof_nonce_reservation_conflict');
      }
      return true;
    });
    this.writeImmutable(`${prefix}.reserved`, encode({ payload, payloadSha256 }));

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
        payload, payloadSha256, keyId: this.signer.keyId, signatureBase64, issuedAtMs: this.now(),
      }));
      return candidate;
    } catch (error) {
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
    const consumed = encode({ payloadSha256, consumedAtMs: this.now() });
    const created = this.writeImmutable(consumedName, consumed, (existingBytes) => {
      let existing: { payloadSha256?: string; consumedAtMs?: number };
      try {
        existing = JSON.parse(existingBytes.toString('utf8')) as typeof existing;
      } catch {
        throw new Error('owner_proof_consumption_corrupt');
      }
      if (existing.payloadSha256 !== payloadSha256 || !Number.isSafeInteger(existing.consumedAtMs)) {
        throw new Error('owner_proof_consumption_conflict');
      }
      return true;
    });
    return created ? 'consumed' : 'already_consumed';
  }

  /**
   * Return the server-held scope for a client delivery acknowledgement. The
   * caller must still revalidate the live Owner session before recording it.
   */
  getClientDeliveryAcknowledgementScope(authorizationId: string): OwnerArchiveScope | null {
    if (!/^[A-Za-z0-9._:-]{1,160}$/.test(authorizationId)) return null;
    const state = this.status(authorizationId);
    if (state.state !== 'pending_unknown' && state.state !== 'completed') return null;
    const reservedBytes = this.readRecord(`${this.artifactPrefix(authorizationId)}.reserved`);
    if (!reservedBytes) return null;
    try {
      const reserved = JSON.parse(reservedBytes.toString('utf8')) as {
        payload?: OwnerProofPayload;
        payloadSha256?: string;
      };
      const payload = reserved.payload;
      if (!payload || payload.authorizationId !== authorizationId ||
          payload.operation !== 'project_archive_download' ||
          !SAFE_SHA256.test(reserved.payloadSha256 || '') ||
          sha256(encode(payload)) !== reserved.payloadSha256) return null;
      return {
        operation: payload.operation,
        archiveId: payload.archiveId,
        generation: payload.generation,
        manifestSha256: payload.manifestSha256,
        expiresAtMs: payload.expiresAtMs,
        nonce: payload.nonce,
        authorizationId: payload.authorizationId,
      };
    } catch {
      return null;
    }
  }

  /**
   * Record delivery only after the client has received the response body and
   * independently verified its SHA-256. The session authorization is rebuilt
   * by the route from the current trusted Owner context, not from request data.
   */
  recordClientDeliveryAcknowledgement(
    authorizationId: string,
    authorization: OwnerSessionAuthorization,
    acknowledgedBytes: number,
  ): 'recorded' | 'already_recorded' {
    if (!Number.isSafeInteger(acknowledgedBytes) || acknowledgedBytes < 1 ||
        acknowledgedBytes > 128 * 1024 * 1024 ||
        authorization.authorizationId !== authorizationId) {
      throw new Error('owner_proof_delivery_acknowledgement_invalid');
    }
    const prefix = this.artifactPrefix(authorizationId);
    const reservedBytes = this.readRecord(`${prefix}.reserved`);
    if (!reservedBytes) throw new Error('owner_proof_not_reserved');
    const reserved = JSON.parse(reservedBytes.toString('utf8')) as {
      payload?: OwnerProofPayload;
      payloadSha256?: string;
    };
    const payload = reserved.payload;
    if (!payload || payload.authorizationId !== authorizationId ||
        payload.operation !== 'project_archive_download' ||
        !SAFE_SHA256.test(reserved.payloadSha256 || '') ||
        sha256(encode(payload)) !== reserved.payloadSha256 ||
        !encode(canonicalPayload(authorization, payload.policyVersion)).equals(encode(payload))) {
      throw new Error('owner_proof_delivery_acknowledgement_scope_mismatch');
    }
    const consumedBytes = this.readRecord(`${prefix}.consumed`);
    if (!consumedBytes) throw new Error('owner_proof_not_consumed');
    const consumed = JSON.parse(consumedBytes.toString('utf8')) as {
      payloadSha256?: string;
      consumedAtMs?: number;
    };
    if (consumed.payloadSha256 !== reserved.payloadSha256 ||
        !Number.isSafeInteger(consumed.consumedAtMs)) {
      throw new Error('owner_proof_consumption_corrupt');
    }
    const acknowledgement = encode({
      authorizationId,
      payloadSha256: reserved.payloadSha256,
      archiveId: payload.archiveId,
      resultDigest: payload.manifestSha256,
      acknowledgedBytes,
      acknowledgedAtMs: Math.max(this.now(), consumed.consumedAtMs as number),
    });
    const created = this.writeImmutable(`${prefix}.client-ack`, acknowledgement, (existingBytes) => {
      let existing: {
        authorizationId?: string;
        payloadSha256?: string;
        archiveId?: string;
        resultDigest?: string;
        acknowledgedBytes?: number;
        acknowledgedAtMs?: number;
      };
      try { existing = JSON.parse(existingBytes.toString('utf8')) as typeof existing; }
      catch { throw new Error('owner_proof_delivery_acknowledgement_corrupt'); }
      if (existing.authorizationId !== authorizationId ||
          existing.payloadSha256 !== reserved.payloadSha256 ||
          existing.archiveId !== payload.archiveId ||
          existing.resultDigest !== payload.manifestSha256 ||
          existing.acknowledgedBytes !== acknowledgedBytes ||
          !Number.isSafeInteger(existing.acknowledgedAtMs) ||
          (existing.acknowledgedAtMs as number) < (consumed.consumedAtMs as number)) {
        throw new Error('owner_proof_delivery_acknowledgement_conflict');
      }
      return true;
    });
    return created ? 'recorded' : 'already_recorded';
  }

  recordEffectReceipt(
    authorizationId: string,
    receipt: OwnerProofEffectReceipt,
  ): 'recorded' | 'already_recorded' {
    if (!receipt || !receipt.effectId || !receipt.targetIdentity ||
        !SAFE_SHA256.test(receipt.resultDigest) || !Number.isSafeInteger(receipt.completedAtMs) ||
        (receipt.acknowledgedBytes !== undefined &&
          (!Number.isSafeInteger(receipt.acknowledgedBytes) || receipt.acknowledgedBytes < 1 || receipt.acknowledgedBytes > 128 * 1024 * 1024)) ||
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
    const record = encode({ authorizationId, payloadSha256: consumed.payloadSha256, receipt });
    const created = this.writeImmutable(`${prefix}.receipt`, record, (existingBytes) => {
      let existing: {
        authorizationId?: string;
        payloadSha256?: string;
        receipt?: OwnerProofEffectReceipt;
      };
      try {
        existing = JSON.parse(existingBytes.toString('utf8')) as typeof existing;
      } catch {
        throw new Error('owner_proof_effect_receipt_corrupt');
      }
      const prior = existing.receipt;
      if (existing.authorizationId !== authorizationId ||
          existing.payloadSha256 !== consumed.payloadSha256 ||
          !prior ||
          prior.effectId !== receipt.effectId ||
          prior.targetIdentity !== receipt.targetIdentity ||
          prior.resultDigest !== receipt.resultDigest ||
          prior.acknowledgedBytes !== receipt.acknowledgedBytes ||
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
    const coordinator = this.transactionCoordinator ?? new NativeStoreTransactionCoordinator(this.directory);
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

    const resultDigest = sha256(effect.bytes);
    const targetIdentity = `${effect.targetName}:${effect.expectedCurrentSha256 ?? 'absent'}`;
    const receipt: OwnerProofEffectReceipt = {
      effectId: effect.effectId,
      targetIdentity,
      resultDigest,
      completedAtMs: this.now(),
      outcome: 'committed',
    };
    const receiptName = `${prefix}.receipt`;
    const receiptBytes = encode({ authorizationId, payloadSha256: consumed.payloadSha256, receipt });
    const existingReceipt = this.readRecord(receiptName);
    if (existingReceipt) {
      let existing: { authorizationId?: string; payloadSha256?: string; receipt?: OwnerProofEffectReceipt };
      try { existing = JSON.parse(existingReceipt.toString('utf8')) as typeof existing; }
      catch { throw new Error('owner_proof_effect_receipt_corrupt'); }
      const prior = existing.receipt;
      if (existing.authorizationId !== authorizationId ||
          existing.payloadSha256 !== consumed.payloadSha256 ||
          !prior || prior.effectId !== effect.effectId ||
          prior.targetIdentity !== targetIdentity || prior.resultDigest !== resultDigest ||
          prior.outcome !== 'committed' || !Number.isSafeInteger(prior.completedAtMs) ||
          prior.completedAtMs < consumed.consumedAtMs!) {
        throw new Error('owner_proof_effect_receipt_conflict');
      }
      return 'already_recorded';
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
      const winner = this.readRecord(receiptName);
      if (winner) {
        let existing: { authorizationId?: string; payloadSha256?: string; receipt?: OwnerProofEffectReceipt };
        try { existing = JSON.parse(winner.toString('utf8')) as typeof existing; }
        catch { throw error; }
        const prior = existing.receipt;
        if (existing.authorizationId === authorizationId &&
            existing.payloadSha256 === consumed.payloadSha256 &&
            prior?.effectId === effect.effectId &&
            prior.targetIdentity === targetIdentity &&
            prior.resultDigest === resultDigest &&
            prior.outcome === 'committed' &&
            Number.isSafeInteger(prior.completedAtMs) &&
            prior.completedAtMs >= consumed.consumedAtMs!) return 'already_recorded';
      }
      throw error;
    }
  }

  status(authorizationId: string): OwnerProofStatus {
    const prefix = this.artifactPrefix(authorizationId);
    try {
      const reservedBytes = this.readRecord(`${prefix}.reserved`);
      if (!reservedBytes) return { state: 'absent' };
      const reserved = JSON.parse(reservedBytes.toString('utf8')) as {
        payload?: OwnerProofPayload; payloadSha256?: string;
      };
      if (!reserved.payload || !SAFE_SHA256.test(reserved.payloadSha256 || '') ||
          sha256(encode(reserved.payload)) !== reserved.payloadSha256 ||
          reserved.payload.authorizationId !== authorizationId) return { state: 'corrupt' };
      const nonceBytes = this.readRecord(`.owner-proof-nonce-${sha256(reserved.payload.nonce)}.reserved`);
      if (!nonceBytes) return { state: 'corrupt' };
      const nonce = JSON.parse(nonceBytes.toString('utf8')) as {
        authorizationId?: string; payloadSha256?: string;
      };
      if (nonce.authorizationId !== authorizationId || nonce.payloadSha256 !== reserved.payloadSha256) {
        return { state: 'corrupt' };
      }
      const issuedBytes = this.readRecord(`${prefix}.issued`);
      if (!issuedBytes) return { state: 'reserved' };
      const issued = JSON.parse(issuedBytes.toString('utf8')) as {
        payload?: OwnerProofPayload; payloadSha256?: string; keyId?: string; signatureBase64?: string;
      };
      if (!issued.payload || issued.payloadSha256 !== reserved.payloadSha256 ||
          !SAFE_KEY_ID.test(issued.keyId || '') || typeof issued.signatureBase64 !== 'string' ||
          !encode(issued.payload).equals(encode(reserved.payload))) return { state: 'corrupt' };
      const consumedBytes = this.readRecord(`${prefix}.consumed`);
      if (!consumedBytes) return { state: 'issued' };
      const consumed = JSON.parse(consumedBytes.toString('utf8')) as {
        payloadSha256?: string; consumedAtMs?: number;
      };
      if (consumed.payloadSha256 !== reserved.payloadSha256 || !Number.isSafeInteger(consumed.consumedAtMs)) {
        return { state: 'corrupt' };
      }
      if (reserved.payload.operation === 'project_archive_download') {
        // A legacy response-finish receipt is not a client acknowledgement.
        // Only the separate digest-bound client-ack record can complete this
        // operation, so pre-upgrade finish receipts remain pending_unknown.
        const acknowledgementBytes = this.readRecord(`${prefix}.client-ack`);
        if (!acknowledgementBytes) return { state: 'pending_unknown' };
        const acknowledgement = JSON.parse(acknowledgementBytes.toString('utf8')) as {
          authorizationId?: string;
          payloadSha256?: string;
          archiveId?: string;
          resultDigest?: string;
          acknowledgedBytes?: number;
          acknowledgedAtMs?: number;
        };
        if (acknowledgement.authorizationId !== authorizationId ||
            acknowledgement.payloadSha256 !== reserved.payloadSha256 ||
            acknowledgement.archiveId !== reserved.payload.archiveId ||
            acknowledgement.resultDigest !== reserved.payload.manifestSha256 ||
            !Number.isSafeInteger(acknowledgement.acknowledgedBytes) ||
            (acknowledgement.acknowledgedBytes as number) < 1 ||
            (acknowledgement.acknowledgedBytes as number) > 128 * 1024 * 1024 ||
            !Number.isSafeInteger(acknowledgement.acknowledgedAtMs) ||
            (acknowledgement.acknowledgedAtMs as number) < (consumed.consumedAtMs as number)) return { state: 'corrupt' };
        return { state: 'completed' };
      }
      const receiptBytes = this.readRecord(`${prefix}.receipt`);
      if (!receiptBytes) return { state: 'pending_unknown' };
      const receipt = JSON.parse(receiptBytes.toString('utf8')) as {
        authorizationId?: string; payloadSha256?: string; receipt?: OwnerProofEffectReceipt;
      };
      if (receipt.authorizationId !== authorizationId || receipt.payloadSha256 !== reserved.payloadSha256 ||
          !receipt.receipt || !SAFE_SHA256.test(receipt.receipt.resultDigest)) return { state: 'corrupt' };
      return { state: 'completed' };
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
  return ledger.consume(capability, authorization);
}
