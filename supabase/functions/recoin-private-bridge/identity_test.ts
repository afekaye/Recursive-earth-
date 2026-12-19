import { resolveInternalActorIdentity } from "./identity.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const authId = "123e4567-e89b-42d3-a456-426614174000";
const localId = "223e4567-e89b-42d3-a456-426614174001";

Deno.test("resolves a verified Auth UUID to the canonical internal identity UUID", async () => {
  let received: string | null = null;
  const result = await resolveInternalActorIdentity(authId, async (value) => {
    received = value;
    return { data: localId, error: null };
  });
  assert(received === authId, "expected the verified Auth UUID as the resolver input");
  assert(result === localId, "expected the canonical internal identity UUID");
});

Deno.test("does not call the resolver for a malformed Auth UUID", async () => {
  let called = false;
  const result = await resolveInternalActorIdentity("not-a-uuid", async () => {
    called = true;
    return { data: localId, error: null };
  });
  assert(result === null, "expected malformed Auth UUID to fail closed");
  assert(!called, "resolver must not be called for malformed Auth UUID");
});

Deno.test("fails closed when the identity RPC reports an error", async () => {
  const result = await resolveInternalActorIdentity(authId, async () => ({
    data: localId,
    error: new Error("RPC unavailable"),
  }));
  assert(result === null, "expected RPC error to fail closed");
});

Deno.test("fails closed when the RPC returns a non-UUID or wrong shape", async () => {
  for (const data of [null, 7, {}, "not-a-uuid"]) {
    const result = await resolveInternalActorIdentity(authId, async () => ({
      data,
      error: null,
    }));
    assert(result === null, "expected invalid resolver output to fail closed");
  }
});

Deno.test("fails closed when the identity RPC throws", async () => {
  const result = await resolveInternalActorIdentity(authId, async () => {
    throw new Error("synthetic network failure");
  });
  assert(result === null, "expected thrown resolver failure to fail closed");
});

Deno.test("accepts an Auth UUID returned by the authoritative resolver", async () => {
  const result = await resolveInternalActorIdentity(authId, async () => ({
    data: authId,
    error: null,
  }));
  assert(result === authId, "the resolver result is authoritative even when UUIDs coincide");
});
