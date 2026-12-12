/**
 * Isolated prototype only. Not imported by RecursiveEarthStore or any route.
 *
 * Single-writer append-only journal. Reads stream the file and retain only the
 * current chain head plus records for the requested transaction ID.
 * This prototype deliberately does not implement compaction or production
 * cross-process locking.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import readline from 'node:readline';

export type JournalStatus = 'PREPARED' | 'COMMITTED' | 'ABORTED';

export interface JournalRecord {
  sequence: number;
  transaction_id: string;
  actor_id: string;
  request_fingerprint: string;
  status: JournalStatus;
  state_commit_id: string | null;
  committed_at: string;
  previous_hash: string;
  record_hash: string;
}

export interface JournalLookup {
  records: JournalRecord[];
  latest: JournalRecord | null;
  head_sequence: number;
  head_hash: string;
}

export class JournalCorruptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JournalCorruptionError';
  }
}

const GENESIS_HASH = '0'.repeat(64);
const FINGERPRINT_RE = /^[a-f0-9]{64}$/i;
const HASH_RE = /^[a-f0-9]{64}$/i;

function canonicalRecord(record: Omit<JournalRecord, 'record_hash'>): string {
  return JSON.stringify({
    sequence: record.sequence,
    transaction_id: record.transaction_id,
    actor_id: record.actor_id,
    request_fingerprint: record.request_fingerprint,
    status: record.status,
    state_commit_id: record.state_commit_id,
    committed_at: record.committed_at,
    previous_hash: record.previous_hash,
  });
}

function hashRecord(record: Omit<JournalRecord, 'record_hash'>): string {
  return crypto.createHash('sha256').update(canonicalRecord(record)).digest('hex');
}

function validateShape(value: unknown): asserts value is JournalRecord {
  if (!value || typeof value !== 'object') throw new JournalCorruptionError('Journal record is not an object');
  const record = value as Partial<JournalRecord>;
  if (!Number.isSafeInteger(record.sequence) || (record.sequence ?? 0) < 1) {
    throw new JournalCorruptionError('Journal sequence is invalid');
  }
  if (typeof record.transaction_id !== 'string' || !record.transaction_id.trim()) {
    throw new JournalCorruptionError('Journal transaction ID is invalid');
  }
  if (typeof record.actor_id !== 'string' || !record.actor_id.trim()) {
    throw new JournalCorruptionError('Journal actor ID is invalid');
  }
  if (typeof record.request_fingerprint !== 'string' || !FINGERPRINT_RE.test(record.request_fingerprint)) {
    throw new JournalCorruptionError('Journal request fingerprint is invalid');
  }
  if (!['PREPARED', 'COMMITTED', 'ABORTED'].includes(String(record.status))) {
    throw new JournalCorruptionError('Journal status is invalid');
  }
  if (!(record.state_commit_id === null || (typeof record.state_commit_id === 'string' && record.state_commit_id.length > 0))) {
    throw new JournalCorruptionError('Journal state commit ID is invalid');
  }
  if (typeof record.committed_at !== 'string' || !Number.isFinite(Date.parse(record.committed_at))) {
    throw new JournalCorruptionError('Journal timestamp is invalid');
  }
  if (typeof record.previous_hash !== 'string' || !HASH_RE.test(record.previous_hash)) {
    throw new JournalCorruptionError('Journal previous hash is invalid');
  }
  if (typeof record.record_hash !== 'string' || !HASH_RE.test(record.record_hash)) {
    throw new JournalCorruptionError('Journal record hash is invalid');
  }
}

export class IsolatedReceiptJournal {
  private writeTail: Promise<void> = Promise.resolve();

  constructor(readonly filePath: string) {
    this.filePath = path.resolve(filePath);
  }

  private async scan(transactionId?: string): Promise<JournalLookup> {
    if (!fs.existsSync(this.filePath)) {
      return { records: [], latest: null, head_sequence: 0, head_hash: GENESIS_HASH };
    }

    const stat = fs.statSync(this.filePath);
    if (!stat.isFile()) throw new JournalCorruptionError('Journal path is not a regular file');
    if (stat.size === 0) return { records: [], latest: null, head_sequence: 0, head_hash: GENESIS_HASH };

    const fd = fs.openSync(this.filePath, 'r');
    try {
      const lastByte = Buffer.alloc(1);
      fs.readSync(fd, lastByte, 0, 1, stat.size - 1);
      if (lastByte[0] !== 10) throw new JournalCorruptionError('Journal ends with an incomplete record');
    } finally {
      fs.closeSync(fd);
    }

    let sequence = 0;
    let previousHash = GENESIS_HASH;
    let latest: JournalRecord | null = null;
    const matches: JournalRecord[] = [];
    const input = readline.createInterface({
      input: createReadStream(this.filePath, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    });

    try {
      for await (const line of input) {
        if (!line) throw new JournalCorruptionError('Journal contains an empty record');
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          throw new JournalCorruptionError(`Journal record ${sequence + 1} is not valid JSON`);
        }
        validateShape(parsed);
        const record = parsed;
        if (record.sequence !== sequence + 1) throw new JournalCorruptionError('Journal sequence gap or rollback detected');
        if (record.previous_hash !== previousHash) throw new JournalCorruptionError('Journal hash-chain predecessor mismatch');
        const { record_hash: _ignored, ...unsigned } = record;
        if (hashRecord(unsigned) !== record.record_hash) throw new JournalCorruptionError('Journal record hash mismatch');
        sequence = record.sequence;
        previousHash = record.record_hash;
        if (transactionId !== undefined && record.transaction_id === transactionId) {
          matches.push(record);
          latest = record;
        }
      }
    } finally {
      input.close();
    }
    return { records: matches, latest, head_sequence: sequence, head_hash: previousHash };
  }

  lookup(transactionId: string): Promise<JournalLookup> {
    if (!transactionId.trim()) throw new TypeError('transactionId is required');
    return this.scan(transactionId);
  }

  append(input: {
    transaction_id: string;
    actor_id: string;
    request_fingerprint: string;
    status: JournalStatus;
    state_commit_id?: string | null;
    committed_at?: string;
  }): Promise<JournalRecord> {
    if (typeof input.transaction_id !== 'string' || !input.transaction_id.trim()) {
      return Promise.reject(new TypeError('transaction_id is required'));
    }
    if (typeof input.actor_id !== 'string' || !input.actor_id.trim()) {
      return Promise.reject(new TypeError('actor_id is required'));
    }
    if (typeof input.request_fingerprint !== 'string' || !FINGERPRINT_RE.test(input.request_fingerprint)) {
      return Promise.reject(new TypeError('request_fingerprint must be a 64-character hexadecimal digest'));
    }
    if (input.committed_at !== undefined && !Number.isFinite(Date.parse(input.committed_at))) {
      return Promise.reject(new TypeError('committed_at must be a valid timestamp'));
    }
    const operation = this.writeTail.then(async () => {
      const head = await this.scan(input.transaction_id);
      const prior = head.latest;
      if (!prior && input.status !== 'PREPARED') {
        throw new Error('A transaction must be PREPARED before it can finish');
      }
      if (prior && (prior.status !== 'PREPARED' || input.status === 'PREPARED')) {
        throw new Error('Transaction already has a terminal or duplicate preparation record');
      }
      if (prior && (prior.actor_id !== input.actor_id || prior.request_fingerprint !== input.request_fingerprint)) {
        throw new Error('Transaction identity or fingerprint changed between journal states');
      }
      if (!prior && input.status !== 'PREPARED') throw new Error('Missing PREPARED record');
      if (input.status === 'COMMITTED' && !input.state_commit_id) {
        throw new Error('COMMITTED record requires a state_commit_id');
      }
      if (input.status !== 'COMMITTED' && input.state_commit_id != null) {
        throw new Error('Only COMMITTED records may carry a state_commit_id');
      }

      const unsigned = {
        sequence: head.head_sequence + 1,
        transaction_id: input.transaction_id,
        actor_id: input.actor_id,
        request_fingerprint: input.request_fingerprint,
        status: input.status,
        state_commit_id: input.state_commit_id ?? null,
        committed_at: input.committed_at ?? new Date().toISOString(),
        previous_hash: head.head_hash,
      };
      const record: JournalRecord = { ...unsigned, record_hash: hashRecord(unsigned) };
      const line = Buffer.from(`${JSON.stringify(record)}\\n`, 'utf8');
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const existed = fs.existsSync(this.filePath);
      const fd = fs.openSync(this.filePath, 'a', 0o600);
      try {
        fs.fchmodSync(fd, 0o600);
        let offset = 0;
        while (offset < line.length) {
          const written = fs.writeSync(fd, line, offset, line.length - offset);
          if (written <= 0) throw new Error('Journal append made no forward progress');
          offset += written;
        }
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      if (!existed) {
        const dirFd = fs.openSync(path.dirname(this.filePath), 'r');
        try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
      }
      return record;
    });
    this.writeTail = operation.then(() => undefined, () => undefined);
    return operation;
  }

  verify(): Promise<{ valid: true; head_sequence: number; head_hash: string }> {
    return this.scan().then(({ head_sequence, head_hash }) => ({
      valid: true as const,
      head_sequence,
      head_hash,
    }));
  }
}
