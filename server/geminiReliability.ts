export const GEMINI_PRIMARY_MODEL = 'gemini-4-hydrogen';
export const GEMINI_FALLBACK_MODEL = 'gemini-3.5-flash-lite';

/**
 * Per-attempt HTTP timeout. The SDK applies this timeout to each request attempt;
 * retries are separately bounded below.
 */
export const GEMINI_HTTP_TIMEOUT_MS = 45_000;

/**
 * Two attempts total, with short bounded backoff. Quota (429), authorization,
 * validation, and model-availability errors are deliberately not retried here.
 */
export const GEMINI_HTTP_RETRY_OPTIONS = {
  attempts: 2,
  initialDelay: 0.5,
  maxDelay: 2,
  expBase: 2,
  jitter: 0.2,
  httpStatusCodes: [408, 500, 502, 503, 504],
} as const;

function readErrorFields(error: unknown): { status: number | null; code: string; message: string } {
  if (!error || typeof error !== 'object') {
    return { status: null, code: '', message: String(error ?? '') };
  }

  const candidate = error as { status?: unknown; code?: unknown; message?: unknown };
  const rawStatus = candidate.status;
  const rawCode = candidate.code;
  const status = typeof rawStatus === 'number'
    ? rawStatus
    : typeof rawStatus === 'string' && /^\d{3}$/.test(rawStatus)
      ? Number(rawStatus)
      : typeof rawCode === 'number'
        ? rawCode
        : null;

  return {
    status,
    code: typeof rawCode === 'string' ? rawCode.toUpperCase() : '',
    message: typeof candidate.message === 'string' ? candidate.message : '',
  };
}

/**
 * Fallback is permitted only when the provider definitively says that a model
 * is missing/unsupported. Timeouts, network failures, quota, auth, malformed
 * requests, schema errors, and generic 404s must not trigger a second model call.
 */
export function isDefinitiveModelUnavailable(error: unknown): boolean {
  const { status, code, message } = readErrorFields(error);
  const unavailableStatus = status === 404 || status === 410 || code === 'NOT_FOUND' || code === 'GONE';
  if (!unavailableStatus) return false;

  return /\bmodels?\b/i.test(message) &&
    /not found|not available|does not exist|unsupported|not supported|no longer available/i.test(message);
}

export interface GeminiGenerationOutcome<TResponse> {
  response: TResponse;
  modelUsed: string;
  fallbackUsed: boolean;
}

export async function generateWithModelFallback<
  TRequest extends { model: string },
  TResponse,
>(
  request: TRequest,
  generate: (request: TRequest) => Promise<TResponse>,
  options: { operation: string; allowFallback?: boolean },
): Promise<GeminiGenerationOutcome<TResponse>> {
  try {
    const response = await generate(request);
    return { response, modelUsed: request.model, fallbackUsed: false };
  } catch (error) {
    if (options.allowFallback === false || !isDefinitiveModelUnavailable(error)) {
      throw error;
    }

    const fallbackRequest = {
      ...request,
      model: GEMINI_FALLBACK_MODEL,
    } as TRequest;

    // Log only operational metadata. Never log prompts, API keys, or response content.
    console.warn('[Gemini] Primary model unavailable; using configured fallback.', {
      operation: options.operation,
      primaryModel: request.model,
      fallbackModel: GEMINI_FALLBACK_MODEL,
      reason: 'definitive_model_unavailable',
    });

    const response = await generate(fallbackRequest);
    return {
      response,
      modelUsed: GEMINI_FALLBACK_MODEL,
      fallbackUsed: true,
    };
  }
}
