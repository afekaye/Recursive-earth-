import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const edgeSource = readFileSync(
  join(process.cwd(), 'supabase/functions/recoin-private-bridge/index.ts'),
  'utf8',
);
const migration = readFileSync(
  join(process.cwd(), 'supabase/migrations/20261213020000_resolve_recursive_earth_sync_identity.sql'),
  'utf8',
);

test('RECOIN bridge authenticates the bearer token and verifies Owner before service-role access', () => {
  const userLookup = edgeSource.indexOf('userClient.auth.getUser(accessToken)');
  const ownerCheck = edgeSource.indexOf('userClient.rpc("is_recursive_earth_owner")');
  const serviceClient = edgeSource.indexOf('const serviceClient = createClient(supabaseUrl, serviceKey');
  assert.ok(userLookup >= 0 && ownerCheck > userLookup && serviceClient > ownerCheck);
});

test('RECOIN commits resolve Auth UUID to active canonical internal identity', () => {
  assert.match(edgeSource, /serviceClient\.rpc\(\s*"resolve_recursive_earth_sync_identity"/);
  assert.match(edgeSource, /p_external_auth_id:\s*user\.id/);
  assert.match(edgeSource, /p_actor_local_id:\s*actorIdentityId/);
  assert.match(edgeSource, /canonical_identity_mapping_unavailable/);
  assert.match(edgeSource, /typeof actorIdentityId !== "string"/);
  assert.doesNotMatch(edgeSource, /p_actor_local_id:\s*user\.id/);
});

test('canonical identity resolver is service-role-only and fail-closed for inactive mappings', () => {
  assert.match(migration, /RETURNS uuid[\s\S]*?SECURITY DEFINER[\s\S]*?SET search_path = ''/);
  assert.match(migration, /i\.external_auth_id = p_external_auth_id[\s\S]*?i\.status = 'active'/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.resolve_recursive_earth_sync_identity\(uuid\)[\s\S]*?FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.resolve_recursive_earth_sync_identity\(uuid\)[\s\S]*?TO service_role/);
  assert.match(migration, /identities\.external_auth_id index is required/);
});

test('RECOIN bridge keeps read and commit RPC calls explicit and request bounds present', () => {
  assert.match(edgeSource, /read_recursive_earth_recoin_snapshot/);
  assert.match(edgeSource, /commit_recursive_earth_recoin_snapshot/);
  assert.match(edgeSource, /cache-control": "no-store"/);
  assert.match(edgeSource, /readBoundedRequestBody\(req, 10_000_000\)/);
  assert.match(edgeSource, /content-length/);
  assert.match(edgeSource, /value\.byteLength/);
  assert.match(edgeSource, /new TextDecoder\("utf-8", \{ fatal: true \}\)/);
  assert.doesNotMatch(edgeSource, /await req\.text\(\)/);
  assert.doesNotMatch(edgeSource, /raw\.length > 10_000_000/);
});


test('resolver migration preflights exact UUID/text schema and a valid single-column unique mapping index', () => {
  assert.match(migration, /column_name = 'id' AND data_type = 'uuid' AND is_nullable = 'NO'/);
  assert.match(migration, /column_name = 'external_auth_id' AND data_type = 'uuid'/);
  assert.match(migration, /column_name = 'status' AND data_type = 'text' AND is_nullable = 'NO'/);
  assert.match(migration, /ix\.indisunique[\s\S]*?ix\.indisvalid[\s\S]*?ix\.indpred IS NULL[\s\S]*?ix\.indnkeyatts = 1[\s\S]*?ix\.indnatts = 1[\s\S]*?attr\.attname = 'external_auth_id'/);
  assert.doesNotMatch(migration, /pg_indexes[\s\S]*?indexdef ILIKE/);
});

test('resolver migration exposes no direct identity-table grants and grants execution only to service_role', () => {
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.resolve_recursive_earth_sync_identity\(uuid\)[\s\S]*?FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.resolve_recursive_earth_sync_identity\(uuid\)[\s\S]*?TO service_role/);
  assert.match(migration, /SET search_path = ''/);
  assert.doesNotMatch(migration, /GRANT\s+SELECT\s+ON\s+(?:TABLE\s+)?public\.identities/i);
});


test('RECOIN bridge enforces the request limit while streaming bytes before JSON parsing', () => {
  assert.match(edgeSource, /class RequestTooLargeError/);
  assert.match(edgeSource, /async function readBoundedRequestBody\(req: Request, maxBytes: number\)/);
  assert.match(edgeSource, /Number\(declaredLength\) > maxBytes/);
  const contentLengthPattern = edgeSource.match(/if \(declaredLength && (\/[^/]+\/)\.test\(declaredLength\)/)?.[1];
  assert.ok(contentLengthPattern, 'Content-Length guard regex is present');
  const parsedContentLengthPattern = new RegExp(contentLengthPattern.slice(1, -1));
  assert.equal(parsedContentLengthPattern.test('10000001'), true, 'digit-only oversized lengths are recognized');
  assert.equal(parsedContentLengthPattern.test('10mb'), false, 'non-numeric lengths are not treated as byte counts');
  assert.match(edgeSource, /const reader = req\.body\.getReader\(\)/);
  assert.match(edgeSource, /totalBytes \+= value\.byteLength/);
  assert.match(edgeSource, /if \(totalBytes > maxBytes\)/);
  assert.match(edgeSource, /await reader\.cancel\(\)/);
  assert.match(edgeSource, /error instanceof RequestTooLargeError/);
});
