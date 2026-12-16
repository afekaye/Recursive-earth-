/**
 * Provider-neutral transactional adapter boundary for completion-agent tasks.
 *
 * This is an isolated contract prototype. It grants no authority, performs no I/O,
 * selects no provider, and is not wired to RecursiveEarthStore or production routes.
 */
import type { CompletionTask, CompletionTaskEvent } from './completionAgent';

export interface AdapterReadBackReceipt {
  task_id: string;
  task_revision: number;
  task_digest: string;
  event_ids: string[];
  event_digest: string;
}

export interface AdapterCommitReceipt {
  transaction_id: string;
  resulting_revision: number;
  read_back: AdapterReadBackReceipt;
}

export type AdapterMutationOutcome =
  | { status: 'committed'; receipt: AdapterCommitReceipt }
  | { status: 'conflict'; expected_revision: number; observed_revision: number | null }
  | { status: 'failed_before_commit'; error_code: string }
  | { status: 'commit_uncertain'; transaction_id: string; idempotency_key: string };

export type AdapterReconciliation =
  | { status: 'committed'; receipt: AdapterCommitReceipt }
  | { status: 'not_committed'; transaction_id: string }
  | { status: 'unresolved'; transaction_id: string };

export interface CreateTaskTransaction {
  task: CompletionTask;
  event: CompletionTaskEvent;
  idempotency_key: string;
  request_digest: string;
}

export interface CommitTaskTransitionTransaction {
  task_id: string;
  expected_revision: number;
  next_task: CompletionTask;
  event: CompletionTaskEvent;
  idempotency_key: string;
  request_digest: string;
}

/**
 * Implementations must atomically commit task state, lifecycle event and
 * idempotency record. A conflict or pre-commit failure must have no side effect.
 * A commit_uncertain result must be reconciled by transaction/idempotency key
 * before callers retry or permit any downstream side effect.
 *
 * Implementations must additionally document isolation, durability, fencing,
 * failover, backup/restore and anti-rollback guarantees. A local adapter must
 * qualify each supported OS; a multi-host claim requires multi-host tests.
 */
export interface CompletionAgentTransactionalAdapter {
  createTask(command: CreateTaskTransaction): Promise<AdapterMutationOutcome>;
  commitTaskTransition(command: CommitTaskTransitionTransaction): Promise<AdapterMutationOutcome>;
  readTask(taskId: string): Promise<CompletionTask | null>;
  readTaskEvents(taskId: string): Promise<CompletionTaskEvent[]>;
  reconcileTransaction(transactionId: string): Promise<AdapterReconciliation>;
}


import { TextDecoder } from 'node:util';

export interface RawJsonValidationLimits {
  maxDepth?: number;
  maxMembers?: number;
  maxTokens?: number;
}

const DEFAULT_RAW_JSON_LIMITS: Required<RawJsonValidationLimits> = {
  maxDepth: 256,
  maxMembers: 250_000,
  maxTokens: 1_000_000,
};

/**
 * Decode raw UTF-8 bytes without replacement characters. A leading UTF-8 BOM
 * is explicitly rejected (network JSON must not carry one).
 */
export function decodeStrictJsonUtf8(bytes: Uint8Array, maxBytes: number): string {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('JSON input must be raw bytes');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError('Invalid JSON byte limit');
  if (bytes.byteLength > maxBytes) throw new RangeError('JSON byte limit exceeded');
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new SyntaxError('Invalid UTF-8 in JSON request body');
  }
  if (decoded.charCodeAt(0) === 0xfeff) throw new SyntaxError('UTF-8 BOM is not permitted in JSON request bodies');
  return decoded;
}

/**
 * Raw-byte entry point for the isolated parser prototype. The caller must pass
 * the route-specific byte cap (10 MiB global JSON or 64 MiB backup preview).
 */
export function validateRawJsonBytes(
  bytes: Uint8Array,
  maxBytes: number,
  limits?: RawJsonValidationLimits,
): string {
  const decoded = decodeStrictJsonUtf8(bytes, maxBytes);
  assertNoDuplicateJsonMemberNames(decoded, limits);
  return decoded;
}

/**
 * Validate raw JSON syntax and reject duplicate object member names before the
 * caller invokes JSON.parse. This is an isolated prototype helper: production
 * request parsing must call it on the raw request bytes before Express parses
 * the body. Duplicate detection compares decoded member names, so "a" and
 * "\\u0061" are treated as the same name.
 */
