import { createHash } from 'node:crypto';

export interface OwnerProofTargetInput {
  readonly name: string;
  /** null means the target must be absent at commit time. */
  readonly expectedCurrentSha256: string | null;
  readonly bytes: Buffer;
}

export interface OwnerProofTargetDescriptor {
  readonly name: string;
  readonly expectedCurrentSha256: string | null;
  readonly resultSha256: string;
  readonly resultByteLength: number;
}

export interface CanonicalOwnerProofTargetSet {
  readonly entries: readonly OwnerProofTargetInput[];
  readonly descriptors: readonly OwnerProofTargetDescriptor[];
  readonly targetSetIdentitySha256: string;
  readonly predecessorSetSha256: string;
  readonly resultSetSha256: string;
}

/** The coordinator accepts at most eight operations; one slot is reserved for the receipt. */
export const MAX_OWNER_PROOF_TARGETS = 7;
/** Match the existing native store coordinator's per-file bound and bound aggregate memory use. */
export const MAX_OWNER_PROOF_TARGET_BYTES = 128 * 1024 * 1024;
export const MAX_OWNER_PROOF_TARGET_SET_BYTES = 128 * 1024 * 1024;

const SAFE_SHA256 = /^[a-f0-9]{64}$/;
const SAFE_TARGET_NAME = /^[A-Za-z0-9._-]{1,180}$/;
const RESERVED_TARGET_NAMES = new Set([
  're-store-transaction.json',
  're-store-transaction-v2.json',
]);

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function digest(domain: string, value: unknown): string {
  return createHash('sha256')
    .update(domain, 'utf8')
    .update(JSON.stringify(value), 'utf8')
    .digest('hex');
}

/**
 * Validate and canonicalize a signed multi-target effect scope.
 *
 * Canonical arrays intentionally use positional fields and JSON's compact
 * encoding: names are UTF-8 bytewise sorted, null is explicit, and field order
 * is fixed. The domain prefixes prevent cross-purpose digest substitution.
 */
export function canonicalizeOwnerProofTargetSet(
  input: readonly OwnerProofTargetInput[],
): CanonicalOwnerProofTargetSet {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_OWNER_PROOF_TARGETS) {
    throw new Error('owner_proof_target_set_count_invalid');
  }

  const names = new Set<string>();
  let aggregateBytes = 0;
  const entries = input.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
        typeof entry.name !== 'string' || !SAFE_TARGET_NAME.test(entry.name) ||
        entry.name === '.' || entry.name === '..' ||
        RESERVED_TARGET_NAMES.has(entry.name) ||
        entry.name.startsWith('.owner-proof-') ||
        entry.name.startsWith('.re-store-stage-') ||
        names.has(entry.name) ||
        (entry.expectedCurrentSha256 !== null &&
          (typeof entry.expectedCurrentSha256 !== 'string' || !SAFE_SHA256.test(entry.expectedCurrentSha256))) ||
        !Buffer.isBuffer(entry.bytes) || entry.bytes.length > MAX_OWNER_PROOF_TARGET_BYTES) {
      throw new Error('owner_proof_target_set_entry_invalid');
    }
    names.add(entry.name);
    aggregateBytes += entry.bytes.length;
    if (!Number.isSafeInteger(aggregateBytes) || aggregateBytes > MAX_OWNER_PROOF_TARGET_SET_BYTES) {
      throw new Error('owner_proof_target_set_size_limit');
    }
    return {
      name: entry.name,
      expectedCurrentSha256: entry.expectedCurrentSha256,
      bytes: entry.bytes,
    };
  });

  entries.sort((left, right) => Buffer.compare(
    Buffer.from(left.name, 'utf8'),
    Buffer.from(right.name, 'utf8'),
  ));

  const descriptors: OwnerProofTargetDescriptor[] = entries.map((entry) => ({
    name: entry.name,
    expectedCurrentSha256: entry.expectedCurrentSha256,
    resultSha256: sha256(entry.bytes),
    resultByteLength: entry.bytes.length,
  }));

  const targetSetIdentitySha256 = digest(
    'RE-OWNER-PROOF-TARGET-SET-V1\n',
    descriptors.map(({ name }) => [name]),
  );
  const predecessorSetSha256 = digest(
    'RE-OWNER-PROOF-PREDECESSOR-SET-V1\n',
    descriptors.map(({ name, expectedCurrentSha256 }) => [name, expectedCurrentSha256]),
  );
  const resultSetSha256 = digest(
    'RE-OWNER-PROOF-RESULT-SET-V1\n',
    descriptors.map(({ name, expectedCurrentSha256, resultSha256, resultByteLength }) =>
      [name, expectedCurrentSha256, resultSha256, resultByteLength]),
  );

  return {
    entries,
    descriptors,
    targetSetIdentitySha256,
    predecessorSetSha256,
    resultSetSha256,
  };
}
