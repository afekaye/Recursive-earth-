import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { signTrustedOfflineReceipt, type TrustedOfflineReceiptPayload } from '../server/offlineReceiptAuth';
import {
  applyVerifiedDurableOfflineServerReceipt,
  createOfflineOutboxSnapshot,
  enqueueForAuthenticatedActor,
  prepareOfflineReplay,
} from '../server/offlineOutboxIsolation.poc';

function fixture() {
  const queued = enqueueForAuthenticatedActor(createOfflineOutboxSnapshot(), 'owner-292', {
    transactionId: 'transaction-292-001',
    operation: 'descendant_create',
    endpoint: '/api/descendants',
    method: 'POST',
    payload: { name: 'Receipt verification fixture' },
  });
  assert.ok(queued.ok && queued.snapshot);
  if (!queued.ok || !queued.snapshot) throw new Error('Expected a queued offline mutation.');
  const awaiting = prepareOfflineReplay(queued.snapshot, queued.entry.id, 'owner-292');
  assert.ok(awaiting.ok && awaiting.snapshot);
  if (!awaiting.ok || !awaiting.snapshot) throw new Error('Expected an awaiting-server mutation.');
  const pair = generateKeyPairSync('ed25519');
  const payload: TrustedOfflineReceiptPayload = {
    schema_version: 1,
    issuer_id: 'recursive-earth-server',
    key_id: 'ephemeral-test-key-292',
    audience: 'recursive-earth-offline-sync',
    receipt_id: 'receipt-292-001',
    owner_user_id: 'owner-292',
    transaction_id: queued.entry.transactionId,
    request_fingerprint: queued.entry.payloadHash,
    operation: queued.entry.operation,
    endpoint: queued.entry.endpoint,
    method: queued.entry.method,
    status: 'committed',
    commit_revision: 292,
    committed_at: '2026-12-17T16:00:00.000Z',
  };
  const envelope = signTrustedOfflineReceipt(payload, {
    issuer_id: 'recursive-earth-server',
    key_id: 'ephemeral-test-key-292',
    private_key: pair.privateKey,
  });
  const keys = new Map([[
    'ephemeral-test-key-292',
    { issuer_id: 'recursive-earth-server', public_key: pair.publicKey },
  ]]);
  return { queued, awaiting, pair, payload, envelope, keys };
}

test('signed authoritative receipt confirms only its matching durable offline outbox entry', async () => {
  const f = fixture();
  const result = await applyVerifiedDurableOfflineServerReceipt(
    f.awaiting.snapshot!, f.queued.entry.id, 'owner-292', f.envelope,
    'recursive-earth-offline-sync', f.keys, async id => {
      assert.equal(id, f.payload.receipt_id);
      return f.envelope;
    },
  );
  assert.ok(result.ok && result.snapshot);
  if (!result.ok || !result.snapshot) throw new Error('Expected verified receipt confirmation.');
  assert.equal(result.entry.status, 'confirmed');
  assert.equal(result.entry.serverReceiptId, f.payload.receipt_id);
  assert.equal(result.entry.financialIntent, undefined);
});

test('tampered, untrusted, revoked and unavailable receipt evidence leaves the queue awaiting server', async () => {
  const f = fixture();
  const tampered = { ...f.envelope, signature: (f.envelope.signature[0] === 'A' ? 'B' : 'A') + f.envelope.signature.slice(1) };
  const invalid = await applyVerifiedDurableOfflineServerReceipt(
    f.awaiting.snapshot!, f.queued.entry.id, 'owner-292', tampered,
    'recursive-earth-offline-sync', f.keys, async () => tampered,
  );
  assert.equal(invalid.ok, false);

  const revokedKeys = new Map([[
    'ephemeral-test-key-292',
    { issuer_id: 'recursive-earth-server', public_key: f.pair.publicKey, revoked: true },
  ]]);
  const revoked = await applyVerifiedDurableOfflineServerReceipt(
    f.awaiting.snapshot!, f.queued.entry.id, 'owner-292', f.envelope,
    'recursive-earth-offline-sync', revokedKeys, async () => f.envelope,
  );
  assert.equal(revoked.ok, false);

  const unavailable = await applyVerifiedDurableOfflineServerReceipt(
    f.awaiting.snapshot!, f.queued.entry.id, 'owner-292', f.envelope,
    'recursive-earth-offline-sync', f.keys, async () => { throw new Error('store unavailable'); },
  );
  assert.equal(unavailable.ok, false);

  const stillAwaiting = prepareOfflineReplay(f.awaiting.snapshot!, f.queued.entry.id, 'owner-292');
  assert.equal(stillAwaiting.ok, true);
  assert.equal(f.awaiting.snapshot!.entries[0].status, 'awaiting_server', 'failed receipt verification must not mutate the original snapshot');
});