export function assertNoDuplicateJsonMemberNames(jsonText: string, limits?: RawJsonValidationLimits): void {
  if (typeof jsonText !== 'string') throw new TypeError('JSON input must be a string');
  const effective = { ...DEFAULT_RAW_JSON_LIMITS, ...limits };
  for (const [name, value] of Object.entries(effective)) {
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`Invalid JSON ${name} limit`);
  }
  let totalMembers = 0;
  let totalTokens = 0;
  let offset = 0;
  const fail = (message: string): never => {
    throw new SyntaxError(`${message} at offset ${offset}`);
  };
  const skipWhitespace = (): void => {
    while (offset < jsonText.length && (
      jsonText.charCodeAt(offset) === 0x20 ||
      jsonText.charCodeAt(offset) === 0x09 ||
      jsonText.charCodeAt(offset) === 0x0a ||
      jsonText.charCodeAt(offset) === 0x0d
    )) offset += 1;
  };
  const parseString = (): string => {
    const start = offset;
    if (jsonText[offset] !== '"') return fail('Expected JSON string');
    offset += 1;
    while (offset < jsonText.length) {
      const code = jsonText.charCodeAt(offset);
      if (code === 0x22) {
        offset += 1;
        try {
          return JSON.parse(jsonText.slice(start, offset)) as string;
        } catch {
          return fail('Invalid JSON string');
        }
      }
      if (code < 0x20) return fail('Unescaped control character in JSON string');
      if (code === 0x5c) {
        offset += 1;
        const escaped = jsonText[offset];
        if (escaped === undefined) return fail('Incomplete JSON escape');
        if ('"\\\\/bfnrt'.includes(escaped)) {
          offset += 1;
          continue;
        }
        if (escaped === 'u') {
          const hex = jsonText.slice(offset + 1, offset + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return fail('Invalid Unicode escape');
          offset += 5;
          continue;
        }
        return fail('Invalid JSON escape');
      }
      offset += 1;
    }
    return fail('Unterminated JSON string');
  };
  const parseValue = (depth: number): void => {
    if (depth > effective.maxDepth) return fail('JSON nesting limit exceeded');
    totalTokens += 1;
    if (totalTokens > effective.maxTokens) return fail('JSON token budget exceeded');
    skipWhitespace();
    const current = jsonText[offset];
    if (current === '"') {
      parseString();
      return;
    }
    if (current === '{') {
      offset += 1;
      skipWhitespace();
      if (jsonText[offset] === '}') {
        offset += 1;
        return;
      }
      const names = new Set<string>();
      while (true) {
        skipWhitespace();
        const name = parseString();
        totalMembers += 1;
        totalTokens += 1;
        if (totalMembers > effective.maxMembers) return fail('JSON aggregate member budget exceeded');
        if (totalTokens > effective.maxTokens) return fail('JSON token budget exceeded');
        if (names.has(name)) return fail('Duplicate JSON object member name');
        names.add(name);
        skipWhitespace();
        if (jsonText[offset] !== ':') return fail('Expected colon after JSON object member name');
        offset += 1;
        parseValue(depth + 1);
        skipWhitespace();
        if (jsonText[offset] === '}') {
          offset += 1;
          return;
        }
        if (jsonText[offset] !== ',') return fail('Expected comma or closing brace');
        offset += 1;
      }
    }
    if (current === '[') {
      offset += 1;
      skipWhitespace();
      if (jsonText[offset] === ']') {
        offset += 1;
        return;
      }
      while (true) {
        parseValue(depth + 1);
        skipWhitespace();
        if (jsonText[offset] === ']') {
          offset += 1;
          return;
        }
        if (jsonText[offset] !== ',') return fail('Expected comma or closing bracket');
        offset += 1;
      }
    }
    for (const literal of ['true', 'false', 'null']) {
      if (jsonText.startsWith(literal, offset)) {
        offset += literal.length;
        return;
      }
    }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(jsonText.slice(offset));
    if (number) {
      offset += number[0].length;
      return;
    }
    return fail('Expected JSON value');
  };

  parseValue(0);
  skipWhitespace();
  if (offset !== jsonText.length) fail('Unexpected trailing JSON content');
}
