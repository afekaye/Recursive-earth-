export const MAX_REQUEST_BODY_BYTES = 10_000_000;
export const MAX_REQUEST_BODY_READ_DURATION_MS = 30_000;

export type BoundedJsonObjectResult =
  | { ok: true; value: Record<string, unknown> }
  | {
      ok: false;
      status: 400 | 408 | 413;
      error: "invalid_json" | "invalid_request" | "request_too_large" | "request_body_read_failed" | "request_body_timeout";
    };

/**
 * Reads a JSON object without buffering an unbounded request body.
 *
 * The limit is enforced against bytes actually received, not Content-Length
 * or JavaScript string length. A geometrically grown buffer avoids retaining
 * one allocation per attacker-controlled stream chunk.
 */
export async function readBoundedJsonObject(
  request: Request,
  maxBytes = MAX_REQUEST_BODY_BYTES,
  maxReadDurationMs = MAX_REQUEST_BODY_READ_DURATION_MS,
): Promise<BoundedJsonObjectResult> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError("maxBytes must be a non-negative safe integer");
  }
  if (!Number.isSafeInteger(maxReadDurationMs) || maxReadDurationMs < 1 || maxReadDurationMs > 120_000) {
    throw new RangeError("maxReadDurationMs must be a safe integer between 1 and 120000");
  }

  const stream = request.body;
  if (!stream) return { ok: false, status: 400, error: "invalid_json" };

  const reader = stream.getReader();
  let buffer = new Uint8Array(Math.min(maxBytes, 64 * 1024));
  let size = 0;
  let deadlineExpired = false;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    deadlineTimer = setTimeout(() => {
      deadlineExpired = true;
      reject(new Error("request body read deadline exceeded"));
    }, maxReadDurationMs);
  });

  try {
    while (true) {
      let part: ReadableStreamReadResult<Uint8Array>;
      try {
        part = await Promise.race([reader.read(), deadline]);
      } catch {
        if (deadlineExpired) {
          // Do not wait indefinitely for an untrusted producer's cancellation
          // callback. The deadline is terminal; release is skipped while the
          // cancelled read may still be settling.
          void reader.cancel("request body read deadline exceeded").catch(() => undefined);
          return { ok: false, status: 408, error: "request_body_timeout" };
        }
        try {
          await reader.cancel();
        } catch {
          // The original read failure is the useful outcome.
        }
        return { ok: false, status: 400, error: "request_body_read_failed" };
      }

      if (part.done) break;
      const chunk = part.value;
      if (!(chunk instanceof Uint8Array)) {
        try {
          await reader.cancel();
        } catch {
          // Ignore cancellation errors while rejecting an invalid stream.
        }
        return { ok: false, status: 400, error: "request_body_read_failed" };
      }

      if (chunk.byteLength > maxBytes - size) {
        try {
          await reader.cancel("request body too large");
        } catch {
          // Overflow remains a 413 even if the producer rejects cancellation.
        }
        return { ok: false, status: 413, error: "request_too_large" };
      }

      const required = size + chunk.byteLength;
      if (required > buffer.byteLength) {
        const capacity = Math.min(
          maxBytes,
          Math.max(required, Math.max(1, buffer.byteLength * 2)),
        );
        const grown = new Uint8Array(capacity);
        grown.set(buffer.subarray(0, size));
        buffer = grown;
      }
      buffer.set(chunk, size);
      size = required;
    }
  } finally {
    if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
    if (!deadlineExpired) reader.releaseLock();
  }

  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size));
  } catch {
    return { ok: false, status: 400, error: "invalid_json" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch {
    return { ok: false, status: 400, error: "invalid_json" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, status: 400, error: "invalid_request" };
  }

  return { ok: true, value: parsed as Record<string, unknown> };
}
