import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createSupabaseSessionId,
  getSupabaseSessionIdFromVerifiedClaims,
} from '../server/supabaseSync.ts';
import { resolveInternalIdentityId } from '../server/supabaseBridge.ts';
import { RecursiveEarthStore } from '../server/store.ts';

const AUTH_UUID = '11111111-1111-4111-8111-111111111111';
const INTERNAL_UUID = '22222222-2222-4222-8222-222222222222';

test('Supabase bearer session identifiers are stable across refreshes and scoped by user/session', () => {
  const first = createSupabaseSessionId(AUTH_UUID, 'session-one');
  const refreshed = createSupabaseSessionId(AUTH_UUID, 'session-one');
  const other = createSupabaseSessionId(AUTH_UUID, 'session-two');
  const otherUser = createSupabaseSessionId(INTERNAL_UUID, 'session-one');
  assert.match(first, /^sb_[a-f0-9]{64}$/);
  assert.equal(first, refreshed);
  assert.notEqual(first, other);
  assert.notEqual(first, otherUser);
  assert.equal(first.includes('session-one'), false);
});

test('only matching verified Supabase subject and session claims create a revocation key', () => {
  assert.equal(
    getSupabaseSessionIdFromVerifiedClaims(AUTH_UUID, { sub: AUTH_UUID, session_id: 'verified-session' }),
    createSupabaseSessionId(AUTH_UUID, 'verified-session')
  );
  assert.equal(getSupabaseSessionIdFromVerifiedClaims(AUTH_UUID, { sub: INTERNAL_UUID, session_id: 'verified-session' }), null);
  assert.equal(getSupabaseSessionIdFromVerifiedClaims(AUTH_UUID, { sub: AUTH_UUID }), null);
  assert.equal(getSupabaseSessionIdFromVerifiedClaims(AUTH_UUID, null), null);
});

test('Supabase identity resolution requires the active canonical mapping RPC', async () => {
  let observedName = '';
  let observedArgs: Record<string, unknown> | undefined;
  const client = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      observedName = name;
      observedArgs = args;
      return { data: INTERNAL_UUID, error: null };
    },
  };
  const resolved = await resolveInternalIdentityId(client as never, AUTH_UUID);
  assert.equal(resolved, INTERNAL_UUID);
  assert.equal(observedName, 'resolve_recursive_earth_sync_identity');
  assert.deepEqual(observedArgs, { p_external_auth_id: AUTH_UUID });
});

test('missing, failed, or malformed Supabase identity mappings fail closed', async () => {
  const noMapping = { rpc: async () => ({ data: null, error: null }) };
  const failedMapping = { rpc: async () => ({ data: INTERNAL_UUID, error: { message: 'denied' } }) };
  const malformedMapping = { rpc: async () => ({ data: 'not-a-uuid', error: null }) };
  assert.equal(await resolveInternalIdentityId(noMapping as never, AUTH_UUID), null);
  assert.equal(await resolveInternalIdentityId(failedMapping as never, AUTH_UUID), null);
  assert.equal(await resolveInternalIdentityId(malformedMapping as never, AUTH_UUID), null);
  assert.equal(await resolveInternalIdentityId(noMapping as never, 'not-a-uuid'), null);
});

test('Supabase logout revocation survives a store restart', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-supabase-session-revocation-'));
  const dataFile = join(root, 'state.json');
  const sessionId = createSupabaseSessionId(AUTH_UUID, 'durable-session');
  try {
    const firstStore = new RecursiveEarthStore({ dataFile, backupRoot: join(root, 'backups') });
    assert.equal(firstStore.isSessionRevoked(sessionId), false);
    assert.equal(firstStore.revokeSession(sessionId), true);
    const restartedStore = new RecursiveEarthStore({ dataFile, backupRoot: join(root, 'backups') });
    assert.equal(restartedStore.isSessionRevoked(sessionId), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('logout is not acknowledged when the revocation write cannot be persisted', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-supabase-revocation-failure-'));
  const dataFile = join(root, 'state.json');
  const sessionId = createSupabaseSessionId(AUTH_UUID, 'failed-persist-session');
  try {
    const store = new RecursiveEarthStore({ dataFile, backupRoot: join(root, 'backups') });
    unlinkSync(dataFile);
    mkdirSync(dataFile);
    assert.equal(store.revokeSession(sessionId), false);
    assert.equal(store.isSessionRevoked(sessionId), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('both direct Supabase authentication paths enforce token revocation and canonical identity', () => {
  const source = readFileSync(join(process.cwd(), 'server.ts'), 'utf8');
  const logoutStart = source.indexOf("app.post('/api/auth/logout'");
  const logoutEnd = source.indexOf("app.get('/api/auth/me'", logoutStart);
  assert.ok(logoutStart >= 0 && logoutEnd > logoutStart);
  assert.match(source.slice(logoutStart, logoutEnd), /store\.revokeSession\(req\.sessionId\)/);
  assert.match(source.slice(logoutStart, logoutEnd), /status\(409\)/);

  const authStart = source.indexOf('async function requireAuth');
  const authEnd = source.indexOf('\nfunction requireOwner', authStart);
  assert.ok(authStart >= 0 && authEnd > authStart);
  const auth = source.slice(authStart, authEnd);
  assert.match(auth, /store\.isSessionRevoked\(sbIdentity\.sessionId\)/);
  assert.match(auth, /store\.getUserById\(sbIdentity\.internalUserId\)/);
  assert.doesNotMatch(auth, /getUserByEmail\(sbIdentity\.email\)/);
  assert.match(auth, /req\.sessionId = sbIdentity\.sessionId/);
  assert.match(auth, /req\.authProvider = 'local_hmac_session'/);
  assert.match(auth, /req\.authProvider = 'supabase_verified_session'/);
  assert.match(auth, /req\.verifiedAuthUserId = sbIdentity\.authUserId/);
  const localAuth = auth.slice(auth.indexOf('if (payload)'), auth.indexOf('// Fallback: Verify Supabase Auth Access JWT server-side'));
  assert.doesNotMatch(localAuth, /verifiedAuthUserId/);
  const supabaseAuth = auth.slice(auth.indexOf('// Fallback: Verify Supabase Auth Access JWT server-side'), auth.indexOf('const incident'));
  assert.match(supabaseAuth, /req\.verifiedAuthUserId = sbIdentity\.authUserId/);
  assert.doesNotMatch(supabaseAuth, /req\.(?:body|headers|query).*verifiedAuthUserId/);

  const archiveStart = source.indexOf("app.get('/api/owner/project-archive'");
  const archiveEnd = source.indexOf('// ---------------------------------------------------------------------------', archiveStart);
  assert.ok(archiveStart >= 0 && archiveEnd > archiveStart);
  const archive = source.slice(archiveStart, archiveEnd);
  assert.match(archive, /!store\.isSessionRevoked\(sbIdentity\.sessionId\)/);
  assert.match(archive, /store\.getUserById\(sbIdentity\.internalUserId\)/);
  assert.doesNotMatch(archive, /getUserByEmail\(sbIdentity\.email\)/);
});
