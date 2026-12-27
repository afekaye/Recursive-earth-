import { createHash } from 'node:crypto';
import type { NativeStoreTransactionCoordinator } from '../nativeStoreTransactionCoordinator.ts';
import type { NativeReceiptDirectoryCapability, NativeReceiptFileCapability } from './nativeCapability.ts';

const SAFE_KEY_ID = /^[A-Za-z0-9._:-]{1,160}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_RECORD_BYTES = 16 * 1024;

export type OwnerProofKeyState = 'active' | 'retired' | 'revoked' | 'unknown';

export interface OwnerProofKeyStateRecord {
  readonly formatVersion: 1;
  readonly keyId: string;
  readonly state: Exclude<OwnerProofKeyState, 'unknown'>;
  readonly generation: number;
  readonly changedAtMs: number;
  readonly previousRecordSha256: string | null;
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function readAll(file: NativeReceiptFileCapability): Buffer {
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const chunk = file.read(Math.min(4096, MAX_RECORD_BYTES + 1 - total));
    if (chunk.length === 0) break;
    total += chunk.length;
    if (total > MAX_RECORD_BYTES) throw new Error('owner_proof_key_state_record_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

/**
 * Durable key lifecycle metadata. This registry stores public key identifiers
 * and lifecycle state only; signing/verification key material remains in the
 * caller's secret-backed signer provider.
 *
 * State transitions are monotonic: unknown -> active -> retired -> revoked,
 * with active -> revoked also allowed. Retired keys may verify existing
 * capabilities but may not issue new ones. Revoked and unknown keys fail closed.
 */
export class NativeOwnerProofKeyRegistry {
  constructor(
    private readonly directory: NativeReceiptDirectoryCapability,
    private readonly coordinator: NativeStoreTransactionCoordinator,
    private readonly now: () => number = Date.now,
  ) {
    directory.assertPrivate();
  }

  private recordName(keyId: string): string {
    if (!SAFE_KEY_ID.test(keyId)) throw new Error('owner_proof_key_id_invalid');
    return `.owner-proof-key-${createHash('sha256').update(keyId).digest('hex')}.state`;
  }

  private readBytes(keyId: string): Buffer | null {
    const name = this.recordName(keyId);
    const metadata = this.directory.listEntries().find((entry) => entry.name === name);
    if (!metadata) return null;
    if (metadata.type !== 'file') throw new Error('owner_proof_key_state_artifact_type_conflict');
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

  private decode(keyId: string, bytes: Buffer): OwnerProofKeyStateRecord {
    let value: unknown;
    try { value = JSON.parse(bytes.toString('utf8')); }
    catch { throw new Error('owner_proof_key_state_corrupt'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('owner_proof_key_state_corrupt');
    }
    const record = value as Partial<OwnerProofKeyStateRecord>;
    if (record.formatVersion !== 1 || record.keyId !== keyId ||
        (record.state !== 'active' && record.state !== 'retired' && record.state !== 'revoked') ||
        !Number.isSafeInteger(record.generation) || (record.generation as number) < 1 ||
        !Number.isSafeInteger(record.changedAtMs) ||
        !(record.previousRecordSha256 === null || SHA256.test(record.previousRecordSha256))) {
      throw new Error('owner_proof_key_state_corrupt');
    }
    return Object.freeze(record as OwnerProofKeyStateRecord);
  }

  get(keyId: string): OwnerProofKeyStateRecord | null {
    const bytes = this.readBytes(keyId);
    return bytes ? this.decode(keyId, bytes) : null;
  }

  state(keyId: string): OwnerProofKeyState {
    return this.get(keyId)?.state ?? 'unknown';
  }

  /** Register a new key ID as active. Existing IDs can never be reactivated. */
  registerActive(keyId: string): OwnerProofKeyStateRecord {
    if (this.get(keyId)) throw new Error('owner_proof_key_already_registered');
    return this.transition(keyId, 'active', 0);
  }

  retire(keyId: string, expectedGeneration: number): OwnerProofKeyStateRecord {
    return this.transition(keyId, 'retired', expectedGeneration);
  }

  revoke(keyId: string, expectedGeneration: number): OwnerProofKeyStateRecord {
    return this.transition(keyId, 'revoked', expectedGeneration);
  }

  private transition(
    keyId: string,
    next: Exclude<OwnerProofKeyState, 'unknown'>,
    expectedGeneration: number,
  ): OwnerProofKeyStateRecord {
    const name = this.recordName(keyId);
    const priorBytes = this.readBytes(keyId);
    const prior = priorBytes ? this.decode(keyId, priorBytes) : null;
    if (!Number.isSafeInteger(expectedGeneration) ||
        (prior?.generation ?? 0) !== expectedGeneration) {
      throw new Error('owner_proof_key_state_generation_conflict');
    }
    const allowed = prior === null
      ? next === 'active'
      : (prior.state === 'active' && (next === 'retired' || next === 'revoked')) ||
        (prior.state === 'retired' && next === 'revoked');
    if (!allowed) throw new Error('owner_proof_key_state_transition_denied');
    const changedAtMs = this.now();
    if (!Number.isSafeInteger(changedAtMs) || changedAtMs < 0) {
      throw new Error('owner_proof_key_state_clock_invalid');
    }
    const record: OwnerProofKeyStateRecord = Object.freeze({
      formatVersion: 1,
      keyId,
      state: next,
      generation: expectedGeneration + 1,
      changedAtMs,
      previousRecordSha256: priorBytes ? sha256(priorBytes) : null,
    });
    const bytes = Buffer.from(JSON.stringify(record), 'utf8');
    this.coordinator.commit([{
      name,
      bytes,
      expectedCurrentSha256: priorBytes ? sha256(priorBytes) : null,
    }]);
    return record;
  }

  assertCanSign(keyId: string): void {
    if (this.state(keyId) !== 'active') throw new Error('owner_proof_signing_key_not_active');
  }

  assertCanVerify(keyId: string): void {
    const state = this.state(keyId);
    if (state !== 'active' && state !== 'retired') {
      throw new Error('owner_proof_verification_key_not_trusted');
    }
  }
}
