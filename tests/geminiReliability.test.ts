import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GEMINI_FALLBACK_MODEL,
  GEMINI_HTTP_RETRY_OPTIONS,
  GEMINI_HTTP_TIMEOUT_MS,
  GEMINI_PRIMARY_MODEL,
  generateWithModelFallback,
  isDefinitiveModelUnavailable,
} from '../server/geminiReliability.ts';

const request = {
  model: GEMINI_PRIMARY_MODEL,
  contents: 'synthetic test prompt',
  config: {
    thinkingConfig: { thinkingLevel: 'HIGH' },
    responseMimeType: 'application/json',
    responseSchema: { type: 'OBJECT', required: ['answer'] },
  },
};

function modelUnavailableError() {
  return Object.assign(
    new Error('models/gemini-4-hydrogen is not found for API version v1beta or is not supported for generateContent.'),
    { status: 404 },
  );
}

test('Gemini reliability policy bounds each request and retries only selected transient statuses', () => {
  assert.equal(GEMINI_HTTP_TIMEOUT_MS, 45_000);
  assert.equal(GEMINI_HTTP_RETRY_OPTIONS.attempts, 2);
  assert.ok(GEMINI_HTTP_RETRY_OPTIONS.maxDelay <= 2);
  assert.deepEqual(GEMINI_HTTP_RETRY_OPTIONS.httpStatusCodes, [408, 500, 502, 503, 504]);
  assert.equal(GEMINI_HTTP_RETRY_OPTIONS.httpStatusCodes.includes(429), false);
});

test('only definitive model-unavailable responses qualify for Flash Lite fallback', () => {
  assert.equal(isDefinitiveModelUnavailable(modelUnavailableError()), true);
  assert.equal(
    isDefinitiveModelUnavailable(Object.assign(new Error('model was permanently removed'), { status: 410 })),
    true,
  );
  assert.equal(isDefinitiveModelUnavailable(Object.assign(new Error('resource not found'), { status: 404 })), false);
  assert.equal(isDefinitiveModelUnavailable(Object.assign(new Error('invalid request'), { status: 400 })), false);
  assert.equal(isDefinitiveModelUnavailable(Object.assign(new Error('unauthorized'), { status: 401 })), false);
  assert.equal(isDefinitiveModelUnavailable(Object.assign(new Error('forbidden'), { status: 403 })), false);
  assert.equal(isDefinitiveModelUnavailable(Object.assign(new Error('quota exceeded'), { status: 429 })), false);
  assert.equal(isDefinitiveModelUnavailable(new Error('request timed out')), false);
  assert.equal(isDefinitiveModelUnavailable(new TypeError('fetch failed')), false);
});

test('fallback changes only the model and preserves thinking configuration and JSON schema', async () => {
  const calls: typeof request[] = [];
  const outcome = await generateWithModelFallback(
    request,
    async (candidate) => {
      calls.push(candidate as typeof request);
      if (calls.length === 1) throw modelUnavailableError();
      return { text: '{"answer":"ok"}' };
    },
    { operation: 'unit_test' },
  );

  assert.equal(calls.length, 2);
  assert.equal(calls[0].model, GEMINI_PRIMARY_MODEL);
  assert.equal(calls[1].model, GEMINI_FALLBACK_MODEL);
  assert.equal(calls[1].contents, request.contents);
  assert.deepEqual(calls[1].config, request.config);
  assert.equal(outcome.modelUsed, GEMINI_FALLBACK_MODEL);
  assert.equal(outcome.fallbackUsed, true);
  assert.deepEqual(outcome.response, { text: '{"answer":"ok"}' });
});

test('non-availability failures never trigger a second model request', async () => {
  for (const error of [
    Object.assign(new Error('invalid request'), { status: 400 }),
    Object.assign(new Error('unauthorized'), { status: 401 }),
    Object.assign(new Error('forbidden'), { status: 403 }),
    Object.assign(new Error('quota exceeded'), { status: 429 }),
    Object.assign(new Error('internal server error'), { status: 500 }),
    new Error('request timed out'),
    new TypeError('fetch failed'),
  ]) {
    let calls = 0;
    await assert.rejects(
      generateWithModelFallback(
        request,
        async () => {
          calls += 1;
          throw error;
        },
        { operation: 'unit_test' },
      ),
      (actual) => actual === error,
    );
    assert.equal(calls, 1);
  }
});

test('image-bearing reverse-engineering requests do not silently retry on another model', async () => {
  let calls = 0;
  await assert.rejects(
    generateWithModelFallback(
      { ...request, contents: { parts: [{ inlineData: { mimeType: 'image/png', data: 'AA==' } }] } },
      async () => {
        calls += 1;
        throw modelUnavailableError();
      },
      { operation: 'reverse_engineering_analysis', allowFallback: false },
    ),
    /not found/,
  );
  assert.equal(calls, 1);
});

test('fallback failure is returned to the caller without another fallback attempt', async () => {
  let calls = 0;
  const fallbackError = new Error('fallback unavailable');
  await assert.rejects(
    generateWithModelFallback(
      request,
      async () => {
        calls += 1;
        if (calls === 1) throw modelUnavailableError();
        throw fallbackError;
      },
      { operation: 'unit_test' },
    ),
    (actual) => actual === fallbackError,
  );
  assert.equal(calls, 2);
});
