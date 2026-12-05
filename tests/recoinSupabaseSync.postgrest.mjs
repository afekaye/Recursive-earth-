import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const baseUrl = process.env.POSTGREST_URL || 'http://127.0.0.1:3001';
const jwtSecret = process.env.PGRST_JWT_SECRET;
assert.ok(jwtSecret && jwtSecret.length >= 32, 'PGRST_JWT_SECRET must be configured');

function tokenFor(role) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const payload = encode({
    role,
    iss: 'recursive-earth-ci',
    aud: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 300,
  });
  const signature = crypto.createHmac('sha256', jwtSecret)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

async function request(path, role, body) {
  const token = tokenFor(role);
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body ?? {}),
  });
}

let ready = false;
for (let attempt = 0; attempt < 30; attempt += 1) {
  try {
    const response = await fetch(`${baseUrl}/`);
    if (response.ok || response.status === 404) {
      ready = true;
      break;
    }
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
assert.ok(ready, 'PostgREST did not become ready');

const anonymous = await request('/rpc/read_recursive_earth_recoin_snapshot', 'anon', {});
assert.ok([401, 403].includes(anonymous.status),
  `anon must not execute private RECOIN RPC; received HTTP ${anonymous.status}`);

const initialRead = await request('/rpc/read_recursive_earth_recoin_snapshot', 'service_role', {});
assert.equal(initialRead.status, 200);
const emptyState = await initialRead.json();
assert.equal(emptyState.exists, true);
const baseRevision = emptyState.revision;
assert.ok(Number.isSafeInteger(baseRevision) && baseRevision >= 1);

const mutationId = '30000000-0000-4000-8000-000000000001';
const commitBody = {
  p_expected_revision: baseRevision,
  p_mutation_id: mutationId,
  p_snapshot: { schema_version: 1, wallets: [], ledger: [] },
  p_actor_local_id: 'ci-owner',
  p_actor_email: 'ci-owner@example.invalid',
  p_action: 'wallet_transfer',
};
const firstCommit = await request('/rpc/commit_recursive_earth_recoin_snapshot', 'service_role', commitBody);
assert.equal(firstCommit.status, 200);
const firstResult = await firstCommit.json();
assert.equal(firstResult.ok, true);
assert.equal(firstResult.revision, baseRevision + 1);

const replay = await request('/rpc/commit_recursive_earth_recoin_snapshot', 'service_role', commitBody);
assert.equal(replay.status, 200);
const replayResult = await replay.json();
assert.equal(replayResult.ok, true);
assert.equal(replayResult.duplicate, true);
assert.equal(replayResult.revision, baseRevision + 1);

const finalRead = await request('/rpc/read_recursive_earth_recoin_snapshot', 'service_role', {});
assert.equal(finalRead.status, 200);
const finalState = await finalRead.json();
assert.equal(finalState.exists, true);
assert.equal(finalState.revision, baseRevision + 1);
assert.equal(finalState.snapshot.schema_version, 1);

console.log('PostgREST RPC integration passed: anonymous denial, service-role bootstrap, idempotent replay, and authoritative read.');
