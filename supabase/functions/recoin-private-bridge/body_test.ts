import { readBoundedJsonObject } from "./body.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function streamRequest(
  chunks: Uint8Array[],
  headers: HeadersInit = {},
): Request {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Request("https://example.test/bridge", {
    method: "POST",
    headers,
    body,
  });
}

Deno.test("accepts a below-limit ASCII JSON object", async () => {
  const result = await readBoundedJsonObject(
    new Request("https://example.test/bridge", { method: "POST", body: '{"ok":true}' }),
    32,
  );
  assert(result.ok, "expected a valid JSON object");
  assert(result.value.ok === true, "expected parsed object content");
});

Deno.test("measures multibyte UTF-8 by bytes at the exact boundary", async () => {
  const encoded = new TextEncoder().encode('{"v":"é"}');
  const accepted = await readBoundedJsonObject(
    new Request("https://example.test/bridge", { method: "POST", body: encoded }),
    encoded.byteLength,
  );
  assert(accepted.ok, "expected exact byte boundary to be accepted");

  const rejected = await readBoundedJsonObject(
    new Request("https://example.test/bridge", { method: "POST", body: encoded }),
    encoded.byteLength - 1,
  );
  assert(!rejected.ok && rejected.status === 413, "expected one-byte-under limit to reject");
});

Deno.test("enforces actual bytes when Content-Length is absent or misleading", async () => {
  const chunks = [new TextEncoder().encode('{"v":'), new TextEncoder().encode('"123"}')];
  const withoutLength = await readBoundedJsonObject(streamRequest(chunks), 5);
  assert(!withoutLength.ok && withoutLength.status === 413, "expected absent-length overflow");

  const misleadingLength = await readBoundedJsonObject(
    streamRequest(chunks, { "content-length": "1" }),
    5,
  );
  assert(!misleadingLength.ok && misleadingLength.status === 413, "expected actual-byte overflow");
});

Deno.test("accepts JSON split across stream chunk boundaries", async () => {
  const chunks = [
    new TextEncoder().encode('{"'),
    new TextEncoder().encode('a":'),
    new TextEncoder().encode("1}"),
  ];
  const result = await readBoundedJsonObject(streamRequest(chunks), 7);
  assert(result.ok && result.value.a === 1, "expected chunked JSON to parse");
});

Deno.test("rejects malformed UTF-8", async () => {
  const malformed = new Uint8Array([0x7b, 0x22, 0x76, 0x22, 0x3a, 0xc3, 0x28, 0x7d]);
  const result = await readBoundedJsonObject(
    new Request("https://example.test/bridge", { method: "POST", body: malformed }),
    32,
  );
  assert(!result.ok && result.error === "invalid_json", "expected strict UTF-8 rejection");
});

Deno.test("rejects malformed JSON and non-object JSON", async () => {
  const malformed = await readBoundedJsonObject(
    new Request("https://example.test/bridge", { method: "POST", body: "{bad" }),
    32,
  );
  assert(!malformed.ok && malformed.error === "invalid_json", "expected malformed JSON rejection");

  const array = await readBoundedJsonObject(
    new Request("https://example.test/bridge", { method: "POST", body: "[]" }),
    32,
  );
  assert(!array.ok && array.error === "invalid_request", "expected array rejection");
});

Deno.test("cancels the request stream after crossing the byte limit", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3, 4]));
    },
    cancel() {
      cancelled = true;
    },
  });
  const request = new Request("https://example.test/bridge", { method: "POST", body });
  const result = await readBoundedJsonObject(request, 3);
  assert(!result.ok && result.status === 413, "expected oversized stream rejection");
  assert(cancelled, "expected the oversized stream to be cancelled");
});

Deno.test("reports a request stream read failure without parsing partial data", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"v":'));
      controller.error(new Error("synthetic stream failure"));
    },
  });
  const request = new Request("https://example.test/bridge", { method: "POST", body });
  const result = await readBoundedJsonObject(request, 32);
  assert(
    !result.ok && result.error === "request_body_read_failed",
    "expected a controlled stream read failure",
  );
});

Deno.test("enforces a total body-read deadline against a slow trickle below the byte cap", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new Uint8Array([0x20]));
      return new Promise<void>(resolve => setTimeout(resolve, 8));
    },
    cancel() {
      cancelled = true;
    },
  });
  const request = new Request("https://example.test/bridge", { method: "POST", body });
  const result = await readBoundedJsonObject(request, 1024, 20);
  assert(
    !result.ok && result.status === 408 && result.error === "request_body_timeout",
    "expected a controlled total-read deadline response",
  );
  await new Promise(resolve => setTimeout(resolve, 0));
  assert(cancelled, "expected the timed-out request stream to be cancelled");
});

Deno.test("rejects invalid body-read deadline configuration", async () => {
  const request = new Request("https://example.test/bridge", { method: "POST", body: "{}" });
  let rejected = false;
  try {
    await readBoundedJsonObject(request, 32, 0);
  } catch (error) {
    rejected = error instanceof RangeError;
  }
  assert(rejected, "expected a positive bounded read deadline");
});
