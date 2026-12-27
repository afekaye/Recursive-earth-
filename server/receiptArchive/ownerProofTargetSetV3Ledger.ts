import { createHash, randomUUID } from 'node:crypto';
import type { NativeStoreTransactionCoordinator, NativeStoreTransactionPrecondition } from '../nativeStoreTransactionCoordinator.ts';
import type { NativeReceiptDirectoryCapability, NativeReceiptFileCapability } from './nativeCapability.ts';
import type { OwnerSessionAuthorization } from './ownerSessionAdapter.ts';
import type { OwnerProofSigner } from './ownerProofLifecycle.ts';
import type { NativeOwnerProofKeyRegistry } from './ownerProofKeyRegistry.ts';
import type { OwnerProofTargetSetCapabilityV3 } from './ownerProofTargetSetV3.ts';

const SHA256 = /^[a-f0-9]{64}$/;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,160}$/;
const MAX_RECORD_BYTES = 64 * 1024;

function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}
function encode(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value), 'utf8');
}
function readAll(file: NativeReceiptFileCapability): Buffer {
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const chunk = file.read(Math.min(8192, MAX_RECORD_BYTES + 1 - total));
    if (!chunk.length) break;
    total += chunk.length;
    if (total > MAX_RECORD_BYTES) throw new Error('owner_proof_v3_ledger_record_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

/** Durable v3 nonce reservation, exact-payload issuance and one-time consumption ledger. */
export class NativeOwnerProofTargetSetV3Ledger {
  constructor(
    private readonly directory: NativeReceiptDirectoryCapability,
    private readonly coordinator: NativeStoreTransactionCoordinator,
    private readonly signer: OwnerProofSigner,
    private readonly keyRegistry: NativeOwnerProofKeyRegistry,
    private readonly now: () => number = Date.now,
  ) {
    directory.assertPrivate();
    coordinator.recover();
  }

  private prefix(authorizationId: string): string {
    if (!SAFE_ID.test(authorizationId)) throw new Error('owner_proof_v3_authorization_id_invalid');
    return `.owner-proof-v3-${sha256(authorizationId)}`;
  }
  private nonceName(nonce: string): string {
    if (!SAFE_ID.test(nonce)) throw new Error('owner_proof_v3_nonce_invalid');
    return `.owner-proof-v3-nonce-${sha256(nonce)}.reserved`;
  }
  private readRecord(name: string): Buffer | null {
    const metadata = this.directory.listEntries().find((entry) => entry.name === name);
    if (!metadata) return null;
    if (metadata.type !== 'file') throw new Error('owner_proof_v3_ledger_artifact_type_conflict');
    const file = this.directory.openReadArchive(name, metadata);
    try {
      const bytes = readAll(file);
      this.directory.assertArchiveEntryIdentity(name, file);
      file.assertUnchanged();
      return bytes;
    } finally { file.close(); }
  }

  private validateCapability(capability: OwnerProofTargetSetCapabilityV3): Buffer {
    if (!capability || !capability.payload || capability.payload.formatVersion !== 3 ||
        !SAFE_ID.test(capability.payload.authorizationId) || !SAFE_ID.test(capability.payload.nonce) ||
        !SAFE_ID.test(capability.keyId) || !SHA256.test(capability.payloadSha256) ||
        typeof capability.signatureBase64 !== 'string') {
      throw new Error('owner_proof_v3_capability_invalid');
    }
    const payloadBytes = encode(capability.payload);
    if (sha256(payloadBytes) !== capability.payloadSha256) {
      throw new Error('owner_proof_v3_payload_digest_mismatch');
    }
    const signature = Buffer.from(capability.signatureBase64, 'base64');
    if (!signature.length || signature.length > 4096 ||
        signature.toString('base64') !== capability.signatureBase64) {
      throw new Error('owner_proof_v3_signature_invalid');
    }
    return payloadBytes;
  }

  async reserveAndIssue(capability: OwnerProofTargetSetCapabilityV3): Promise<'recorded' | 'already_recorded'> {
    const payloadBytes = this.validateCapability(capability);
    const payload = capability.payload;
    if (payload.expiresAtMs <= this.now()) throw new Error('owner_proof_v3_expired');
    this.keyRegistry.assertCanSign(capability.keyId);
    if (!(await this.signer.verify(payloadBytes, Buffer.from(capability.signatureBase64, 'base64'), capability.keyId))) {
      throw new Error('owner_proof_v3_signature_verification_failed');
    }
    this.keyRegistry.assertCanSign(capability.keyId);
    const prefix = this.prefix(payload.authorizationId);
    const reservation = encode({
      formatVersion: 3,
      authorizationId: payload.authorizationId,
      payloadSha256: capability.payloadSha256,
      payload: capability.payload,
    });
    const nonce = encode({
      formatVersion: 3,
      nonceSha256: sha256(payload.nonce),
      authorizationId: payload.authorizationId,
      payloadSha256: capability.payloadSha256,
    });
    const issued = encode({
      formatVersion: 3,
      authorizationId: payload.authorizationId,
      payloadSha256: capability.payloadSha256,
      payload: capability.payload,
      keyId: capability.keyId,
      signatureBase64: capability.signatureBase64,
    });
    const entries = [
      { name: `${prefix}.reserved`, bytes: reservation, expectedCurrentSha256: null },
      { name: this.nonceName(payload.nonce), bytes: nonce, expectedCurrentSha256: null },
      { name: `${prefix}.issued`, bytes: issued, expectedCurrentSha256: null },
    ];
    const priorEntries = entries.map((entry) => this.readRecord(entry.name));
    for (let index = 0; index < entries.length; index += 1) {
      if (priorEntries[index] && !priorEntries[index]!.equals(entries[index].bytes)) {
        throw new Error('owner_proof_v3_lifecycle_record_conflict');
      }
    }
    if (priorEntries.every((prior, index) => prior?.equals(entries[index].bytes))) return 'already_recorded';
    try {
      this.coordinator.commit(entries, [this.keyRegistry.transactionPrecondition(capability.keyId)]);
      return 'recorded';
    } catch (error) {
      if ((error as { code?: unknown })?.code !== 'CONFLICT') throw error;
      const allExact = entries.every((entry) => this.readRecord(entry.name)?.equals(entry.bytes));
      if (allExact) return 'already_recorded';
      throw error;
    }
  }

  async consume(
    capability: OwnerProofTargetSetCapabilityV3,
    authorization: OwnerSessionAuthorization,
  ): Promise<'consumed' | 'already_consumed'> {
    const payloadBytes = this.validateCapability(capability);
    const payload = capability.payload;
    if (authorization.ok !== true ||
        authorization.authorizationId !== payload.authorizationId ||
        authorization.nonce !== payload.nonce ||
        authorization.principalId !== payload.principalId ||
        authorization.provider !== payload.provider ||
        authorization.sessionBindingSha256 !== payload.sessionBindingSha256 ||
        authorization.operation !== payload.operation ||
        authorization.archiveId !== payload.archiveId ||
        authorization.generation !== payload.generation ||
        authorization.manifestSha256 !== payload.manifestSha256 ||
        authorization.issuedAtMs !== payload.issuedAtMs ||
        authorization.expiresAtMs !== payload.expiresAtMs ||
        payload.expiresAtMs <= this.now()) {
      throw new Error('owner_proof_v3_current_authorization_mismatch');
    }
    const prefix = this.prefix(payload.authorizationId);
    const reserved = this.readRecord(`${prefix}.reserved`);
    const nonce = this.readRecord(this.nonceName(payload.nonce));
    const issued = this.readRecord(`${prefix}.issued`);
    if (!reserved || !nonce || !issued) throw new Error('owner_proof_v3_lifecycle_incomplete');
    const expectedReservation = encode({
      formatVersion: 3, authorizationId: payload.authorizationId,
      payloadSha256: capability.payloadSha256, payload,
    });
    const expectedNonce = encode({
      formatVersion: 3, nonceSha256: sha256(payload.nonce),
      authorizationId: payload.authorizationId, payloadSha256: capability.payloadSha256,
    });
    const expectedIssue = encode({
      formatVersion: 3, authorizationId: payload.authorizationId,
      payloadSha256: capability.payloadSha256, payload,
      keyId: capability.keyId, signatureBase64: capability.signatureBase64,
    });
    if (!reserved.equals(expectedReservation) || !nonce.equals(expectedNonce) || !issued.equals(expectedIssue)) {
      throw new Error('owner_proof_v3_lifecycle_record_mismatch');
    }
    this.keyRegistry.assertCanVerify(capability.keyId);
    if (!(await this.signer.verify(payloadBytes, Buffer.from(capability.signatureBase64, 'base64'), capability.keyId))) {
      throw new Error('owner_proof_v3_signature_verification_failed');
    }
    this.keyRegistry.assertCanVerify(capability.keyId);
    const consumedName = `${prefix}.consumed`;
    const existing = this.readRecord(consumedName);
    if (existing) {
      let record: { formatVersion?: number; payloadSha256?: string; consumedAtMs?: number; consumeId?: string };
      try { record = JSON.parse(existing.toString('utf8')) as typeof record; }
      catch { throw new Error('owner_proof_v3_consumption_corrupt'); }
      if (record.formatVersion !== 3 || record.payloadSha256 !== capability.payloadSha256 ||
          !Number.isSafeInteger(record.consumedAtMs) || !SAFE_ID.test(record.consumeId || '')) {
        throw new Error('owner_proof_v3_consumption_conflict');
      }
      return 'already_consumed';
    }
    const consumedAtMs = this.now();
    if (!Number.isSafeInteger(consumedAtMs) || consumedAtMs < payload.issuedAtMs || consumedAtMs >= payload.expiresAtMs) {
      throw new Error('owner_proof_v3_expired');
    }
    const bytes = encode({ formatVersion: 3, payloadSha256: capability.payloadSha256, consumedAtMs, consumeId: randomUUID() });
    try {
      this.coordinator.commit(
        [{ name: consumedName, bytes, expectedCurrentSha256: null }],
        [this.keyRegistry.transactionPrecondition(capability.keyId)],
      );
      return 'consumed';
    } catch (error) {
      if ((error as { code?: unknown })?.code !== 'CONFLICT') throw error;
      const winner = this.readRecord(consumedName);
      if (!winner) throw error;
      let record: { formatVersion?: number; payloadSha256?: string; consumedAtMs?: number; consumeId?: string };
      try { record = JSON.parse(winner.toString('utf8')) as typeof record; }
      catch { throw error; }
      if (record.formatVersion === 3 && record.payloadSha256 === capability.payloadSha256 &&
          Number.isSafeInteger(record.consumedAtMs) && SAFE_ID.test(record.consumeId || '')) return 'already_consumed';
      throw error;
    }
  }

  assertConsumed(payloadSha256: string, authorizationId: string): void {
    if (!SHA256.test(payloadSha256)) throw new Error('owner_proof_v3_payload_digest_invalid');
    const bytes = this.readRecord(`${this.prefix(authorizationId)}.consumed`);
    if (!bytes) throw new Error('owner_proof_v3_not_consumed');
    let record: { formatVersion?: number; payloadSha256?: string; consumedAtMs?: number; consumeId?: string };
    try { record = JSON.parse(bytes.toString('utf8')) as typeof record; }
    catch { throw new Error('owner_proof_v3_consumption_corrupt'); }
    if (record.formatVersion !== 3 || record.payloadSha256 !== payloadSha256 ||
        !Number.isSafeInteger(record.consumedAtMs) || !SAFE_ID.test(record.consumeId || '')) {
      throw new Error('owner_proof_v3_consumption_mismatch');
    }
  }

  transactionPrecondition(payloadSha256: string, authorizationId: string): NativeStoreTransactionPrecondition {
    this.assertConsumed(payloadSha256, authorizationId);
    const name = `${this.prefix(authorizationId)}.consumed`;
    const bytes = this.readRecord(name);
    if (!bytes) throw new Error('owner_proof_v3_not_consumed');
    return { name, expectedSha256: sha256(bytes) };
  }
}
