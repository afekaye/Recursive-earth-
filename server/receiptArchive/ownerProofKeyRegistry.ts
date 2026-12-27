import { createHash } from 'node:crypto';
import type { NativeStoreTransactionCoordinator, NativeStoreTransactionPrecondition } from '../nativeStoreTransactionCoordinator.ts';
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

  private keyPrefix(keyId: string): string {
    if (!SAFE_KEY_ID.test(keyId)) throw new Error('owner_proof_key_id_invalid');
    return `.owner-proof-key-${createHash('sha256').update(keyId).digest('hex')}-`;
  }

  private recordName(keyId: string, generation: number): string {
    return `${this.keyPrefix(keyId)}${generation}.state`;
  }

  private headName(keyId: string): string {
    return `${this.keyPrefix(keyId)}head`;
  }

  private readOptionalRecord(name: string): Buffer | null {
    const metadata = this.directory.listEntries().find((entry) => entry.name === name);
    if (!metadata) return null;
    if (metadata.type !== 'file') throw new Error('owner_proof_key_state_artifact_type_conflict');
    return this.readRecordBytes(name);
  }

  private readRecordBytes(name: string): Buffer {
    const metadata = this.directory.listEntries().find((entry) => entry.name === name);
    if (!metadata || metadata.type !== 'file') throw new Error('owner_proof_key_state_artifact_missing_or_invalid');
    const file = this.directory.openReadArchive(name, metadata);
    try {
      const bytes = readAll(file);
      this.directory.assertArchiveEntryIdentity(name, file);
      file.assertUnchanged();
      return bytes;
    } finally { file.close(); }
  }

  private readChain(keyId: string): Array<{ record: OwnerProofKeyStateRecord; bytes: Buffer }> {
    const prefix = this.keyPrefix(keyId);
    const names = this.directory.listEntries()
      .map((entry) => entry.name)
      .filter((name) => name.startsWith(prefix) && name.endsWith('.state'))
      .sort((a, b) => {
        const an = Number(a.slice(prefix.length, -'.state'.length));
        const bn = Number(b.slice(prefix.length, -'.state'.length));
        return an - bn;
      });
    const chain: Array<{ record: OwnerProofKeyStateRecord; bytes: Buffer }> = [];
    let priorBytes: Buffer | null = null;
    for (let index = 0; index < names.length; index += 1) {
      const expectedGeneration = index + 1;
      const expectedName = this.recordName(keyId, expectedGeneration);
      if (names[index] !== expectedName) throw new Error('owner_proof_key_state_chain_gap_or_name_invalid');
      const bytes = this.readRecordBytes(names[index]);
      const record = this.decode(keyId, bytes);
      if (record.generation !== expectedGeneration ||
          record.previousRecordSha256 !== (priorBytes ? sha256(priorBytes) : null)) {
        throw new Error('owner_proof_key_state_chain_corrupt');
      }
      if (expectedGeneration === 1 && record.state !== 'active') {
        throw new Error('owner_proof_key_state_chain_corrupt');
      }
      if (expectedGeneration > 1) {
        const prior = chain[chain.length - 1].record;
        const allowed = (prior.state === 'active' && (record.state === 'retired' || record.state === 'revoked')) ||
          (prior.state === 'retired' && record.state === 'revoked');
        if (!allowed) throw new Error('owner_proof_key_state_chain_corrupt');
      }
      chain.push({ record, bytes });
      priorBytes = bytes;
    }
    const headBytes = this.readOptionalRecord(this.headName(keyId));
    if (chain.length === 0) {
      if (headBytes) throw new Error('owner_proof_key_state_head_without_history');
    } else {
      if (!headBytes) throw new Error('owner_proof_key_state_head_missing');
      let head: { formatVersion?: number; keyId?: string; generation?: number; state?: string; recordName?: string; recordSha256?: string };
      try { head = JSON.parse(headBytes.toString('utf8')) as typeof head; }
      catch { throw new Error('owner_proof_key_state_head_corrupt'); }
      const latest = chain[chain.length - 1];
      if (head.formatVersion !== 1 || head.keyId !== keyId || head.generation !== latest.record.generation ||
          head.state !== latest.record.state || head.recordName !== this.recordName(keyId, latest.record.generation) ||
          head.recordSha256 !== sha256(latest.bytes)) throw new Error('owner_proof_key_state_head_mismatch');
    }
    return chain;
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
        !(record.previousRecordSha256 === null || (typeof record.previousRecordSha256 === 'string' && SHA256.test(record.previousRecordSha256)))) {
      throw new Error('owner_proof_key_state_corrupt');
    }
    return Object.freeze(record as OwnerProofKeyStateRecord);
  }

  get(keyId: string): OwnerProofKeyStateRecord | null {
    const chain = this.readChain(keyId);
    return chain.length ? chain[chain.length - 1].record : null;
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
    const chain = this.readChain(keyId);
    const priorBytes = chain.length ? chain[chain.length - 1].bytes : null;
    const prior = chain.length ? chain[chain.length - 1].record : null;
    const name = this.recordName(keyId, expectedGeneration + 1);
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
    const headName = this.headName(keyId);
    const priorHead = this.readOptionalRecord(headName);
    const head = Buffer.from(JSON.stringify({
      formatVersion: 1,
      keyId,
      generation: record.generation,
      state: record.state,
      recordName: name,
      recordSha256: sha256(bytes),
    }), 'utf8');
    // The immutable generation and mutable current-head pointer publish in one
    // coordinator transaction. Effects assert the head digest under this same lock.
    this.coordinator.commit([
      { name, bytes, expectedCurrentSha256: null },
      { name: headName, bytes: head, expectedCurrentSha256: priorHead ? sha256(priorHead) : null },
    ]);
    return record;
  }

  /** Snapshot the current lifecycle head for an assertion-only coordinator precondition. */
  transactionPrecondition(keyId: string): NativeStoreTransactionPrecondition {
    const headName = this.headName(keyId);
    const headBytes = this.readOptionalRecord(headName);
    if (!headBytes) throw new Error('owner_proof_key_state_head_missing');
    // get() validates the full append-only chain and that the head names its latest record.
    if (!this.get(keyId)) throw new Error('owner_proof_key_state_unknown');
    return { name: headName, expectedSha256: sha256(headBytes) };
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
