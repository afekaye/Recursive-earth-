import express from 'express';

export const OFFLINE_RECONCILE_REQUEST_LIMIT = '1280kb';

export function createOfflineReconcileJsonParser() {
  return express.json({ limit: OFFLINE_RECONCILE_REQUEST_LIMIT });
}

export const OFFLINE_RECONCILE_LIMITS = Object.freeze({
  maxMutations: 50,
  maxMutationBytes: 256 * 1024,
  maxBatchBytes: 1024 * 1024,
});

export type OfflineReconcileValidationError = {
  status: 400 | 413;
  code: 'INVALID_BATCH' | 'BATCH_TOO_LARGE' | 'MUTATION_TOO_LARGE';
  message: string;
  index?: number;
  mutation_id?: string;
};

export type OfflineReconcileValidationResult =
  | { ok: true; mutations: Record<string, unknown>[]; batchBytes: number }
  | { ok: false; error: OfflineReconcileValidationError };

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DESCENDANT_ID_PATTERN = /^[A-Za-z0-9-]{1,128}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function serializedBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

/**
 * Validate the complete offline reconciliation batch before the store is called.
 * This bounds item count, serialized payload size, and downstream operation count.
 */
export function validateOfflineReconcileBatch(input: unknown): OfflineReconcileValidationResult {
  if (!Array.isArray(input) || input.length === 0) {
    return {
      ok: false,
      error: {
        status: 400,
        code: 'INVALID_BATCH',
        message: 'A non-empty mutations array is required.',
      },
    };
  }

  if (input.length > OFFLINE_RECONCILE_LIMITS.maxMutations) {
    return {
      ok: false,
      error: {
        status: 413,
        code: 'BATCH_TOO_LARGE',
        message: `A reconciliation batch may contain at most ${OFFLINE_RECONCILE_LIMITS.maxMutations} mutations.`,
      },
    };
  }

  const ids = new Set<string>();
  const transactionIds = new Set<string>();
  const mutations: Record<string, unknown>[] = [];
  let batchBytes = 2; // JSON array brackets.

  for (let index = 0; index < input.length; index += 1) {
    const mutation = input[index];
    if (!isRecord(mutation)) {
      return {
        ok: false,
        error: { status: 400, code: 'INVALID_BATCH', message: 'Each mutation must be a JSON object.', index },
      };
    }

    const id = mutation.id;
    const transactionId = mutation.transaction_id === undefined ? id : mutation.transaction_id;
    if (typeof id !== 'string' || !ID_PATTERN.test(id) ||
        typeof transactionId !== 'string' || !ID_PATTERN.test(transactionId)) {
      return {
        ok: false,
        error: {
          status: 400,
          code: 'INVALID_BATCH',
          message: 'Each mutation requires a valid id and transaction_id.',
          index,
          ...(typeof id === 'string' ? { mutation_id: id } : {}),
        },
      };
    }

    if (ids.has(id) || transactionIds.has(transactionId)) {
      return {
        ok: false,
        error: {
          status: 400,
          code: 'INVALID_BATCH',
          message: 'Duplicate mutation id or transaction_id in reconciliation batch.',
          index,
          mutation_id: id,
        },
      };
    }
    ids.add(id);
    transactionIds.add(transactionId);

    const endpoint = mutation.endpoint;
    const method = mutation.method;
    const validEndpoint =
      endpoint === '/api/descendants' ||
      (typeof endpoint === 'string' && /^\/api\/descendants\/[A-Za-z0-9-]{1,128}\/evolve$/.test(endpoint));
    if (!validEndpoint || method !== 'POST') {
      return {
        ok: false,
        error: {
          status: 400,
          code: 'INVALID_BATCH',
          message: 'Mutation endpoint or method is not permitted for offline reconciliation.',
          index,
          mutation_id: id,
        },
      };
    }

    if (!isRecord(mutation.payload)) {
      return {
        ok: false,
        error: {
          status: 400,
          code: 'INVALID_BATCH',
          message: 'Mutation payload must be a JSON object.',
          index,
          mutation_id: id,
        },
      };
    }

    if (mutation.base_revision !== undefined &&
        (!Number.isSafeInteger(mutation.base_revision) || (mutation.base_revision as number) < 1)) {
      return {
        ok: false,
        error: {
          status: 400,
          code: 'INVALID_BATCH',
          message: 'base_revision must be a positive safe integer when supplied.',
          index,
          mutation_id: id,
        },
      };
    }

    const itemBytes = serializedBytes(mutation);
    if (itemBytes > OFFLINE_RECONCILE_LIMITS.maxMutationBytes) {
      return {
        ok: false,
        error: {
          status: 413,
          code: 'MUTATION_TOO_LARGE',
          message: `Mutation exceeds the ${OFFLINE_RECONCILE_LIMITS.maxMutationBytes}-byte item limit.`,
          index,
          mutation_id: id,
        },
      };
    }

    batchBytes += itemBytes + (index === 0 ? 0 : 1);
    if (batchBytes > OFFLINE_RECONCILE_LIMITS.maxBatchBytes) {
      return {
        ok: false,
        error: {
          status: 413,
          code: 'BATCH_TOO_LARGE',
          message: `Reconciliation batch exceeds the ${OFFLINE_RECONCILE_LIMITS.maxBatchBytes}-byte aggregate limit.`,
          index,
          mutation_id: id,
        },
      };
    }

    mutations.push(mutation);
  }

  return { ok: true, mutations, batchBytes };
}