test('receipt verifier rejects non-Ed25519 allow-list keys and the signer rejects non-Ed25519 private keys', async () => {
  const f = fixture();
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const wrongKeys = new Map([[
    'ephemeral-test-key-292',
    { issuer_id: 'recursive-earth-server', public_key: rsa.publicKey },
  ]]);
  const rejected = await applyVerifiedDurableOfflineServerReceipt(
    f.awaiting.snapshot!, f.queued.entry.id, 'owner-292', f.envelope,
    'recursive-earth-offline-sync', wrongKeys, async () => f.envelope,
  );
  assert.equal(rejected.ok, false);
  assert.throws(() => signTrustedOfflineReceipt(f.payload, {
    issuer_id: 'recursive-earth-server',
    key_id: 'wrong-key-type',
    private_key: rsa.privateKey,
  }), /trusted_receipt_signing_key_invalid/);
});


test('receipt verification rejects Proxy envelopes without executing traps or accessors', async () => {
  const f = fixture();
  let trapCalls = 0;
  const proxy = new Proxy(f.envelope, {
    get() { trapCalls++; return undefined; },
    getPrototypeOf() { trapCalls++; return Object.prototype; },
    ownKeys() { trapCalls++; return []; },
    getOwnPropertyDescriptor() { trapCalls++; return undefined; },
  });
  let lookupCalls = 0;
  const proxyResult = await applyVerifiedDurableOfflineServerReceipt(
    f.awaiting.snapshot!, f.queued.entry.id, 'owner-292', proxy,
    'recursive-earth-offline-sync', f.keys, async () => { lookupCalls++; return f.envelope; },
  );
  assert.equal(proxyResult.ok, false);
  assert.equal(trapCalls, 0, 'Proxy traps must not execute during receipt validation');
  assert.equal(lookupCalls, 0, 'malformed Proxy envelopes must be rejected before receipt lookup');

  let getterCalls = 0;
  const accessor = { ...f.envelope } as Record<string, unknown>;
  Object.defineProperty(accessor, 'signature', {
    enumerable: true,
    configurable: true,
    get() { getterCalls++; return f.envelope.signature; },
  });
  const accessorResult = await applyVerifiedDurableOfflineServerReceipt(
    f.awaiting.snapshot!, f.queued.entry.id, 'owner-292', accessor,
    'recursive-earth-offline-sync', f.keys, async () => f.envelope,
  );
  assert.equal(accessorResult.ok, false);
  assert.equal(getterCalls, 0, 'receipt accessors must be rejected without invocation');
});


test('receipt signer rejects Proxy and accessor payloads before executing caller-controlled code', () => {
  const f = fixture();
  let trapCalls = 0;
  const proxy = new Proxy(f.payload, {
    get() { trapCalls++; return undefined; },
    getPrototypeOf() { trapCalls++; return Object.prototype; },
    ownKeys() { trapCalls++; return []; },
    getOwnPropertyDescriptor() { trapCalls++; return undefined; },
  });
  assert.throws(() => signTrustedOfflineReceipt(proxy, {
    issuer_id: 'recursive-earth-server',
    key_id: 'ephemeral-test-key-292',
    private_key: f.pair.privateKey,
  }), /trusted_receipt_payload_invalid/);
  assert.equal(trapCalls, 0, 'signer must reject Proxy payloads without invoking traps');

  let getterCalls = 0;
  const accessor = { ...f.payload };
  Object.defineProperty(accessor, 'request_fingerprint', {
    enumerable: true,
    configurable: true,
    get() { getterCalls++; return f.payload.request_fingerprint; },
  });
  assert.throws(() => signTrustedOfflineReceipt(accessor, {
    issuer_id: 'recursive-earth-server',
    key_id: 'ephemeral-test-key-292',
    private_key: f.pair.privateKey,
  }), /trusted_receipt_payload_invalid/);
  assert.equal(getterCalls, 0, 'signer must reject accessor fields without invoking getters');
});
